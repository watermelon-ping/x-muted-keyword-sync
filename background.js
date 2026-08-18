import {
  ADD_PATH,
  ADD_URL,
  LIST_PATH,
  LIST_URL,
  MAX_BATCH_SIZE,
  attachTab,
  cancelJob,
  createSyncJob,
  currentKeyword,
  failJob,
  finishExistingScan,
  isXPostUrl,
  markFilling,
  markItemError,
  markSubmitted,
  markSuccess,
  matchesCurrentMessage,
  parseKeywordText
} from "./shared.js";

const JOB_KEY = "syncJob";
const ALLOWED_PATHS = new Set([ADD_PATH, LIST_PATH]);

async function getJob() {
  const stored = await chrome.storage.session.get(JOB_KEY);
  return stored[JOB_KEY] || null;
}

async function saveJob(job) {
  await chrome.storage.session.set({ [JOB_KEY]: job });
  return job;
}

async function sendToTab(tabId, message) {
  if (!Number.isInteger(tabId)) return;
  try {
    await chrome.tabs.sendMessage(tabId, message);
  } catch {
    // The content script may not be ready during navigation.
  }
}

function senderPath(sender) {
  if (sender.frameId !== 0 || !sender.tab || !Number.isInteger(sender.tab.id)) {
    return null;
  }
  try {
    // X 的 SPA 跳转后 sender.url 仍可能是注入时地址，tab.url 才是当前地址。
    const url = new URL(sender.tab.url || sender.url);
    return url.origin === "https://x.com" ? url.pathname : null;
  } catch {
    return null;
  }
}

function safeReason(value, fallback) {
  return typeof value === "string" && value.trim()
    ? value.trim().slice(0, 300)
    : fallback;
}

async function showJob(job) {
  await sendToTab(job.tabId, {
    type: "sync:run-item",
    command: "show",
    job
  });
}

async function stopBatch(job, reason) {
  const stopped = await saveJob(failJob(job, reason));
  await showJob(stopped);
  return stopped;
}

async function goToNext(job, reloadCurrentPage) {
  if (job.status === "completed") {
    const syncTabId = job.tabId;
    job = await saveJob({ ...job, tabId: null });

    try {
      await chrome.tabs.remove(syncTabId);
    } catch {
      // 受控标签页可能已被用户关闭。
    }

    if (Number.isInteger(job.sourceTabId)) {
      try {
        const sourceTab = await chrome.tabs.get(job.sourceTabId);
        await chrome.tabs.update(job.sourceTabId, { active: true });
        if (isXPostUrl(sourceTab.url)) {
          await chrome.tabs.reload(job.sourceTabId);
        }
      } catch {
        // 原始标签页可能已不存在，不影响任务完成状态。
      }
    }
    return;
  }
  if (reloadCurrentPage) {
    await chrome.tabs.reload(job.tabId);
  } else {
    await chrome.tabs.update(job.tabId, { url: ADD_URL });
  }
}

async function startSync(message, sender) {
  if (sender.tab) {
    return { ok: false, error: "只能从扩展弹窗启动同步。" };
  }

  const parsed = parseKeywordText(
    Array.isArray(message.items) ? message.items.join("\n") : ""
  );
  const validInput =
    parsed.valid.length > 0 &&
    parsed.valid.length <= MAX_BATCH_SIZE &&
    parsed.duplicates.length === 0 &&
    parsed.unsupported.length === 0 &&
    parsed.valid.every((item, index) => item === message.items[index]);

  if (!validInput) {
    return { ok: false, error: "词表无效，请重新检查后再同步。" };
  }

  const existing = await getJob();
  if (existing && existing.status === "running") {
    return { ok: false, error: "已有同步任务正在运行。" };
  }

  const id = crypto.randomUUID();
  let job = await saveJob(createSyncJob(parsed.valid, id));

  try {
    const [sourceTab] = await chrome.tabs.query({
      active: true,
      currentWindow: true
    });
    const createProperties = { url: LIST_URL, active: true };
    if (Number.isInteger(sourceTab && sourceTab.windowId)) {
      createProperties.windowId = sourceTab.windowId;
    }
    const tab = await chrome.tabs.create(createProperties);
    if (!Number.isInteger(tab.id)) throw new Error("未获得标签页 ID");
    const sourceTabId = Number.isInteger(sourceTab && sourceTab.id)
      ? sourceTab.id
      : null;
    job = await saveJob(attachTab(job, tab.id, sourceTabId));
    return { ok: true, job };
  } catch {
    job = await saveJob(failJob(job, "无法打开 X 设置页面。"));
    return { ok: false, error: job.error, job };
  }
}

async function getSync(sender) {
  const job = await getJob();
  if (
    sender.tab &&
    (
      !job ||
      sender.tab.id !== job.tabId ||
      !ALLOWED_PATHS.has(senderPath(sender))
    )
  ) {
    return { ok: true, job: null };
  }
  return { ok: true, job };
}

async function cancelSync(message, sender) {
  const job = await getJob();
  if (!job || job.status !== "running") {
    return { ok: true, job };
  }

  if (
    sender.tab &&
    (
      sender.tab.id !== job.tabId ||
      !ALLOWED_PATHS.has(senderPath(sender))
    )
  ) {
    return { ok: false, error: "该标签页不属于当前任务。" };
  }
  if (message.jobId !== job.id) {
    return { ok: false, error: "任务已过期。" };
  }
  if (!Number.isInteger(message.index) || message.index !== job.index) {
    return { ok: false, error: "任务索引已变化。" };
  }

  const reason = job.phase === "submitted"
    ? "已取消；当前词可能已经写入，后续词不会再提交。"
    : "已取消；后续词不会再提交。";
  const cancelled = await saveJob(cancelJob(job, reason));
  await sendToTab(cancelled.tabId, { type: "sync:cancel", job: cancelled });
  return { ok: true, job: cancelled };
}

async function pageReady(message, sender) {
  let job = await getJob();
  const path = senderPath(sender);
  if (!path || !ALLOWED_PATHS.has(path)) {
    return { ok: false, error: "页面不在允许的 X 设置范围内。" };
  }
  if (!matchesCurrentMessage(job, message, sender.tab.id)) {
    if (job && job.tabId === sender.tab.id && job.status !== "running") {
      return { ok: true, command: "show", job };
    }
    return { ok: false, error: "任务、索引或标签页不匹配。" };
  }

  if (path === LIST_PATH) {
    if (job.phase === "scanning") {
      const existingKeywords = Array.isArray(message.existingKeywords)
        ? message.existingKeywords.filter((keyword) => typeof keyword === "string")
        : [];
      job = await saveJob(finishExistingScan(job, existingKeywords));
      await goToNext(job, false);
      return { ok: true, command: "show", job };
    }
    if (job.phase === "submitted") {
      job = await saveJob(markSuccess(job));
      await goToNext(job, false);
      return { ok: true, command: "show", job };
    }
    if (job.phase === "opening") {
      await chrome.tabs.update(job.tabId, { url: ADD_URL });
      return { ok: true, command: "show", job };
    }
    return {
      ok: false,
      error: "当前任务未提交，却进入了隐藏字词列表。"
    };
  }

  if (job.phase === "submitted") {
    return { ok: true, command: "wait", job };
  }
  if (job.phase === "opening") {
    job = await saveJob(markFilling(job));
  }
  if (job.phase !== "filling") {
    return { ok: true, command: "show", job };
  }
  // filling 尚未点击保存，页面刷新或 Service Worker 重启后可安全重发。
  return {
    ok: true,
    command: "run",
    job,
    keyword: currentKeyword(job),
    index: job.index
  };
}

async function willSubmit(message, sender) {
  let job = await getJob();
  if (
    !matchesCurrentMessage(job, message, sender.tab && sender.tab.id) ||
    senderPath(sender) !== ADD_PATH ||
    job.phase !== "filling"
  ) {
    return { ok: false, error: "提交许可已失效。" };
  }

  job = await saveJob(markSubmitted(job));
  return { ok: true, job };
}

async function itemError(message, sender) {
  let job = await getJob();
  if (
    !matchesCurrentMessage(job, message, sender.tab && sender.tab.id) ||
    senderPath(sender) !== ADD_PATH
  ) {
    return { ok: false, error: "任务、索引或标签页不匹配。" };
  }

  const reason = safeReason(message.reason, "X 表单返回了错误。");
  if (message.kind === "system" || message.kind === "ambiguous") {
    job = await stopBatch(job, reason);
    return { ok: true, job };
  }
  if (
    !["duplicate", "validation"].includes(message.kind) ||
    !["filling", "submitted"].includes(job.phase)
  ) {
    return { ok: false, error: "不支持的错误类型或任务阶段。" };
  }

  job = await saveJob(markItemError(job, message.kind, reason));
  await goToNext(job, true);
  return { ok: true, job };
}

async function dispatch(message, sender) {
  if (!message || typeof message.type !== "string") {
    return { ok: false, error: "消息格式无效。" };
  }
  switch (message.type) {
    case "sync:start":
      return startSync(message, sender);
    case "sync:get":
      return getSync(sender);
    case "sync:cancel":
      return cancelSync(message, sender);
    case "sync:page-ready":
      return pageReady(message, sender);
    case "sync:will-submit":
      return willSubmit(message, sender);
    case "sync:item-error":
      return itemError(message, sender);
    default:
      return { ok: false, error: "未知消息类型。" };
  }
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  dispatch(message, sender)
    .then(sendResponse)
    .catch(async () => {
      const error = "扩展内部错误，任务已停止。";
      let job = null;
      try {
        job = await getJob();
        if (job && job.status === "running") {
          job = await stopBatch(job, error);
        }
      } catch {
        // Storage may itself be unavailable.
      }
      sendResponse({ ok: false, error, job });
    });
  return true;
});

chrome.tabs.onRemoved.addListener(async (tabId) => {
  const job = await getJob();
  if (job && job.status === "running" && job.tabId === tabId) {
    const reason = job.phase === "submitted"
      ? "X 标签页已关闭；当前词可能已经写入，后续词不会再提交。"
      : "X 标签页已关闭；后续词不会再提交。";
    await saveJob(cancelJob(job, reason));
  }
});

chrome.tabs.onUpdated.addListener(async (tabId, changeInfo, tab) => {
  if (changeInfo.status !== "complete") return;
  const job = await getJob();
  if (!job || job.status !== "running" || job.tabId !== tabId) return;

  let path = null;
  try {
    const url = new URL(tab.url);
    if (url.origin === "https://x.com") path = url.pathname;
  } catch {
    // Invalid or unavailable URL is handled below.
  }

  if (!path || !ALLOWED_PATHS.has(path)) {
    const reason = job.phase === "submitted"
      ? "X 页面离开了受控设置页；当前词可能已经写入，已停止整批。"
      : "X 页面离开了受控设置页，可能需要重新登录。";
    await stopBatch(job, reason);
    return;
  }
  await sendToTab(tabId, { type: "sync:run-item", command: "wake" });
});

async function resumeJob() {
  const job = await getJob();
  if (!job || job.status !== "running") return;
  if (!Number.isInteger(job.tabId)) {
    await saveJob(failJob(job, "同步标签页尚未创建，任务已停止。"));
    return;
  }
  try {
    const tab = await chrome.tabs.get(job.tabId);
    const url = new URL(tab.url);
    if (url.origin !== "https://x.com" || !ALLOWED_PATHS.has(url.pathname)) {
      await stopBatch(job, "X 页面已离开受控设置页。");
      return;
    }
    await sendToTab(job.tabId, { type: "sync:run-item", command: "wake" });
  } catch {
    await saveJob(cancelJob(job, "X 标签页不存在；后续词不会再提交。"));
  }
}

void resumeJob();

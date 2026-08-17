import { MAX_BATCH_SIZE, parseKeywordText } from "./shared.js";

const elements = {
  keywords: document.getElementById("keywords"),
  validCount: document.getElementById("valid-count"),
  duplicateCount: document.getElementById("duplicate-count"),
  unsupportedCount: document.getElementById("unsupported-count"),
  inputMessage: document.getElementById("input-message"),
  start: document.getElementById("start"),
  panel: document.getElementById("job-panel"),
  status: document.getElementById("job-status"),
  progress: document.getElementById("job-progress"),
  position: document.getElementById("job-position"),
  current: document.getElementById("current-keyword"),
  counts: document.getElementById("job-counts"),
  error: document.getElementById("job-error"),
  view: document.getElementById("view-x"),
  cancel: document.getElementById("cancel")
};

let parsed = parseKeywordText("");
let currentJob = null;
let saveTimer = null;

function send(message) {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage(message, (response) => {
      if (chrome.runtime.lastError) {
        resolve({ ok: false, error: chrome.runtime.lastError.message });
        return;
      }
      resolve(response || { ok: false, error: "扩展后台没有响应。" });
    });
  });
}

function storageGet(key) {
  return new Promise((resolve) => {
    chrome.storage.local.get(key, (result) => resolve(result[key] || ""));
  });
}

function storageSet(value) {
  return new Promise((resolve) => {
    chrome.storage.local.set({ keywordsText: value }, resolve);
  });
}

function renderInput() {
  parsed = parseKeywordText(elements.keywords.value);
  elements.validCount.textContent = String(parsed.valid.length);
  elements.duplicateCount.textContent = String(parsed.duplicates.length);
  elements.unsupportedCount.textContent = String(parsed.unsupported.length);

  if (parsed.tooMany) {
    elements.inputMessage.textContent =
      "有效词超过 " + MAX_BATCH_SIZE + " 个，请拆分批次。";
  } else if (parsed.unsupported.length) {
    elements.inputMessage.textContent =
      "正则形式不受支持，已排除：" + parsed.unsupported.join("、");
  } else {
    elements.inputMessage.textContent = "";
  }

  elements.start.disabled =
    parsed.valid.length === 0 ||
    parsed.tooMany ||
    Boolean(currentJob && currentJob.status === "running");
}

function jobStatus(job) {
  return {
    running: job.phase === "submitted" ? "等待 X 确认" : "进行中",
    completed: "已完成",
    cancelled: "已取消",
    failed: "已停止"
  }[job.status] || job.status;
}

function renderJob(job) {
  currentJob = job;
  elements.panel.hidden = !job;
  if (!job) {
    renderInput();
    return;
  }

  const total = job.items.length;
  const currentNumber = job.status === "running"
    ? Math.min(job.index + 1, total)
    : Math.min(job.index, total);
  elements.status.textContent = jobStatus(job);
  elements.progress.max = Math.max(total, 1);
  elements.progress.value = Math.min(job.index, total);
  elements.position.textContent = currentNumber + " / " + total;
  elements.current.textContent =
    job.status === "running" && job.items[job.index]
      ? "当前：" + job.items[job.index]
      : "";
  elements.counts.textContent =
    "成功 " + job.successCount +
    " · 跳过 " + job.skipped.length +
    " · 失败 " + job.failed.length;
  elements.error.textContent = job.error || "";
  elements.view.disabled = !Number.isInteger(job.tabId);
  elements.cancel.disabled = job.status !== "running";
  renderInput();
}

async function refreshJob() {
  const response = await send({ type: "sync:get" });
  if (response.ok) renderJob(response.job);
}

elements.keywords.addEventListener("input", () => {
  renderInput();
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => void storageSet(elements.keywords.value), 200);
});

elements.start.addEventListener("click", async () => {
  renderInput();
  if (elements.start.disabled) return;
  await storageSet(elements.keywords.value);

  const confirmed = confirm(
    "将向当前登录的 X 账号写入 " + parsed.valid.length + " 个隐藏字词。\n\n" +
    "固定选项：主页时间线 + 通知、来自任何人、永久。\n" +
    "扩展会打开一个可见标签页并逐条点击保存。\n\n继续吗？"
  );
  if (!confirmed) return;

  elements.start.disabled = true;
  elements.inputMessage.textContent = "";
  const response = await send({ type: "sync:start", items: parsed.valid });
  if (!response.ok) {
    elements.inputMessage.textContent = response.error || "无法启动同步。";
  }
  if (response.job) renderJob(response.job);
  renderInput();
});

elements.view.addEventListener("click", () => {
  if (!currentJob || !Number.isInteger(currentJob.tabId)) return;
  chrome.tabs.update(currentJob.tabId, { active: true }, () => {
    if (chrome.runtime.lastError) {
      elements.error.textContent = "X 标签页已不可用。";
    }
  });
});

elements.cancel.addEventListener("click", async () => {
  if (!currentJob || currentJob.status !== "running") return;
  if (
    currentJob.phase === "submitted" &&
    !confirm("当前词可能已经写入。取消只会阻止后续词，仍要继续吗？")
  ) {
    return;
  }

  elements.cancel.disabled = true;
  const response = await send({
    type: "sync:cancel",
    jobId: currentJob.id,
    index: currentJob.index
  });
  if (response.job) renderJob(response.job);
  if (!response.ok) elements.error.textContent = response.error;
});

elements.keywords.value = await storageGet("keywordsText");
renderInput();
await refreshJob();
setInterval(() => void refreshJob(), 700);

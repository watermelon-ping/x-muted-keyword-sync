import { MAX_BATCH_SIZE, parseKeywordText } from "./shared.js";

const parseNameFilterText = globalThis.XMutedNameRules.parseText;

const elements = {
  tabs: [...document.querySelectorAll('[role="tab"]')],
  keywordsTab: document.getElementById("keywords-tab"),
  keywordsPanel: document.getElementById("keywords-panel"),
  keywords: document.getElementById("keywords"),
  validCount: document.getElementById("valid-count"),
  duplicateCount: document.getElementById("duplicate-count"),
  unsupportedCount: document.getElementById("unsupported-count"),
  inputMessage: document.getElementById("input-message"),
  nameFilters: document.getElementById("name-filters"),
  nameValidCount: document.getElementById("name-valid-count"),
  nameDuplicateCount: document.getElementById("name-duplicate-count"),
  nameUnsupportedCount: document.getElementById("name-unsupported-count"),
  nameMessage: document.getElementById("name-message"),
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
let parsedNameFilters = parseNameFilterText("", MAX_BATCH_SIZE);
let currentJob = null;
let keywordSaveTimer = null;

function activateTab(tab, focus = true) {
  for (const candidate of elements.tabs) {
    const selected = candidate === tab;
    candidate.setAttribute("aria-selected", String(selected));
    candidate.tabIndex = selected ? 0 : -1;
    document.getElementById(candidate.getAttribute("aria-controls")).hidden =
      !selected;
  }
  if (focus) tab.focus();
}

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

function storageSet(values) {
  return new Promise((resolve) => {
    chrome.storage.local.set(values, resolve);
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

function renderNameFilters() {
  parsedNameFilters = parseNameFilterText(
    elements.nameFilters.value,
    MAX_BATCH_SIZE
  );
  elements.nameValidCount.textContent = String(parsedNameFilters.valid.length);
  elements.nameDuplicateCount.textContent = String(
    parsedNameFilters.duplicates.length
  );
  elements.nameUnsupportedCount.textContent = String(
    parsedNameFilters.unsupported.length
  );

  if (parsedNameFilters.tooMany) {
    elements.nameMessage.textContent =
      "超过 " + MAX_BATCH_SIZE + " 个，仅前 " + MAX_BATCH_SIZE + " 个生效。";
  } else if (parsedNameFilters.unsupported.length) {
    elements.nameMessage.textContent =
      "无效或会匹配空文本的正则，已排除：" +
      parsedNameFilters.unsupported.join("、");
  } else {
    elements.nameMessage.textContent = "";
  }
}

function saveNameFilters() {
  return storageSet({
    nameFiltersText: elements.nameFilters.value,
    nameFilters: parsedNameFilters.valid.slice(0, MAX_BATCH_SIZE)
  });
}

function jobStatus(job) {
  return {
    running: job.phase === "scanning"
      ? "检查已有词"
      : job.phase === "submitted" ? "等待 X 确认" : "进行中",
    completed: "已完成",
    cancelled: "已取消",
    failed: "已停止"
  }[job.status] || job.status;
}

function renderJob(job) {
  const previousJobId = currentJob?.id;
  currentJob = job;
  elements.keywordsPanel.dataset.jobStatus = job?.status || "";
  elements.panel.hidden = !job;
  if (!job) {
    renderInput();
    return;
  }

  if (job.status === "running" && job.id !== previousJobId) {
    activateTab(elements.keywordsTab, false);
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
  elements.progress.hidden = job.status !== "running";
  elements.position.hidden = job.status !== "running";
  elements.current.hidden = job.status !== "running";
  elements.cancel.hidden = job.status !== "running";
  elements.cancel.disabled = job.status !== "running";
  renderInput();
}

async function refreshJob() {
  const response = await send({ type: "sync:get" });
  if (response.ok) renderJob(response.job);
}

elements.tabs.forEach((tab, index) => {
  tab.addEventListener("click", () => activateTab(tab));
  tab.addEventListener("keydown", (event) => {
    let next = index;
    if (event.key === "ArrowRight") next = (index + 1) % elements.tabs.length;
    else if (event.key === "ArrowLeft") {
      next = (index - 1 + elements.tabs.length) % elements.tabs.length;
    } else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = elements.tabs.length - 1;
    else return;

    event.preventDefault();
    activateTab(elements.tabs[next]);
  });
});

elements.keywords.addEventListener("input", () => {
  renderInput();
  clearTimeout(keywordSaveTimer);
  keywordSaveTimer = setTimeout(
    () => void storageSet({ keywordsText: elements.keywords.value }),
    200
  );
});

elements.nameFilters.addEventListener("input", () => {
  renderNameFilters();
  void saveNameFilters();
});

elements.start.addEventListener("click", async () => {
  renderInput();
  if (elements.start.disabled) return;
  await storageSet({ keywordsText: elements.keywords.value });

  const confirmed = confirm(
    "将检查并同步当前登录的 X 账号中的 " + parsed.valid.length + " 个隐藏字词。\n\n" +
    "固定选项：主页时间线 + 通知、来自任何人、永久。\n" +
    "扩展会先读取 X 已隐藏词列表，再逐条保存缺失词。\n\n继续吗？"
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
elements.nameFilters.value = await storageGet("nameFiltersText");
renderInput();
renderNameFilters();
await saveNameFilters();
await refreshJob();
setInterval(() => void refreshJob(), 700);

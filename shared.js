export const MAX_BATCH_SIZE = 50;
export const ADD_URL = "https://x.com/settings/add_muted_keyword";
export const LIST_URL = "https://x.com/settings/muted_keywords";
export const ADD_PATH = "/settings/add_muted_keyword";
export const LIST_PATH = "/settings/muted_keywords";

const REGEX_LITERAL = /^\/.+\/[a-z]*$/i;

export function parseKeywordText(text) {
  const valid = [];
  const duplicates = [];
  const unsupported = [];
  const seen = new Map();

  for (const rawLine of String(text || "").split(/\r?\n/)) {
    const keyword = rawLine.trim();
    if (!keyword) continue;

    if (REGEX_LITERAL.test(keyword)) {
      unsupported.push(keyword);
      continue;
    }

    const key = keyword.toLowerCase();
    if (seen.has(key)) {
      duplicates.push({ keyword, duplicateOf: seen.get(key) });
      continue;
    }

    seen.set(key, keyword);
    valid.push(keyword);
  }

  return {
    valid,
    duplicates,
    unsupported,
    tooMany: valid.length > MAX_BATCH_SIZE
  };
}

export function createSyncJob(items, id, startedAt = Date.now()) {
  return {
    id,
    tabId: null,
    sourceTabId: null,
    status: "running",
    phase: "scanning",
    items: [...items],
    index: 0,
    successCount: 0,
    skipped: [],
    failed: [],
    startedAt,
    error: null
  };
}

export function finishExistingScan(job, existingKeywords) {
  const existing = new Set(
    existingKeywords.map((keyword) => keyword.trim().toLowerCase())
  );
  const skipped = [];
  const pending = [];

  for (const keyword of job.items) {
    (existing.has(keyword.toLowerCase()) ? skipped : pending).push(keyword);
  }

  return {
    ...job,
    items: [...skipped, ...pending],
    index: skipped.length,
    status: pending.length ? "running" : "completed",
    phase: "opening",
    skipped: [
      ...job.skipped,
      ...skipped.map((keyword) => ({
        keyword,
        reason: "X 已隐藏词列表中已存在"
      }))
    ]
  };
}

export function currentKeyword(job) {
  return job.items[job.index] || null;
}

export function attachTab(job, tabId, sourceTabId = null) {
  return { ...job, tabId, sourceTabId };
}

export function isXPostUrl(value) {
  try {
    const url = new URL(value);
    return (
      url.origin === "https://x.com" &&
      /\/status\/\d+(?:\/|$)/.test(url.pathname)
    );
  } catch {
    return false;
  }
}

export function markFilling(job) {
  return { ...job, phase: "filling" };
}

export function markSubmitted(job) {
  return { ...job, phase: "submitted" };
}

function advance(job, changes) {
  const nextIndex = job.index + 1;
  const completed = nextIndex >= job.items.length;
  return {
    ...job,
    ...changes,
    index: nextIndex,
    status: completed ? "completed" : "running",
    phase: "opening",
    error: null
  };
}

export function markSuccess(job) {
  return advance(job, { successCount: job.successCount + 1 });
}

export function markItemError(job, kind, reason) {
  const entry = { keyword: currentKeyword(job), reason };
  if (kind === "duplicate") {
    return advance(job, { skipped: [...job.skipped, entry] });
  }
  if (kind === "validation") {
    return advance(job, { failed: [...job.failed, entry] });
  }
  throw new Error("Unsupported item error kind");
}

export function cancelJob(job, reason) {
  return { ...job, status: "cancelled", error: reason };
}

export function failJob(job, reason) {
  return { ...job, status: "failed", error: reason };
}

export function matchesCurrentMessage(job, message, tabId) {
  return Boolean(
    job &&
    job.status === "running" &&
    job.id === message.jobId &&
    job.index === message.index &&
    job.tabId === tabId
  );
}

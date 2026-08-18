import test from "node:test";
import assert from "node:assert/strict";
import {
  MAX_BATCH_SIZE,
  attachTab,
  cancelJob,
  createSyncJob,
  failJob,
  finishExistingScan,
  isXPostUrl,
  markFilling,
  markItemError,
  markSubmitted,
  markSuccess,
  matchesCurrentMessage,
  parseKeywordText
} from "../shared.js";

test("词表清理空行、保留原文并按大小写去重", () => {
  const parsed = parseKeywordText(
    "  Foo  \n\nfoo\nＦｏｏ\nemoji 😀\n#话题\n@User\n普通/文本"
  );

  assert.deepEqual(parsed.valid, [
    "Foo",
    "Ｆｏｏ",
    "emoji 😀",
    "#话题",
    "@User",
    "普通/文本"
  ]);
  assert.deepEqual(parsed.duplicates, [
    { keyword: "foo", duplicateOf: "Foo" }
  ]);
  assert.deepEqual(parsed.unsupported, []);
});

test("正则形式被排除，普通短语与标点保留", () => {
  const parsed = parseKeywordText("/spam/i\n/a.+b/gu\nhello world\nC++");
  assert.deepEqual(parsed.valid, ["hello world", "C++"]);
  assert.deepEqual(parsed.unsupported, ["/spam/i", "/a.+b/gu"]);
});

test("50 条有效词是上限，51 条触发拆批", () => {
  const fifty = Array.from(
    { length: MAX_BATCH_SIZE },
    (_, index) => "词" + index
  ).join("\n");
  assert.equal(parseKeywordText(fifty).tooMany, false);
  assert.equal(parseKeywordText(fifty + "\n额外").tooMany, true);
});

test("只把 X 的具体帖子地址识别为需要刷新", () => {
  assert.equal(isXPostUrl("https://x.com/user/status/123"), true);
  assert.equal(isXPostUrl("https://x.com/i/web/status/123/photo/1"), true);
  assert.equal(isXPostUrl("https://x.com/home"), false);
  assert.equal(isXPostUrl("https://example.com/user/status/123"), false);
  assert.equal(isXPostUrl("not a url"), false);
});

test("成功、跳过与表单失败按顺序推进", () => {
  let job = createSyncJob(["一", "二", "三"], "job-1", 123);
  job = attachTab(job, 7, 6);
  assert.equal(job.sourceTabId, 6);
  job = finishExistingScan(job, []);
  assert.equal(job.phase, "opening");
  job = markSubmitted(markFilling(job));
  job = markSuccess(job);
  assert.equal(job.index, 1);
  assert.equal(job.successCount, 1);
  assert.equal(job.phase, "opening");

  job = markItemError(markSubmitted(markFilling(job)), "duplicate", "已存在");
  assert.equal(job.index, 2);
  assert.deepEqual(job.skipped, [{ keyword: "二", reason: "已存在" }]);

  job = markItemError(markFilling(job), "validation", "表单拒绝");
  assert.equal(job.status, "completed");
  assert.equal(job.index, 3);
  assert.deepEqual(job.failed, [{ keyword: "三", reason: "表单拒绝" }]);
});

test("同步前按 X 列表跳过已存在词，不再逐条打开表单", () => {
  const job = finishExistingScan(
    createSyncJob(["已有", "新增", "EMOJI 👺"], "job-scan"),
    ["已有", "emoji 👺"]
  );

  assert.deepEqual(job.items, ["已有", "EMOJI 👺", "新增"]);
  assert.equal(job.index, 2);
  assert.equal(job.status, "running");
  assert.equal(job.phase, "opening");
  assert.deepEqual(job.skipped, [
    { keyword: "已有", reason: "X 已隐藏词列表中已存在" },
    { keyword: "EMOJI 👺", reason: "X 已隐藏词列表中已存在" }
  ]);

  const completed = finishExistingScan(
    createSyncJob(["已有"], "job-all-existing"),
    ["已有"]
  );
  assert.equal(completed.status, "completed");
  assert.equal(completed.index, 1);
});

test("取消与系统性错误终止整批", () => {
  const filling = markFilling(createSyncJob(["一"], "job-2"));
  const cancelled = cancelJob(filling, "用户取消");
  const failed = failJob(filling, "选择器失效");

  assert.equal(cancelled.status, "cancelled");
  assert.equal(cancelled.index, 0);
  assert.equal(failed.status, "failed");
  assert.equal(failed.error, "选择器失效");
});

test("消息必须匹配任务、索引和受控标签页", () => {
  const job = attachTab(createSyncJob(["一"], "current"), 42);
  const message = { jobId: "current", index: 0 };

  assert.equal(matchesCurrentMessage(job, message, 42), true);
  assert.equal(matchesCurrentMessage(job, { ...message, jobId: "old" }, 42), false);
  assert.equal(matchesCurrentMessage(job, { ...message, index: 1 }, 42), false);
  assert.equal(matchesCurrentMessage(job, message, 43), false);
  assert.equal(
    matchesCurrentMessage(cancelJob(job, "取消"), message, 42),
    false
  );
});

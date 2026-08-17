import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";

const [rulesSource, source] = await Promise.all([
  readFile(new URL("../name-rules.js", import.meta.url), "utf8"),
  readFile(new URL("../name-filter.js", import.meta.url), "utf8")
]);
const context = {};
context.globalThis = context;
vm.runInNewContext(rulesSource, context);
vm.runInNewContext(source, context);
const rules = context.XMutedNameRules;
const filter = context.XMutedNameFilter;

test("名称规则支持普通文字与正则，并排除无效或空匹配表达式", () => {
  const parsed = rules.parseText(
    "  同城  \nSPAM\nspam\n/约[范萢]/u\n/[broken/u\n/a*/"
  );
  assert.deepEqual(
    [...parsed.valid],
    ["同城", "SPAM", "/约[范萢]/u"]
  );
  assert.deepEqual(JSON.parse(JSON.stringify(parsed.duplicates)), [
    { keyword: "spam", duplicateOf: "SPAM" }
  ]);
  assert.deepEqual([...parsed.unsupported], ["/[broken/u", "/a*/"]);
});

test("普通规则保持大小写不敏感且正则元字符按文字处理", () => {
  const compiled = rules.compileRules(["真实", "spambot", "C++"]);
  assert.equal(
    rules.matchingRule("真实🌙幕幕", "@tantanjo146794", compiled),
    "真实"
  );
  assert.equal(rules.matchingRule("普通用户", "@SpamBot", compiled), "spambot");
  assert.equal(rules.matchingRule("C--", "@normal", compiled), null);
  assert.equal(rules.matchingRule("C++教程", "@normal", compiled), "C++");
});

test("正则匹配显示名称或 @用户名并兼容 emoji 显示选择符", () => {
  const compiled = rules.compileRules([
    "/约[范萢]/u",
    "/^@spam\\d+$/i",
    "/❤️|🍁/gu"
  ]);
  assert.equal(rules.matchingRule("💞约萢资源", "@normal", compiled), "/约[范萢]/u");
  assert.equal(rules.matchingRule("普通用户", "@Spam42", compiled), "/^@spam\\d+$/i");
  assert.equal(rules.matchingRule("❤推荐", "@normal", compiled), "/❤️|🍁/gu");
  assert.equal(rules.matchingRule("🍁推荐", "@normal", compiled), "/❤️|🍁/gu");
  assert.equal(rules.matchingRule("SPAM", "@normal", rules.compileRules(["/spam/"])), null);
});

test("作者名称按 DOM 顺序包含 emoji 图片的 alt 文本", () => {
  const text = (value) => ({ nodeType: 3, textContent: value });
  const emoji = (alt) => ({ nodeType: 1, nodeName: "IMG", alt, childNodes: [] });
  const span = (...childNodes) => ({ nodeType: 1, nodeName: "SPAN", childNodes });

  assert.equal(
    filter.textWithEmoji(span(emoji("💞"), text("约范"), emoji("❤️"))),
    "💞约范❤️"
  );
});

test("只过滤帖子回复和通知，帖子详情主帖保留", () => {
  assert.equal(filter.shouldFilterPath("/notifications"), true);
  assert.equal(filter.shouldFilterPath("/notifications/mentions"), true);
  assert.equal(filter.shouldFilterPath("/user/status/123"), true);
  assert.equal(filter.shouldFilterPath("/home"), false);

  assert.equal(filter.shouldFilterCard("/user/status/123", false), false);
  assert.equal(filter.shouldFilterCard("/user/status/123", true), true);
  assert.equal(filter.shouldFilterCard("/notifications", false), true);
});

import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const manifest = JSON.parse(
  await readFile(new URL("../manifest.json", import.meta.url), "utf8")
);

test("manifest 只申请 storage 与 X 主机权限", () => {
  assert.deepEqual(manifest.permissions, ["storage"]);
  assert.deepEqual(manifest.host_permissions, ["https://x.com/*"]);
  assert.equal(manifest.minimum_chrome_version, "102");

  const forbidden = ["cookies", "tabs", "scripting", "webRequest"];
  for (const permission of forbidden) {
    assert.equal(manifest.permissions.includes(permission), false);
  }
});

test("内容脚本只匹配两个 X 设置页面", () => {
  assert.equal(manifest.content_scripts.length, 1);
  assert.deepEqual(manifest.content_scripts[0].matches, [
    "https://x.com/settings/add_muted_keyword*",
    "https://x.com/settings/muted_keywords*"
  ]);
});

test("扩展与工具栏图标齐全且 PNG 尺寸正确", async () => {
  const expected = {
    "16": "icons/icon-16.png",
    "32": "icons/icon-32.png",
    "48": "icons/icon-48.png",
    "128": "icons/icon-128.png"
  };
  assert.deepEqual(manifest.icons, expected);
  assert.deepEqual(manifest.action.default_icon, expected);

  for (const [size, path] of Object.entries(expected)) {
    const png = await readFile(root + path);
    assert.equal(png.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
    assert.equal(png.readUInt32BE(16), Number(size));
    assert.equal(png.readUInt32BE(20), Number(size));
  }
});

test("提交中的新增页只等待结果，不会立即判定失败", async () => {
  const [background, content] = await Promise.all([
    readFile(root + "background.js", "utf8"),
    readFile(root + "content.js", "utf8")
  ]);
  assert.match(
    background,
    /job\.phase === "submitted"\) \{\s+return \{ ok: true, command: "wait", job \}/
  );
  assert.doesNotMatch(background, /提交结果无法确认/);
  assert.match(
    content,
    /response\.command === "wait"[\s\S]*watchSubmission\(response\.job/
  );
});

test("SPA 跳转后优先使用受控标签页的当前 URL", async () => {
  const background = await readFile(root + "background.js", "utf8");
  assert.match(background, /new URL\(sender\.tab\.url \|\| sender\.url\)/);
  assert.doesNotMatch(background, /new URL\(sender\.url \|\| sender\.tab\.url\)/);
});

test("完成后关闭任务页、返回原始页，并只刷新具体帖子", async () => {
  const background = await readFile(root + "background.js", "utf8");
  assert.match(
    background,
    /chrome\.tabs\.query\(\{\s*active: true,\s*currentWindow: true\s*\}\)/
  );
  assert.match(background, /chrome\.tabs\.remove\(syncTabId\)/);
  assert.match(
    background,
    /chrome\.tabs\.update\(job\.sourceTabId, \{ active: true \}\)/
  );
  assert.match(
    background,
    /isXPostUrl\(sourceTab\.url\)[\s\S]*chrome\.tabs\.reload\(job\.sourceTabId\)/
  );
});

test("关键词字段的内联重复提示会被识别为跳过", async () => {
  const content = await readFile(root + "content.js", "utf8");
  assert.match(content, /\.closest\("label"\)\s*\?\.\s*parentElement/);
  assert.match(content, /field\.querySelectorAll\("span"\)/);
  assert.match(
    content,
    /saveState\.duplicate[\s\S]*reportItemError\(job, "duplicate"/
  );
});

test("运行时代码不读取 Cookie、不请求私有 API", async () => {
  const files = ["background.js", "content.js", "popup.js"];
  const source = (
    await Promise.all(files.map((file) => readFile(root + file, "utf8")))
  ).join("\n");

  assert.doesNotMatch(source, /chrome\.cookies/);
  assert.doesNotMatch(source, /\bfetch\s*\(/);
  assert.doesNotMatch(source, /\/i\/api|\/graphql/i);
});

test("协议消息名称固定且齐全", async () => {
  const files = ["background.js", "content.js", "popup.js"];
  const source = (
    await Promise.all(files.map((file) => readFile(root + file, "utf8")))
  ).join("\n");
  const expected = [
    "sync:start",
    "sync:get",
    "sync:cancel",
    "sync:page-ready",
    "sync:run-item",
    "sync:will-submit",
    "sync:item-error"
  ];
  for (const type of expected) assert.match(source, new RegExp(type));
});

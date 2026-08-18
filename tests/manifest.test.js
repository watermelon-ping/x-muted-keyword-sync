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

test("表单脚本保持在设置页，名称过滤脚本覆盖 X 页面", async () => {
  assert.equal(manifest.content_scripts.length, 2);
  const formScript = manifest.content_scripts.find((entry) =>
    entry.js.includes("content.js")
  );
  const nameFilterScript = manifest.content_scripts.find((entry) =>
    entry.js.includes("name-filter.js")
  );
  assert.deepEqual(formScript.matches, [
    "https://x.com/settings/add_muted_keyword*",
    "https://x.com/settings/muted_keywords*"
  ]);
  assert.deepEqual(nameFilterScript.matches, ["https://x.com/*"]);
  assert.deepEqual(nameFilterScript.js, ["name-rules.js", "name-filter.js"]);
  assert.deepEqual(nameFilterScript.css, ["name-filter.css"]);

  const popup = await readFile(root + "popup.html", "utf8");
  assert.ok(
    popup.indexOf('src="name-rules.js"') < popup.indexOf('src="popup.js"')
  );
});

test("弹窗以名称优先的双 Tab 在首屏展示并自动跟随系统主题", async () => {
  const [popup, styles, script] = await Promise.all([
    readFile(root + "popup.html", "utf8"),
    readFile(root + "popup.css", "utf8"),
    readFile(root + "popup.js", "utf8")
  ]);

  assert.match(popup, /role="tablist"/);
  assert.ok(popup.indexOf('id="name-tab"') < popup.indexOf('id="keywords-tab"'));
  assert.match(
    popup,
    /id="name-panel"[\s\S]{0,180}role="tabpanel"[\s\S]{0,180}aria-labelledby="name-tab"/
  );
  assert.match(
    popup,
    /id="keywords-panel"[\s\S]{0,220}role="tabpanel"[\s\S]{0,220}hidden/
  );
  assert.ok(
    popup.indexOf('id="keywords-panel"') < popup.indexOf('id="job-panel"')
  );
  assert.match(popup, /class="sync-editor"/);
  assert.match(styles, /color-scheme:\s*light dark/);
  assert.match(styles, /@media\s*\(prefers-color-scheme:\s*dark\)/);
  assert.match(
    styles,
    /body\s*{[\s\S]*height:\s*500px;[\s\S]*overflow:\s*hidden;/
  );
  assert.match(
    styles,
    /textarea\s*{[\s\S]*height:\s*180px;[\s\S]*min-height:\s*180px;[\s\S]*max-height:\s*180px;[\s\S]*flex:\s*0 0 180px;[\s\S]*overflow:\s*auto;/
  );
  assert.match(styles, /\.primary\s*{[\s\S]*margin-top:\s*10px;/);
  assert.match(
    styles,
    /#keywords-panel\[data-job-status="running"\]\s+\.sync-editor\s*{[\s\S]*display:\s*none;/
  );
  assert.match(
    styles,
    /#keywords-panel:not\(\[data-job-status=""\]\):not\(\[data-job-status="running"\]\)\s+textarea\s*{[\s\S]*min-height:\s*60px;[\s\S]*flex-shrink:\s*1;/
  );
  assert.match(
    styles,
    /#keywords-panel:not\(\[data-job-status=""\]\):not\(\[data-job-status="running"\]\)\s+\.actions\s*{[\s\S]*display:\s*none;/
  );
  assert.match(script, /setAttribute\("aria-selected", String\(selected\)\)/);
  assert.match(script, /event\.key === "ArrowRight"/);
  assert.match(script, /job\.id !== previousJobId/);
  assert.match(script, /dataset\.jobStatus = job\?\.status \|\| ""/);
  assert.match(
    script,
    /job\.status === "running"[\s\S]*activateTab\(elements\.keywordsTab, false\)/
  );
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

test("同步前先读取 X 列表并跳过明确存在的词", async () => {
  const [background, content] = await Promise.all([
    readFile(root + "background.js", "utf8"),
    readFile(root + "content.js", "utf8")
  ]);
  assert.match(background, /createProperties = \{ url: LIST_URL, active: true \}/);
  assert.match(
    background,
    /job\.phase === "scanning"[\s\S]*finishExistingScan\(job, existingKeywords\)/
  );
  assert.match(content, /function visibleMutedKeywords\(\)/);
  assert.match(content, /node\.nodeName === "IMG"[\s\S]*getAttribute\("alt"\)/);
  assert.match(
    content,
    /current\.job\.phase === "scanning"[\s\S]*scanExistingKeywords\(\)/
  );
});

test("运行时代码不读取 Cookie、不请求私有 API", async () => {
  const files = [
    "background.js",
    "content.js",
    "name-rules.js",
    "name-filter.js",
    "popup.js"
  ];
  const source = (
    await Promise.all(files.map((file) => readFile(root + file, "utf8")))
  ).join("\n");

  assert.doesNotMatch(source, /chrome\.cookies/);
  assert.doesNotMatch(source, /\bfetch\s*\(/);
  assert.doesNotMatch(source, /\/i\/api|\/graphql/i);
});

test("名称过滤只隐藏本机卡片，不执行账号操作", async () => {
  const [source, styles] = await Promise.all([
    readFile(root + "name-filter.js", "utf8"),
    readFile(root + "name-filter.css", "utf8")
  ]);
  assert.match(source, /card\.hidden = true/);
  assert.match(source, /data-x-mks-name-hidden/);
  assert.match(styles, /display:\s*none\s*!important/);
  assert.doesNotMatch(source, /\.click\s*\(/);
  assert.doesNotMatch(source, /chrome\.runtime\.sendMessage/);
});

test("名称规则修改后立即保存并触发页面重扫", async () => {
  const [popup, filter] = await Promise.all([
    readFile(root + "popup.js", "utf8"),
    readFile(root + "name-filter.js", "utf8")
  ]);
  assert.match(
    popup,
    /nameFilters\.addEventListener\("input", \(\) => \{\s*renderNameFilters\(\);\s*void saveNameFilters\(\);/
  );
  assert.doesNotMatch(popup, /nameFilterSaveTimer/);
  assert.match(
    filter,
    /chrome\.storage\.onChanged\.addListener[\s\S]*setRules\(changes\.nameFilters\.newValue\)/
  );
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

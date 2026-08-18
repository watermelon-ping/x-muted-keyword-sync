(() => {
  "use strict";

  const ADD_PATH = "/settings/add_muted_keyword";
  const LIST_PATH = "/settings/muted_keywords";
  const FORM_TIMEOUT_MS = 15000;
  const SUBMIT_TIMEOUT_MS = 15000;
  const LIST_SCAN_TIMEOUT_MS = 5000;
  const DUPLICATE_PATTERN = /already|duplicate|已存在|已经.*隐藏|重复/i;
  const SELECTORS = Object.freeze({
    main: "main",
    keyword: 'input[name="keyword"]',
    save: '[data-testid="settingsDetailSave"]',
    notificationSwitch: 'input[role="switch"]',
    notificationSource: 'input[name="mute_notifications_option"]',
    duration: 'input[name="time_duration"]',
    home: 'main input[type="checkbox"]:not([role="switch"])'
  });

  let latestJob = null;
  let activeRunKey = null;
  let activeSubmissionWatchKey = null;
  let knownPath = location.pathname;
  let announcing = false;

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

  function textElement(tag, text, className) {
    const element = document.createElement(tag);
    element.textContent = text;
    if (className) element.className = className;
    return element;
  }

  function ensureOverlay() {
    let root = document.getElementById("x-mks-overlay");
    if (root) return root;

    root = document.createElement("section");
    root.id = "x-mks-overlay";
    root.setAttribute("role", "status");
    root.setAttribute("aria-live", "polite");
    document.documentElement.append(root);
    return root;
  }

  function statusLabel(job) {
    return {
      running: "同步中",
      completed: "同步完成",
      cancelled: "同步已取消",
      failed: "同步已停止"
    }[job.status] || job.status;
  }

  function render(job) {
    latestJob = job;
    const root = ensureOverlay();
    root.replaceChildren();
    root.append(textElement("h2", "X 隐藏字词同步器"));
    root.append(textElement("p", statusLabel(job)));

    const total = job.items.length;
    const currentNumber = job.status === "running"
      ? Math.min(job.index + 1, total)
      : Math.min(job.index, total);
    const progress = document.createElement("progress");
    progress.max = Math.max(total, 1);
    progress.value = Math.min(job.index, total);
    progress.setAttribute("aria-label", "同步进度");
    root.append(progress);
    root.append(textElement("p", currentNumber + " / " + total, "x-mks-muted"));

    if (job.status === "running" && job.items[job.index]) {
      root.append(textElement("p", "当前：" + job.items[job.index]));
    }
    root.append(
      textElement(
        "p",
        "成功 " + job.successCount +
          " · 跳过 " + job.skipped.length +
          " · 失败 " + job.failed.length,
        "x-mks-muted"
      )
    );
    if (job.error) root.append(textElement("p", job.error));

    const cancel = document.createElement("button");
    cancel.type = "button";
    cancel.textContent = job.status === "running" ? "取消同步" : "任务已结束";
    cancel.disabled = job.status !== "running";
    cancel.addEventListener("click", async () => {
      cancel.disabled = true;
      const response = await send({
        type: "sync:cancel",
        jobId: job.id,
        index: job.index
      });
      if (response.job) render(response.job);
    });
    root.append(cancel);
  }

  function removeOverlay() {
    document.getElementById("x-mks-overlay")?.remove();
  }

  function inspectForm() {
    const main = document.querySelector(SELECTORS.main);
    const keywords = [...document.querySelectorAll(SELECTORS.keyword)];
    const saves = [...document.querySelectorAll(SELECTORS.save)];
    const switches = [...document.querySelectorAll(SELECTORS.notificationSwitch)];
    const sources = [...document.querySelectorAll(SELECTORS.notificationSource)];
    const durations = [...document.querySelectorAll(SELECTORS.duration)];
    const homes = [...document.querySelectorAll(SELECTORS.home)];

    if (
      !main ||
      keywords.length === 0 ||
      saves.length === 0 ||
      switches.length === 0 ||
      sources.length === 0 ||
      durations.length === 0 ||
      homes.length === 0
    ) {
      return { ready: false, reason: "X 表单尚未完整加载。" };
    }

    if (
      keywords.length !== 1 ||
      saves.length !== 1 ||
      switches.length !== 1 ||
      sources.length !== 2 ||
      durations.length !== 4 ||
      homes.length !== 1
    ) {
      return { ready: false, reason: "X 表单结构已变化，已停止以避免误操作。" };
    }

    return {
      ready: true,
      controls: {
        main,
        keyword: keywords[0],
        save: saves[0],
        notificationSwitch: switches[0],
        sources,
        durations,
        home: homes[0]
      }
    };
  }

  function waitForForm() {
    return new Promise((resolve) => {
      const startedAt = Date.now();
      let lastResult = inspectForm();
      const timer = setInterval(() => {
        lastResult = inspectForm();
        if (lastResult.ready || Date.now() - startedAt >= FORM_TIMEOUT_MS) {
          clearInterval(timer);
          resolve(lastResult);
        }
      }, 100);
    });
  }

  function setNativeValue(input, value) {
    const setter = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value"
    ).set;
    setter.call(input, value);
    input.dispatchEvent(new InputEvent("input", {
      bubbles: true,
      inputType: "insertText",
      data: value
    }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
  }

  function select(input) {
    if (!input.checked) input.click();
  }

  function pause(milliseconds) {
    return new Promise((resolve) => setTimeout(resolve, milliseconds));
  }

  function visibleMutedKeywords() {
    return [...document.querySelectorAll('main [role="link"]')]
      .filter((row) => row.querySelector("button"))
      .flatMap((row) => {
        const keyword = row.firstElementChild?.firstElementChild;
        const nodes = keyword
          ? [...keyword.childNodes].filter((node) =>
              node.nodeType !== Node.TEXT_NODE || node.textContent.trim()
            )
          : [];
        if (nodes.length !== 1) return [];

        const node = nodes[0];
        const value = node.nodeName === "IMG"
          ? node.getAttribute("alt")
          : node.textContent;
        return value && value.trim() ? [value.trim()] : [];
      });
  }

  async function scanExistingKeywords() {
    const startedAt = Date.now();
    while (
      !document.querySelector(`main a[href="${ADD_PATH}"]`) &&
      Date.now() - startedAt < LIST_SCAN_TIMEOUT_MS
    ) {
      await pause(100);
    }

    const found = new Set();
    let stablePasses = 0;
    let previousSize = -1;
    while (
      stablePasses < 3 &&
      Date.now() - startedAt < LIST_SCAN_TIMEOUT_MS
    ) {
      for (const keyword of visibleMutedKeywords()) found.add(keyword);
      stablePasses = found.size === previousSize ? stablePasses + 1 : 0;
      previousSize = found.size;

      const rows = [...document.querySelectorAll('main [role="link"]')]
        .filter((row) => row.querySelector("button"));
      rows.at(-1)?.scrollIntoView({ block: "end" });
      await pause(200);
    }
    return [...found];
  }

  async function configureForm(controls, keyword) {
    setNativeValue(controls.keyword, keyword);
    select(controls.home);
    select(controls.notificationSwitch);
    select(controls.sources[0]);
    select(controls.durations[0]);
    await pause(100);

    return (
      controls.keyword.value === keyword &&
      controls.home.checked &&
      controls.notificationSwitch.checked &&
      controls.sources[0].checked &&
      controls.durations[0].checked
    );
  }

  function saveIsEnabled(button) {
    return (
      !button.disabled &&
      button.getAttribute("aria-disabled") !== "true" &&
      !button.matches(":disabled")
    );
  }

  function waitForSave(button) {
    return new Promise((resolve) => {
      const startedAt = Date.now();
      const timer = setInterval(() => {
        const duplicate = currentDuplicateError();
        if (duplicate) {
          clearInterval(timer);
          resolve({ enabled: false, duplicate });
        } else if (saveIsEnabled(button)) {
          clearInterval(timer);
          resolve({ enabled: true, duplicate: null });
        } else if (Date.now() - startedAt >= 3000) {
          clearInterval(timer);
          resolve({ enabled: false, duplicate: null });
        }
      }, 100);
    });
  }

  function visibleErrors() {
    const alerts = [
      ...document.querySelectorAll(
        'main [role="alert"], [data-testid="toast"]'
      )
    ]
      .filter((element) => element.getClientRects().length > 0)
      .map((element) => element.textContent.trim())
      .filter(Boolean);

    const field = document
      .querySelector(SELECTORS.keyword)
      ?.closest("label")
      ?.parentElement;
    const inlineDuplicates = field
      ? [...field.querySelectorAll("span")]
          .filter((element) => element.getClientRects().length > 0)
          .map((element) => element.textContent.trim())
          .filter((text) => DUPLICATE_PATTERN.test(text))
      : [];

    return [...new Set([...alerts, ...inlineDuplicates])];
  }

  function currentDuplicateError() {
    return visibleErrors().find((text) => DUPLICATE_PATTERN.test(text)) || null;
  }

  async function reportItemError(job, kind, reason) {
    const response = await send({
      type: "sync:item-error",
      jobId: job.id,
      index: job.index,
      kind,
      reason
    });
    if (response.job) render(response.job);
  }

  function stillRunning(job) {
    return Boolean(
      latestJob &&
      latestJob.status === "running" &&
      latestJob.id === job.id &&
      latestJob.index === job.index
    );
  }

  function watchSubmission(job, previousErrors) {
    const watchKey = job.id + ":" + job.index;
    if (activeSubmissionWatchKey === watchKey) return;
    activeSubmissionWatchKey = watchKey;
    const startedAt = Date.now();
    function stopWatching(timer) {
      clearInterval(timer);
      if (activeSubmissionWatchKey === watchKey) {
        activeSubmissionWatchKey = null;
      }
    }
    const timer = setInterval(async () => {
      if (!stillRunning(job)) {
        stopWatching(timer);
        return;
      }
      if (location.pathname === LIST_PATH) {
        stopWatching(timer);
        await announceReady();
        return;
      }

      const error = visibleErrors().find((text) => !previousErrors.has(text));
      if (error) {
        stopWatching(timer);
        await reportItemError(
          job,
          DUPLICATE_PATTERN.test(error) ? "duplicate" : "validation",
          error
        );
        return;
      }

      if (Date.now() - startedAt >= SUBMIT_TIMEOUT_MS) {
        stopWatching(timer);
        await reportItemError(
          job,
          "ambiguous",
          "提交后 15 秒仍无法确认结果，已停止整批且不会自动重试。"
        );
      }
    }, 150);
  }

  async function runItem(command) {
    const job = command.job;
    const runKey = job.id + ":" + job.index;
    if (activeRunKey === runKey) return;
    activeRunKey = runKey;
    render(job);

    try {
      const form = await waitForForm();
      if (!stillRunning(job)) return;
      if (!form.ready) {
        await reportItemError(job, "system", form.reason);
        return;
      }

      if (!(await configureForm(form.controls, command.keyword))) {
        await reportItemError(
          job,
          "system",
          "无法确认固定隐藏选项，已停止以避免误操作。"
        );
        return;
      }
      if (!stillRunning(job)) return;

      const saveState = await waitForSave(form.controls.save);
      if (!stillRunning(job)) return;
      if (saveState.duplicate) {
        await reportItemError(job, "duplicate", saveState.duplicate);
        return;
      }
      if (!saveState.enabled) {
        await reportItemError(
          job,
          "validation",
          "X 未启用保存按钮，当前词已记为失败。"
        );
        return;
      }
      if (!stillRunning(job)) return;

      const permission = await send({
        type: "sync:will-submit",
        jobId: job.id,
        index: job.index
      });
      if (!permission.ok) {
        await announceReady();
        return;
      }
      render(permission.job);

      const latest = await send({ type: "sync:get" });
      if (
        !latest.job ||
        latest.job.status !== "running" ||
        latest.job.id !== job.id ||
        latest.job.index !== job.index ||
        latest.job.phase !== "submitted"
      ) {
        if (latest.job) render(latest.job);
        return;
      }

      const duplicate = currentDuplicateError();
      if (duplicate) {
        await reportItemError(job, "duplicate", duplicate);
        return;
      }
      const previousErrors = new Set(visibleErrors());
      form.controls.save.click();
      watchSubmission(latest.job, previousErrors);
    } catch {
      if (stillRunning(job)) {
        await reportItemError(
          job,
          "system",
          "X 表单处理异常，已停止整批且不会自动重试。"
        );
      }
    }
  }

  async function handleCommand(response) {
    if (!response) return;
    if (response.job) render(response.job);
    if (response.ok && response.command === "run") {
      await runItem(response);
    } else if (response.ok && response.command === "wait") {
      watchSubmission(response.job, new Set(visibleErrors()));
    }
  }

  async function announceReady() {
    if (announcing) return;
    announcing = true;
    try {
      const current = await send({ type: "sync:get" });
      if (!current.job) {
        latestJob = null;
        activeRunKey = null;
        removeOverlay();
        return;
      }
      render(current.job);
      if (current.job.status !== "running") return;

      const message = {
        type: "sync:page-ready",
        jobId: current.job.id,
        index: current.job.index,
        path: location.pathname
      };
      if (location.pathname === LIST_PATH && current.job.phase === "scanning") {
        message.existingKeywords = await scanExistingKeywords();
      }
      const response = await send(message);
      await handleCommand(response);
    } finally {
      announcing = false;
    }
  }

  chrome.runtime.onMessage.addListener((message) => {
    if (!message || typeof message.type !== "string") return;
    if (message.type === "sync:cancel" && message.job) {
      activeRunKey = null;
      render(message.job);
      return;
    }
    if (message.type !== "sync:run-item") return;
    if (message.command === "wake") {
      void announceReady();
    } else if (message.command === "show" && message.job) {
      render(message.job);
    } else if (message.command === "run") {
      void runItem(message);
    }
  });

  const routeObserver = new MutationObserver(() => {
    if (knownPath === location.pathname) return;
    knownPath = location.pathname;
    activeRunKey = null;
    void announceReady();
  });
  routeObserver.observe(document.documentElement, { childList: true, subtree: true });
  addEventListener("popstate", () => void announceReady());

  if ([ADD_PATH, LIST_PATH].includes(location.pathname)) {
    void announceReady();
  }
})();

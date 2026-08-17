(() => {
  "use strict";

  const CARD_SELECTOR = 'article[data-testid="tweet"]';
  const USER_SELECTOR = '[data-testid="User-Name"]';
  const HIDDEN_ATTRIBUTE = "data-x-mks-name-hidden";
  const STATUS_PATH_PATTERN = /\/status\/\d+(?:\/|$)/;
  const { compileRules, matchingRule } = globalThis.XMutedNameRules;
  let rules = [];
  let scanScheduled = false;

  function textWithEmoji(element) {
    return [...element.childNodes].map((node) => {
      if (node.nodeType === 3) return node.textContent || "";
      if (node.nodeName === "IMG") return node.alt || "";
      return node.childNodes ? textWithEmoji(node) : "";
    }).join("");
  }

  function shouldFilterPath(pathname) {
    return (
      pathname === "/notifications" ||
      pathname.startsWith("/notifications/") ||
      STATUS_PATH_PATTERN.test(pathname)
    );
  }

  function shouldFilterCard(pathname, hasStatusLink) {
    if (!shouldFilterPath(pathname)) return false;
    return !STATUS_PATH_PATTERN.test(pathname) || hasStatusLink;
  }

  globalThis.XMutedNameFilter = Object.freeze({
    shouldFilterCard,
    shouldFilterPath,
    textWithEmoji
  });

  if (typeof chrome === "undefined" || typeof document === "undefined") return;

  function identityFrom(card) {
    const user = card.querySelector(USER_SELECTOR);
    if (!user) return null;

    const links = [...user.querySelectorAll("a[href]")];
    const handle = links
      .map((link) => textWithEmoji(link).trim())
      .find((text) => text.startsWith("@")) || "";
    const displayNameLink = links.find((link) => {
      const text = textWithEmoji(link).trim();
      const href = link.getAttribute("href") || "";
      return text && !text.startsWith("@") && !href.includes("/status/");
    });
    const displayName = displayNameLink
      ? textWithEmoji(displayNameLink).trim()
      : "";

    return {
      displayName,
      handle,
      hasStatusLink: Boolean(user.querySelector('a[href*="/status/"]'))
    };
  }

  function show(card) {
    if (!card.hasAttribute(HIDDEN_ATTRIBUTE)) return;
    card.hidden = false;
    card.removeAttribute(HIDDEN_ATTRIBUTE);
  }

  function scan() {
    scanScheduled = false;
    const pathname = location.pathname;
    const enabled = rules.length > 0 && shouldFilterPath(pathname);

    if (!enabled) {
      for (const card of document.querySelectorAll(
        CARD_SELECTOR + "[" + HIDDEN_ATTRIBUTE + "]"
      )) {
        show(card);
      }
      return;
    }

    for (const card of document.querySelectorAll(CARD_SELECTOR)) {
      const identity = identityFrom(card);
      const matched = Boolean(
        identity &&
        shouldFilterCard(pathname, identity.hasStatusLink) &&
        matchingRule(identity.displayName, identity.handle, rules)
      );

      if (matched) {
        card.hidden = true;
        card.setAttribute(HIDDEN_ATTRIBUTE, "");
      } else {
        show(card);
      }
    }
  }

  function scheduleScan() {
    if (scanScheduled) return;
    scanScheduled = true;
    setTimeout(scan, 50);
  }

  function setRules(values) {
    rules = compileRules(values);
    scheduleScan();
  }

  chrome.storage.local.get("nameFilters", (stored) => {
    setRules(stored.nameFilters);
  });
  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName === "local" && changes.nameFilters) {
      setRules(changes.nameFilters.newValue);
    }
  });

  new MutationObserver(scheduleScan).observe(document.documentElement, {
    childList: true,
    subtree: true
  });
  addEventListener("popstate", scheduleScan);
})();

(() => {
  "use strict";

  const EMOJI_PRESENTATION_SELECTORS = /[\uFE0E\uFE0F]/g;
  const REGEX_FLAGS = /^[dgimsuy]*$/;

  function normalizeText(value) {
    return String(value || "")
      .normalize("NFC")
      .replace(EMOJI_PRESENTATION_SELECTORS, "");
  }

  function escapeRegex(value) {
    return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }

  function regexLiteral(value) {
    if (!value.startsWith("/")) return null;
    const closingSlash = value.lastIndexOf("/");
    if (closingSlash <= 0) return null;

    const source = value.slice(1, closingSlash);
    const flags = value.slice(closingSlash + 1);
    if (!source || !REGEX_FLAGS.test(flags)) return { error: true };

    try {
      const expression = new RegExp(normalizeText(source), flags);
      expression.lastIndex = 0;
      if (expression.test("")) return { error: true };
      expression.lastIndex = 0;
      return { expression };
    } catch {
      return { error: true };
    }
  }

  function compileRule(value) {
    const raw = String(value || "").trim();
    if (!raw) return null;

    const literal = regexLiteral(raw);
    if (literal?.error) return { raw, error: true };
    if (literal) {
      return {
        raw,
        kind: "regex",
        expression: literal.expression,
        key: "regex\0" + literal.expression.source + "\0" + literal.expression.flags
      };
    }

    const source = escapeRegex(normalizeText(raw).toLowerCase());
    if (!source) return null;
    return {
      raw,
      kind: "text",
      expression: new RegExp(source),
      key: "text\0" + source
    };
  }

  function compileRules(values) {
    const compiled = [];
    const seen = new Set();
    for (const value of Array.isArray(values) ? values : []) {
      const rule = compileRule(value);
      if (!rule || rule.error || seen.has(rule.key)) continue;
      seen.add(rule.key);
      compiled.push(rule);
    }
    return compiled;
  }

  function parseText(text, maxRules = 50) {
    const valid = [];
    const duplicates = [];
    const unsupported = [];
    const seen = new Map();

    for (const rawLine of String(text || "").split(/\r?\n/)) {
      const rule = compileRule(rawLine);
      if (!rule) continue;
      if (rule.error) {
        unsupported.push(rule.raw);
        continue;
      }
      if (seen.has(rule.key)) {
        duplicates.push({ keyword: rule.raw, duplicateOf: seen.get(rule.key) });
        continue;
      }
      seen.set(rule.key, rule.raw);
      valid.push(rule.raw);
    }

    return {
      valid,
      duplicates,
      unsupported,
      tooMany: valid.length > maxRules
    };
  }

  function matchingRule(displayName, handle, candidates) {
    const targets = [normalizeText(displayName), normalizeText(handle)]
      .filter(Boolean);

    for (const candidate of candidates) {
      const rule = typeof candidate === "string" ? compileRule(candidate) : candidate;
      if (!rule || rule.error) continue;
      for (const target of targets) {
        const value = rule.kind === "text" ? target.toLowerCase() : target;
        rule.expression.lastIndex = 0;
        if (rule.expression.test(value)) {
          rule.expression.lastIndex = 0;
          return rule.raw;
        }
      }
    }
    return null;
  }

  globalThis.XMutedNameRules = Object.freeze({
    compileRules,
    matchingRule,
    normalizeText,
    parseText
  });
})();

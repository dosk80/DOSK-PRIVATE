"use strict";
/**
 * crashFingerprinter - normalizes crash signatures and persists them.
 * Ported from Zao 2.5 (ZAO-ENGINE/crash_fingerprinter.js) with an injectable
 * store path so it can be tested without touching the bot's data directory.
 */

const fs = require("fs");
const path = require("path");

const DEFAULT_STORE_PATH = path.join(__dirname, "..", "..", "data", "crash-fingerprints.json");
const MAX_SIGNATURES = 60;
const SNIPPET_LINES = 20;

function normalizeFrame(frame) {
  return String(frame || "")
    .replace(/\(.*[/\\]([^/\\]+:\d+:\d+)\)/g, "($1)")
    .replace(/at\s+/, "")
    .trim()
    .slice(0, 160);
}

function extractSignature(err, meta = {}) {
  const e = err && typeof err === "object" ? err : { message: String(err || meta.reason || "Unknown crash") };
  const name = String(e.name || meta.name || (meta.reason ? "ProcessEvent" : "Error")).slice(0, 80);
  const message = String(e.message || meta.message || meta.reason || "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 200);
  const stack = String(e.stack || meta.stack || "")
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  let topFrame = "unknown";
  for (const line of stack) {
    if (/^\s*at\s+/.test(line) || /^at\s+/.test(line)) {
      topFrame = normalizeFrame(line);
      break;
    }
  }
  if (topFrame === "unknown" && meta.source) topFrame = String(meta.source).slice(0, 120);
  const key = `${name}::${topFrame}::${message.slice(0, 80)}`;
  return { key, errorType: name, errorMsg: message, topFrame, stack: stack.slice(0, SNIPPET_LINES) };
}

function createCrashFingerprinter(options = {}) {
  const storePath = options.storePath || DEFAULT_STORE_PATH;
  const now = typeof options.now === "function" ? options.now : Date.now;
  const notify = typeof options.notify === "function" ? options.notify : null;

  function load() {
    try {
      const data = JSON.parse(fs.readFileSync(storePath, "utf8"));
      if (data && Array.isArray(data.signatures)) return data;
    } catch (_) {
      /* no store yet */
    }
    return { version: 1, signatures: [] };
  }

  function save(store) {
    try {
      fs.mkdirSync(path.dirname(storePath), { recursive: true });
      const tmp = storePath + ".tmp";
      fs.writeFileSync(tmp, JSON.stringify(store, null, 2), "utf8");
      fs.renameSync(tmp, storePath);
    } catch (_) {
      try {
        fs.writeFileSync(storePath, JSON.stringify(store, null, 2), "utf8");
      } catch (_) {
        /* best effort */
      }
    }
  }

  let store = load();

  function recordCrash(err, meta = {}) {
    const timestamp = now();
    const sig = extractSignature(err, meta);
    const snippet =
      Array.isArray(meta.snippet) && meta.snippet.length
        ? meta.snippet.slice(-SNIPPET_LINES).map((x) => String(x).slice(0, 500))
        : (sig.stack.length ? sig.stack : [sig.errorMsg || sig.errorType]).slice(-SNIPPET_LINES);

    let entry = store.signatures.find((s) => s.key === sig.key);
    if (entry) {
      entry.count += 1;
      entry.lastSeen = timestamp;
      entry.exitCode = meta.exitCode ?? entry.exitCode ?? null;
      entry.source = meta.source || entry.source || "process";
      entry.errorMsg = sig.errorMsg || entry.errorMsg;
      entry.topFrame = sig.topFrame || entry.topFrame;
      entry.snippet = snippet;
    } else {
      if (store.signatures.length >= MAX_SIGNATURES) {
        store.signatures.sort((a, b) => a.count - b.count || a.lastSeen - b.lastSeen);
        store.signatures.shift();
      }
      entry = {
        key: sig.key,
        errorType: sig.errorType,
        errorMsg: sig.errorMsg,
        topFrame: sig.topFrame,
        count: 1,
        exitCode: meta.exitCode ?? null,
        source: meta.source || "process",
        firstSeen: timestamp,
        lastSeen: timestamp,
        snippet,
      };
      store.signatures.push(entry);
    }

    store.signatures.sort((a, b) => b.count - a.count || b.lastSeen - a.lastSeen);
    save(store);

    if (notify && entry.count >= 3 && entry.count % 3 === 0) {
      try {
        notify({ ...entry });
      } catch (_) {
        /* notifications never break the crash path */
      }
    }

    return { ...entry };
  }

  function getReport() {
    const sigs = Array.isArray(store.signatures) ? store.signatures : [];
    const total = sigs.reduce((sum, x) => sum + (Number(x.count) || 0), 0);
    return {
      summary: {
        uniqueSignatures: sigs.length,
        totalCrashes: total,
        repeatedPatterns: sigs.filter((x) => (Number(x.count) || 0) > 1).length,
        storePath,
      },
      signatures: sigs.map((s) => ({ ...s })),
    };
  }

  function clearAll() {
    store = { version: 1, signatures: [] };
    save(store);
    return getReport();
  }

  function getStatus() {
    return { active: true, ...getReport().summary };
  }

  return { recordCrash, getReport, clearAll, getStatus, storePath };
}

// Default instance wired to the bot globals.
const defaultFingerprinter = createCrashFingerprinter({
  notify(entry) {
    try {
      const api = global._botApi || global.bot?.api || global.api;
      const admins = Array.isArray(global.config?.superAdminBot)
        ? global.config.superAdminBot
        : Array.isArray(global.config?.adminBot)
          ? global.config.adminBot
          : [];
      if (!api || typeof api.sendMessage !== "function" || !admins.length) return;
      const msg =
        `🔴 Repeated bot crash!\n\n` +
        `Type: ${entry.errorType}\n` +
        `Message: ${String(entry.errorMsg || "").slice(0, 160)}\n` +
        `Place: ${entry.topFrame}\n` +
        `Count: ${entry.count}\n` +
        `Source: ${entry.source || "process"}`;
      for (const adminID of admins) {
        const id = String(adminID || "").trim();
        if (!id) continue;
        Promise.resolve(api.sendMessage(msg, id)).catch(() => {});
      }
    } catch (_) {
      /* best effort */
    }
  },
});

module.exports = {
  createCrashFingerprinter,
  recordCrash: (...args) => defaultFingerprinter.recordCrash(...args),
  getReport: () => defaultFingerprinter.getReport(),
  clearAll: () => defaultFingerprinter.clearAll(),
  getStatus: () => defaultFingerprinter.getStatus(),
  STORE_PATH: DEFAULT_STORE_PATH,
};

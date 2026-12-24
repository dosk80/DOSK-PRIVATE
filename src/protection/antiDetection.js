"use strict";
/**
 * antiDetection - user-agent rotation and quiet-hours helpers, extracted from
 * Zao 2.5's main.js protection systems.
 */

const { isSleepHour } = require("../utils/zaoUtils");

const DEFAULT_UAS = [
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
  "Mozilla/5.0 (Linux; Android 13; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/119.0.0.0 Mobile Safari/537.36",
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.1 Mobile/15E148 Safari/604.1",
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/119.0.0.0 Safari/537.36",
];

function rotateUserAgent(api, settings, uas = DEFAULT_UAS) {
  try {
    const cfg = settings?.protection?.userAgentRotation || {};
    if (cfg.enabled === false) return false;
    if (!api || typeof api.setOptions !== "function") return false;
    const ua = uas[Math.floor(Math.random() * uas.length)];
    api.setOptions({ userAgent: ua });
    return true;
  } catch (_) {
    // Non-fatal: never let UA rotation break protection traffic.
    return false;
  }
}

function startUARotation({ api, settings, uas, intervalMs = 45 * 60 * 1000, setTimer = setTimeout, clearTimer = clearTimeout }) {
  if (settings?.protection?.userAgentRotation?.enabled === false) return { stop() {} };
  const timer = setTimer(() => rotateUserAgent(api, settings, uas), intervalMs);
  timer?.unref?.();
  return {
    stop() {
      try {
        clearTimer(timer);
      } catch (_) {
        /* best effort */
      }
    },
  };
}

module.exports = { DEFAULT_UAS, rotateUserAgent, startUARotation, isSleepHour };

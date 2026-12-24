"use strict";
/**
 * humanTyping - human-like typing delays. Extracted from Zao 2.5's handler
 * typing logic so every caller shares one bounded implementation.
 */

function calcTypingDelay(text, opts = {}) {
  const wpm = Math.max(60, Math.min(400, Number(opts.wpm) || 180 + Math.random() * 120));
  const words = String(text || "")
    .trim()
    .split(/\s+/)
    .filter(Boolean).length;
  if (!words) return 600;
  const raw = (words / wpm) * 60000;
  const jittered = raw * (0.8 + Math.random() * 0.4);
  return Math.max(600, Math.min(9000, Math.round(jittered)));
}

async function simulateTyping(api, threadID, text, opts = {}) {
  const delay =
    typeof opts.delay === "function" ? opts.delay : (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  try {
    if (api && typeof api.sendTypingIndicator === "function") api.sendTypingIndicator(threadID, () => {});
  } catch (_) {
    /* typing indicator is cosmetic */
  }
  await delay(calcTypingDelay(text, opts));
}

module.exports = { calcTypingDelay, simulateTyping };

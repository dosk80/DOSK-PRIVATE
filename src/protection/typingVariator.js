"use strict";
const { calcTypingDelay } = require("./humanTyping");

/** typingVariator - per-call random WPM inside a configured range. */
function createTypingVariator(options = {}) {
  const wpmMin = Math.max(60, Number(options.wpmMin) || 180);
  const wpmMax = Math.max(wpmMin, Number(options.wpmMax) || 300);
  return {
    delay(text) {
      const wpm = wpmMin + Math.random() * (wpmMax - wpmMin);
      return calcTypingDelay(text, { wpm });
    },
  };
}

module.exports = { createTypingVariator };

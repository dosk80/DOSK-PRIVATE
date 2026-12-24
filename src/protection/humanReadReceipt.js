"use strict";
/** humanReadReceipt - delayed, best-effort read receipts. */
function markReadDelayed(api, messageID, delayMs = 1500, opts = {}) {
  const schedule = typeof opts.schedule === "function" ? opts.schedule : setTimeout;
  const timer = schedule(
    () => {
      try {
        if (api && typeof api.markAsRead === "function") api.markAsRead(messageID);
      } catch (_) {
        /* read receipt is best-effort */
      }
    },
    Math.max(0, Number(delayMs) || 0)
  );
  timer?.unref?.();
  return timer;
}

module.exports = { markReadDelayed };

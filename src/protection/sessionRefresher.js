"use strict";
/** sessionRefresher - thin wrapper that owns the session guard's renewal loop. */
function createSessionRefresher(guard) {
  return {
    start() {
      try {
        guard?.startRenewal?.();
      } catch (_) {
        /* best effort */
      }
    },
    stop() {
      try {
        guard?.stopRenewal?.();
      } catch (_) {
        /* best effort */
      }
    },
  };
}

module.exports = { createSessionRefresher };

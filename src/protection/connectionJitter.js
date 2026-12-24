"use strict";
const { nextBackoff } = require("./resilience");

/** connectionJitter - capped exponential backoff with jitter for reconnects. */
function jitteredDelay(attempt, options = {}) {
  return nextBackoff(attempt, { baseMs: 500, maxMs: 60000, factor: 2, jitter: 0.2, ...options });
}

module.exports = { jitteredDelay };

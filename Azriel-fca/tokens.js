"use strict";
/** tokens - shared fb_dtsg helpers used by the FCA shim and the E2EE adapter. */

function deriveJazoest(token) {
  let sum = 0;
  for (const ch of String(token || "")) sum += ch.charCodeAt(0);
  return `2${sum}`;
}

module.exports = { deriveJazoest };

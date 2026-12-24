"use strict";
/**
 * security - session-state validation and best-effort secret-file hardening.
 * Ported from Zao 2.5 (ZAO-ENGINE/security.js).
 *
 * validateAppState() is deliberately stricter than a plain Array.isArray:
 * a logged-out export still carries cookies, but has c_user=deleted /
 * xs=deleted. Logging in with that state is a suspicious-login signal.
 */

const fs = require("fs");

function cookieKey(cookie) {
  if (!cookie || typeof cookie !== "object") return "";
  const key = cookie.key || cookie.name;
  return typeof key === "string" ? key.toLowerCase() : "";
}

function validateAppState(list, options = {}) {
  const minCookies = Number.isFinite(options.minCookies) ? Math.max(1, options.minCookies) : 5;

  if (!Array.isArray(list)) {
    return { ok: false, reason: "appstate is not an array", cookies: [], count: 0 };
  }

  const cookies = list.filter(
    (cookie) =>
      cookie &&
      typeof cookie === "object" &&
      cookieKey(cookie) &&
      typeof cookie.value === "string" &&
      cookie.value.length > 0
  );

  if (cookies.length < minCookies) {
    return {
      ok: false,
      reason: `only ${cookies.length} usable cookies (minimum ${minCookies})`,
      cookies,
      count: cookies.length,
    };
  }

  const identity = cookies.find((cookie) => {
    const key = cookieKey(cookie);
    return key === "c_user" || key === "i_user";
  });
  const xs = cookies.find((cookie) => cookieKey(cookie) === "xs");

  if (!identity || !/^\d+$/.test(String(identity.value))) {
    return { ok: false, reason: "c_user/i_user is missing or not a numeric user id", cookies, count: cookies.length };
  }
  if (!xs || String(xs.value).toLowerCase() === "deleted") {
    return { ok: false, reason: "xs is missing or deleted (logged out session)", cookies, count: cookies.length };
  }

  return { ok: true, reason: null, cookies, count: cookies.length };
}

/**
 * Best-effort chmod 600. On Windows chmod only toggles the read-only bit, so
 * this is intentionally silent and non-fatal there; real protection on
 * Windows is keeping the repository private / using env vars.
 */
function hardenFile(filePath) {
  try {
    if (!filePath || !fs.existsSync(filePath)) return false;
    if (process.platform !== "win32") fs.chmodSync(filePath, 0o600);
    return true;
  } catch (_) {
    return false;
  }
}

function hardenSensitiveFiles(paths) {
  if (!Array.isArray(paths)) return 0;
  let hardened = 0;
  for (const filePath of paths) {
    if (hardenFile(filePath)) hardened += 1;
  }
  return hardened;
}

module.exports = {
  cookieKey,
  validateAppState,
  hardenFile,
  hardenSensitiveFiles,
};

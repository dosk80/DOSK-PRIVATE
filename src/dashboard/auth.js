"use strict";
/**
 * auth - dashboard authentication and path/secret hygiene helpers.
 */

const crypto = require("crypto");
const path = require("path");

const SAFE_ROOTS = ["src", "Azriel-fca", "docs"];
const SAFE_EXTS = new Set([".js", ".json", ".md"]);

function createLoginLimiter({ max = 5, windowMs = 15 * 60 * 1000, now = Date.now } = {}) {
  const attempts = new Map(); // ip -> { count, firstAt, blockedUntil }

  function entry(ip) {
    const key = String(ip || "unknown");
    let state = attempts.get(key);
    if (!state) {
      state = { count: 0, firstAt: now(), blockedUntil: 0 };
      attempts.set(key, state);
    }
    return state;
  }

  return {
    check(ip) {
      const state = entry(ip);
      const timestamp = now();
      if (state.blockedUntil && timestamp < state.blockedUntil) {
        return { allowed: false, retryAfterMs: state.blockedUntil - timestamp };
      }
      if (state.blockedUntil && timestamp >= state.blockedUntil) {
        state.count = 0;
        state.blockedUntil = 0;
        state.firstAt = timestamp;
      }
      if (state.count >= max) {
        state.blockedUntil = timestamp + windowMs;
        return { allowed: false, retryAfterMs: windowMs };
      }
      return { allowed: true };
    },
    fail(ip) {
      const state = entry(ip);
      const timestamp = now();
      if (timestamp - state.firstAt > windowMs) {
        state.count = 0;
        state.firstAt = timestamp;
      }
      state.count += 1;
      if (state.count >= max) state.blockedUntil = timestamp + windowMs;
    },
    success(ip) {
      attempts.delete(String(ip || "unknown"));
    },
  };
}

function safeEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || !a || !b) return false;
  const ha = crypto.createHash("sha256").update(a).digest();
  const hb = crypto.createHash("sha256").update(b).digest();
  return crypto.timingSafeEqual(ha, hb);
}

function redactConfig(cfg) {
  const out = JSON.parse(JSON.stringify(cfg || {}));
  if (out.dashboard && typeof out.dashboard === "object") out.dashboard.password = "";
  if (out.facebookAccount && typeof out.facebookAccount === "object") out.facebookAccount.password = "";
  return out;
}

/**
 * Only source-tree files with safe extensions may be read or written from the
 * dashboard: never account.txt, config.json, .env, session mirrors or E2EE keys.
 */
function isAllowedFilePath(rel) {
  if (!rel || typeof rel !== "string") return false;
  const normalized = rel.replace(/\\/g, "/");
  if (normalized.includes("..") || path.isAbsolute(normalized)) return false;
  const parts = normalized.split("/").filter(Boolean);
  if (parts.length < 2) return false;
  if (!SAFE_ROOTS.includes(parts[0])) return false;
  if (!SAFE_EXTS.has(path.extname(normalized).toLowerCase())) return false;
  return true;
}

/**
 * Socket.io handshake token: auth payload or header only - never the query
 * string, which leaks into proxy and browser logs.
 */
function extractSocketToken(handshake) {
  if (!handshake) return null;
  const auth = handshake.auth || {};
  if (auth.token) return String(auth.token);
  const headers = handshake.headers || {};
  const bearer = String(headers.authorization || "").replace(/^Bearer\s+/i, "");
  return headers["x-azriel-token"] || headers["x-token"] || bearer || null;
}

module.exports = { createLoginLimiter, safeEqual, redactConfig, isAllowedFilePath, extractSocketToken };

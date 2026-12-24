"use strict";

/**
 * Shared failure classification, backoff and log-safety helpers.
 * Ported from Zao 2.5 (ZAO-ENGINE/resilience.js).
 *
 * The goal is simple: never mistake a hard Facebook session block
 * (checkpoint / 2FA / logout) for a network hiccup. Reconnecting through a
 * checkpoint is exactly the traffic pattern that turns a verification prompt
 * into a suspension, so those failures must put the bot into a quiet hold
 * instead of an endless reconnect loop.
 */

const SESSION_PATTERNS = [
  /checkpoint(?!_scraping_warning)/i,
  /checkpoint_\d+/i,
  /consent_required/i,
  /login_blocked/i,
  /two[\s_-]?factor/i,
  /twofactor_required/i,
  /approvals_code/i,
  /user_logged_out/i,
  /logged[ _-]?out/i,
  /session[ _-]?expired/i,
  /not[ _-]?logged[ _-]?in/i,
  /log[ _-]?in[ _-]?to[ _-]?continue/i,
  /please[ _-]?log[ _-]?in/i,
  /\b1357001\b/,
  /invalid[ _-]?appstate/i,
  // Vanilla fca-unofficial throw shapes (fork threw structured codes):
  // dead session -> { error: 'Error retrieving userID...' }; locked /
  // suspended -> { locked: true, lockedReasons } / { suspended: true, ... }.
  /retrieving userid/i,
  /account[ _-]?locked/i,
  /account[ _-]?suspended/i,
  /suspended/i,
];

const TRANSIENT_PATTERNS = [
  /econnreset/i,
  /econnrefused/i,
  /etimedout/i,
  /enotfound/i,
  /eai_again/i,
  /epipe/i,
  /socket[ _-]?hang[ _-]?up/i,
  /socket[ _-]?closed/i,
  /network[ _-]?error/i,
  /timed?[ _-]?out/i,
  /timeout/i,
  /rate[ _-]?limit/i,
  /too[ _-]?many[ _-]?requests/i,
  /\b429\b/,
  /\b5\d\d\b/,
];

function errorCode(error) {
  if (!error) return "";
  if (typeof error === "string") return error;
  if (error.locked) return "account_locked";
  if (error.suspended) return "account_suspended";
  return String(error.error || error.code || error.name || "");
}

function errorMessage(error) {
  if (!error) return "";
  if (typeof error === "string") return error;
  // FCA's listener callback reports dead sessions as
  // `{ type: 'account_inactive', reason: 'checkpoint'|'login_blocked', error }`.
  const parts = [
    error.message,
    error.description,
    typeof error.error === "string" ? error.error : "",
    error.reason,
    error.type,
    error.locked ? "account locked" : "",
    error.suspended ? "account suspended" : "",
    error.lockedReasons?.reason,
    error.suspendReasons?.longReason,
    error.suspendReasons?.shortReason,
  ].filter((part) => part !== undefined && part !== null && String(part).trim() !== "");
  return parts.map(String).join(" | ");
}

/**
 * Classify a failure into one of:
 *   scraping_warning - soft, dismissible "automated behaviour" warning
 *   session          - checkpoint / 2FA / logout / dead appstate: hold
 *   transient        - network / rate limit / 5xx: safe to retry
 *   unknown          - retry with normal backoff, but never aggressively
 *
 * @returns {{kind:string, code:string, message:string, hold:boolean, retryable:boolean}}
 */
function classifyFailure(error) {
  const code = errorCode(error).toLowerCase();
  const message = errorMessage(error).toLowerCase();
  const haystack = `${code} ${message}`;

  // No session files/cookies at all is a configuration/startup state, not a
  // Facebook checkpoint.
  if (error?.error === "missing_appstate" || /missing[ _-]?appstate/i.test(haystack)) {
    return { kind: "missing_appstate", code: code || "missing_appstate", message, hold: false, retryable: false };
  }

  if (error && error.zaoKind === "session") {
    return { kind: "session", code, message, hold: true, retryable: false };
  }

  // Check the soft warning first: it contains the word "checkpoint" but is
  // explicitly dismissible and must not put the bot into a permanent hold.
  if (/checkpoint_scraping_warning/.test(haystack)) {
    return { kind: "scraping_warning", code, message, hold: false, retryable: true };
  }

  if (SESSION_PATTERNS.some((pattern) => pattern.test(haystack))) {
    return { kind: "session", code, message, hold: true, retryable: false };
  }

  if (TRANSIENT_PATTERNS.some((pattern) => pattern.test(haystack))) {
    return { kind: "transient", code, message, hold: false, retryable: true };
  }

  return { kind: "unknown", code, message, hold: false, retryable: true };
}

function shouldHoldSession(error) {
  return classifyFailure(error).hold;
}

/**
 * Exponential backoff with jitter.
 * @param {number} attempt 1-based attempt number
 */
function nextBackoff(attempt, options = {}) {
  const baseMs = Number.isFinite(options.baseMs) ? Math.max(1, options.baseMs) : 1000;
  const maxMs = Number.isFinite(options.maxMs) ? Math.max(baseMs, options.maxMs) : 15 * 60 * 1000;
  const factor = Number.isFinite(options.factor) ? Math.max(1, options.factor) : 2;
  const jitter = Number.isFinite(options.jitter) ? Math.max(0, Math.min(1, options.jitter)) : 0.2;
  const safeAttempt = Math.max(0, Number(attempt) || 0);
  const raw = Math.min(maxMs, baseMs * factor ** safeAttempt);
  const spread = raw * jitter;
  return Math.max(250, Math.round(raw - spread + Math.random() * spread * 2));
}

/**
 * Remove cookie values, tokens and credential fields from any text that may
 * end up in a log.
 */
function redact(value) {
  let text = String(value == null ? "" : value);
  text = text.replace(/((?:c_user|xs|datr|fr|sb|dbln|presence|wd|spin|locale)=)[^;\s"'&]+/gi, "$1[REDACTED]");
  text = text.replace(/("(?:password|twofactor|two_factor|appstate|cookies?|xs|c_user)"\s*:\s*")[^"]*(")/gi, "$1[REDACTED]$2");
  text = text.replace(/(EAAAA[A-Za-z0-9_-]{20,})/g, "[REDACTED_TOKEN]");
  text = text.replace(
    /(\b(?:password|passwd|secret|token|session|appstate|cookies?|twofactor|two_factor|access_token|refresh_token|clientsecret|client_secret)\s*[=:]\s*)[^;\s"'&]+/gi,
    "$1[REDACTED]"
  );
  return text;
}

/**
 * Convert an error into a small, log-safe object.
 */
function safeError(error) {
  if (error == null) return { message: String(error) };
  if (typeof error === "string") return { message: redact(error) };
  const safe = {
    name: error.name || "Error",
    message: redact(error.message || String(error)),
  };
  if (error.code !== undefined) safe.code = error.code;
  if (error.error !== undefined && typeof error.error !== "object") safe.error = redact(error.error);
  if (error.reason !== undefined) safe.reason = redact(error.reason);
  if (error.type !== undefined) safe.type = redact(error.type);
  if (error.statusCode !== undefined) safe.statusCode = error.statusCode;
  if (error.status !== undefined) safe.status = error.status;
  if (error.zaoKind) safe.zaoKind = error.zaoKind;
  if (error.stack && process.env.ZAO_DEBUG_STACKS === "1") safe.stack = redact(error.stack);
  return safe;
}

module.exports = {
  classifyFailure,
  shouldHoldSession,
  nextBackoff,
  redact,
  safeError,
  errorCode,
  errorMessage,
};

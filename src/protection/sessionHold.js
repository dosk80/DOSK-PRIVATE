'use strict';

const fs = require('fs');
const path = require('path');
const { atomicWriteJson } = require('../utils/zaoUtils');
const { classifyFailure, redact } = require('./resilience');

/**
 * Session hold controller.
 *
 * A checkpoint / login block / logout is not a network error. Reconnecting
 * through it (or re-logging-in with credentials) is exactly the traffic
 * pattern Facebook treats as evasion, and it is how a temporary verification
 * prompt becomes a suspension. This module turns those signals into a quiet,
 * persisted hold:
 *
 *   • every reconnect loop is stopped (the caller does that)
 *   • the hold survives process restarts (data/session-hold.json)
 *   • the wait escalates if the account is blocked again
 *   • the bot wakes itself up when the hold expires and tries once
 *
 * The hold file never contains cookies, tokens, request bodies or payloads.
 */

const DEFAULT_HOLD_PATH = path.join(__dirname, '..', '..', 'data', 'session-hold.json');

// 30 min -> 2 h -> 6 h -> 24 h -> 48 h -> 72 h. Repeating an offence does not
// get a shorter sentence.
const HOLD_LADDER_MS = [
  30 * 60 * 1000,
  2 * 60 * 60 * 1000,
  6 * 60 * 60 * 1000,
  24 * 60 * 60 * 1000,
  48 * 60 * 60 * 1000,
  72 * 60 * 60 * 1000
];

function holdDurationMs(attempts, options = {}) {
  const baseMs = Number.isFinite(options.baseMs) ? Math.max(60 * 1000, options.baseMs) : HOLD_LADDER_MS[0];
  const maxMs = Number.isFinite(options.maxMs) ? Math.max(baseMs, options.maxMs) : HOLD_LADDER_MS[HOLD_LADDER_MS.length - 1];
  const index = Math.max(0, Math.min(HOLD_LADDER_MS.length - 1, Number(attempts) - 1 || 0));
  const ladderValue = Math.max(baseMs, HOLD_LADDER_MS[index]);
  return Math.min(maxMs, ladderValue);
}

function readHold(holdPath = DEFAULT_HOLD_PATH) {
  try {
    if (!fs.existsSync(holdPath)) return { active: false, record: null };
    const record = JSON.parse(fs.readFileSync(holdPath, 'utf8'));
    if (!record || typeof record !== 'object') return { active: false, record: null };
    const until = Number(record.until) || 0;
    return {
      active: until > Date.now(),
      expired: until > 0 && until <= Date.now(),
      record
    };
  } catch (_) {
    return { active: false, record: null };
  }
}

function beginHold(options = {}) {
  const holdPath = options.holdPath || DEFAULT_HOLD_PATH;
  const previous = readHold(holdPath).record || {};
  // Only count a previous hold as an escalation if it was recent. A checkpoint
  // six months ago must not force a 72-hour hold today.
  const previousUntil = Number(previous.until) || 0;
  const previousIsRecent = previousUntil > 0 && Date.now() - previousUntil < 30 * 24 * 60 * 60 * 1000;
  const attempts = Math.max(0, Number(previous.attempts) || 0) * (previousIsRecent ? 1 : 0) + 1;
  const durationMs = holdDurationMs(attempts, options);
  const now = Date.now();
  const reason = redact(String(options.reason || 'session_invalid')).slice(0, 300);
  const detail = options.detail ? redact(String(options.detail)).slice(0, 500) : '';

  const record = {
    version: 1,
    reason,
    detail,
    attempts,
    since: now,
    until: now + durationMs
  };

  let saved = true;
  try {
    atomicWriteJson(holdPath, record);
  } catch (_) {
    saved = false;
  }
  if (!saved) {
    // The hold still applies in memory even if the disk is read-only; the
    // caller decides whether that is fatal. Never throw from this path.
    record.persisted = false;
  }
  return record;
}

function clearHold(holdPath = DEFAULT_HOLD_PATH) {
  try {
    if (fs.existsSync(holdPath)) fs.unlinkSync(holdPath);
    return true;
  } catch (_) {
    return false;
  }
}

function describeHold(record) {
  if (!record) return 'no hold';
  const remainingMs = Math.max(0, (Number(record.until) || 0) - Date.now());
  const minutes = Math.ceil(remainingMs / 60000);
  return `${record.reason || 'session_invalid'} (attempt ${record.attempts || 1}, ${minutes} min remaining)`;
}

function isSoftWarning(payload) {
  const type = String(payload?.type || payload?.reason || '').toLowerCase();
  return type === 'scraping_warning' || type === 'checkpoint_scraping_warning';
}

function payloadReason(payload, fallback = 'checkpoint') {
  if (!payload) return fallback;
  if (typeof payload === 'string') return payload;
  const type = payload.type || payload.reason;
  if (type && String(type).toLowerCase() !== 'scraping_warning') return String(type);
  const message = payload.error || payload.message;
  if (message && typeof message === 'string') return message;
  return fallback;
}

/**
 * Attach checkpoint/auth listeners to an FCA api instance.
 *
 * @param {object} options
 * @param {object} options.api FCA api (must expose on/off)
 * @param {(record:object, source:string)=>void} options.onHold
 * @param {(payload:object)=>void} [options.onSoftWarning]
 * @param {(payload:object)=>void} [options.onRateLimit]
 * @param {(payload:object)=>void} [options.onNetworkError]
 * @param {string} [options.holdPath]
 * @param {number} [options.debounceMs]
 * @returns {{uninstall:Function, handleAuthFailure:Function, active:boolean}}
 */
function install(options = {}) {
  const api = options.api;
  const holdPath = options.holdPath || DEFAULT_HOLD_PATH;
  const debounceMs = Number.isFinite(options.debounceMs) ? Math.max(0, options.debounceMs) : 30000;
  let lastSignalAt = 0;
  let lastReason = '';
  let installed = false;
  const bound = [];

  const safeCall = (fn, ...args) => {
    if (typeof fn !== 'function') return;
    try {
      const result = fn(...args);
      if (result && typeof result.catch === 'function') result.catch(() => {});
    } catch (_) { /* never let a notification failure crash the bot */ }
  };

  const triggerHold = (payload, source) => {
    const reason = payloadReason(payload, source || 'checkpoint');
    const now = Date.now();
    // FCA can emit checkpoint, checkpoint_282 and checkpoint_956 for the same
    // response. One hold is enough.
    if (now - lastSignalAt < debounceMs && reason === lastReason) return;
    lastSignalAt = now;
    lastReason = reason;
    const record = beginHold({ holdPath, reason, detail: source });
    safeCall(options.onHold, record, source);
  };

  const on = (event, handler) => {
    if (!api || typeof api.on !== 'function') return;
    api.on(event, handler);
    bound.push([event, handler]);
  };

  if (api && typeof api.on === 'function') {
    installed = true;

    on('checkpoint', (payload) => {
      if (isSoftWarning(payload)) {
        safeCall(options.onSoftWarning, payload);
        return;
      }
      triggerHold(payload, 'checkpoint');
    });
    on('checkpoint_282', (payload) => triggerHold(payload || { type: 'checkpoint_282' }, 'checkpoint_282'));
    on('checkpoint_956', (payload) => triggerHold(payload || { type: 'checkpoint_956' }, 'checkpoint_956'));
    on('loginBlocked', (payload) => triggerHold(payload || { type: 'login_blocked' }, 'loginBlocked'));
    on('sessionExpired', (payload) => triggerHold(payload || { type: 'session_expired' }, 'sessionExpired'));
    on('autoLoginFailed', (payload) => triggerHold(payload || { type: 'auto_login_failed' }, 'autoLoginFailed'));
    on('accountInactive', (payload) => triggerHold(payload || { type: 'account_inactive' }, 'accountInactive'));
    on('rateLimit', (payload) => safeCall(options.onRateLimit, payload));
    on('networkError', (payload) => safeCall(options.onNetworkError, payload));
  }

  /**
   * Used by the listener when FCA's callback reports `account_inactive`.
   * Returns the classification so the caller can decide whether to reconnect.
   */
  function handleAuthFailure(error, source = 'listener') {
    const failure = classifyFailure(error);
    if (failure.hold) {
      triggerHold({ type: failure.code || failure.message || 'session_invalid' }, source);
    }
    return failure;
  }

  return {
    get active() { return installed; },
    uninstall() {
      if (!installed || !api || typeof api.off !== 'function') {
        bound.length = 0;
        installed = false;
        return;
      }
      for (const [event, handler] of bound) {
        try { api.off(event, handler); } catch (_) { /* best-effort */ }
      }
      bound.length = 0;
      installed = false;
    },
    handleAuthFailure
  };
}

module.exports = {
  DEFAULT_HOLD_PATH,
  HOLD_LADDER_MS,
  holdDurationMs,
  readHold,
  beginHold,
  clearHold,
  describeHold,
  isSoftWarning,
  payloadReason,
  install
};

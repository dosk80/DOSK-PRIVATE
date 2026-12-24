'use strict';

const fs = require('fs');
const path = require('path');
const { envFingerprint } = require('../utils/zaoUtils');

const randomInt = (min, max) => Math.floor(Math.random() * (max - min + 1)) + min;
const cookieEnvFingerprint = () => envFingerprint(process.env.FB_APPSTATE, process.env.FB_ALT_STATE);

function defaultLog(level, message) {
  try {
    const logger = global.log;
    if (logger && typeof logger[level] === 'function') logger[level](message);
    else if (level === 'warn' || level === 'error') console[level](message);
  } catch (_) { /* logging must never throw */ }
}

/**
 * Combined SessionGuard â€” fca (Zed-Absolute-main) features + ZAO features.
 *
 * FCA PARTS TAKEN FROM THE LIBRARY (src/api/messaging/sessionGuard.js and
 * src/api/action/enableAutoSaveAppState.js of @yassinsan/fca):
 *   â€¢ Guarded periodic auto-save (default every 5 min, unref'd timer)
 *   â€¢ Debounced save on successful sendMessage (default 30s cooldown)
 *   â€¢ Save on login (delayed by a short timer, default on)
 *   â€¢ Corruption guard â€” refuses to save a state that drops an essential
 *     session cookie (c_user/i_user, xs) or less than half the comparable
 *     cookies already on disk
 *   â€¢ .bak backup of the previous valid state before overwriting
 *   â€¢ Minimum cookie count check before saving
 *   â€¢ Manual save / restore-from-backup / stop handle
 *
 * ZAO PARTS KEPT FROM THE BOT'S OWN SYSTEM (main.js startCookieRenewal /
 * renewCookies / shutdown final backup):
 *   â€¢ Random renewal interval (default 30-100 minutes), re-scheduled after
 *     every renewal so the interval stays random
 *   â€¢ Mirroring the saved state to the alt.json backup file
 *   â€¢ Final backup (used on shutdown / manual renew)
 *
 * Hardening added on top of both:
 *   â€¢ Every write is atomic (tmp file + rename) so a crash or kill can never
 *     leave a truncated/empty appstate.json behind
 *   â€¢ Write/read errors are caught and logged â€” a transient disk error can
 *     never crash the bot from a timer callback
 *   â€¢ restore() validates the .bak before overwriting a healthy primary file
 *   â€¢ backupPath is honoured for the primary state; custom save paths get
 *     their own <path>.bak
 *   â€¢ The corruption guard compares only comparable cookies, because
 *     getAppState() returns facebook.com cookies while an exported appstate
 *     may also contain mirrored messenger.com duplicates. It also requires
 *     essential session cookies (c_user/i_user, xs) present on disk to remain
 *     in the new state, so a legitimate cookie-count drop does not block
 *     auto-saving forever
 *   â€¢ restore() refuses backups without a usable login session
 *   â€¢ install() is idempotent per api object and stops a previous guard first
 *   â€¢ stop() only unwraps sendMessage when the guard is still the outermost
 *     wrapper, so later wrappers (handler message tracker) survive
 *   â€¢ suspend() stops every automatic write (including the shutdown final
 *     backup) after an admin cookie update, until the bot restarts
 *   â€¢ the durable cookie override (data/cookie-overrides.json) is rewritten on
 *     every successful save and on restore(), because loadCookies() prefers
 *     it over appstate.json â€” without this, a restart would silently load the
 *     session from the last admin update and discard every refreshed cookie
 *   â€¢ restore() is refused while suspended, so an old .bak can never roll
 *     back cookies that an admin just replaced
 *
 * The result is one guarded save path (corruption guard + .bak + min cookies)
 * behind both the library's low-frequency mechanisms and ZAO's random cookie
 * renewal â€” a combination of both for perfection.
 */

const SAVE_INTERVAL_MS = 5 * 60 * 1000; // fca sessionGuard default: periodic save every 5 min
const DEBOUNCE_MS = 30 * 1000;          // fca sessionGuard default: debounced save-on-send
const MIN_COOKIES = 5;                  // fca sessionGuard default: minimum valid cookies
const DEFAULT_COOKIE_PATH = path.join(process.cwd(), 'account.txt');
const DEFAULT_BACKUP_PATH = path.join(process.cwd(), 'account.txt.bak');
const DEFAULT_ALT_PATH = path.join(process.cwd(), 'alt.json');
const DEFAULT_OVERRIDE_PATH = path.join(process.cwd(), 'data', 'cookie-overrides.json');

const DEFAULT_RENEWAL_MIN_MINUTES = 30;
const DEFAULT_RENEWAL_MAX_MINUTES = 100;
const DEFAULT_SAVE_ON_LOGIN_DELAY_MS = 2000;

// Marker stored on the api object so install() can replace a previous guard
// instead of stacking sendMessage wrappers.
const API_GUARD_KEY = '__zaoSessionGuard';

function readAppState(api) {
  try {
    const state = api.getAppState();
    if (Array.isArray(state)) return state;
    if (state && Array.isArray(state.appState)) return state.appState;
    return null;
  } catch (_) {
    return null;
  }
}

/**
 * Cookie list used by the corruption guard.
 *
 * fca's getAppState() only returns facebook.com cookies, while an exported
 * appstate.json may also contain the mirrored messenger.com copies of the
 * same cookies. Counting those duplicates would make every save look
 * "truncated" and the guard would never write. Keep only comparable
 * (facebook.com / domain-less) entries, falling back to every object entry
 * when the export has no usable domain information.
 */
function comparableCookies(list) {
  if (!Array.isArray(list)) return [];
  const objects = list.filter(cookie => cookie && typeof cookie === 'object');
  const hasDomainInfo = objects.some(cookie =>
    typeof cookie.domain === 'string' && cookie.domain.trim().length > 0
  );
  const comparable = objects.filter(cookie => {
    const domain = typeof cookie.domain === 'string' ? cookie.domain.trim() : '';
    return !domain || /(^|\.)facebook\.com$/i.test(domain);
  });
  // Fall back only for legacy exports that contain no domain metadata.
  // If domains are present but none belong to Facebook, treat the state as
  // unrelated rather than trusting c_user/xs values from another site.
  return comparable.length > 0 ? comparable : (hasDomainInfo ? [] : objects);
}

function comparableCookieCount(list) {
  return comparableCookies(list).length;
}

/**
 * Remove exact-duplicate entries (same key+domain+value) from a list about
 * to be persisted. Vanilla getAppState() concatenates three domains, so
 * live saves otherwise store every cookie 2-3x; re-ingesting those files
 * sends duplicate Cookie headers. Distinct values (e.g. the messenger.com
 * fr variant) are kept.
 */
function dedupeCookies(list) {
  if (!Array.isArray(list)) return list;
  const seen = new Set();
  const out = [];
  for (const cookie of list) {
    if (!cookie || typeof cookie !== 'object') { out.push(cookie); continue; }
    const sig = [cookie.key || cookie.name || '', cookie.domain || '', cookie.value || ''].join('\x00');
    if (seen.has(sig)) continue;
    seen.add(sig);
    out.push(cookie);
  }
  return out;
}

/** Cookie key across fca (`key`) and Puppeteer-style (`name`) appstates. */
function cookieKey(cookie) {
  if (!cookie || typeof cookie !== 'object') return '';
  const key = cookie.key || cookie.name;
  return typeof key === 'string' ? key.toLowerCase() : '';
}

/**
 * Session groups that must survive an overwrite. A login session is only
 * usable with an identity cookie and an xs token; requiring each group only
 * when the saved state already had it avoids rejecting older/odd exports.
 */
const ESSENTIAL_COOKIE_GROUPS = [['c_user', 'i_user'], ['xs']];

function missingEssentialCookieGroups(existingList, liveList) {
  const baselineKeys = new Set(comparableCookies(existingList).map(cookieKey).filter(Boolean));
  const liveKeys = new Set(comparableCookies(liveList).map(cookieKey).filter(Boolean));
  return ESSENTIAL_COOKIE_GROUPS
    .filter(group => group.some(key => baselineKeys.has(key)))
    .filter(group => !group.some(key => liveKeys.has(key)));
}

function hasEssentialSessionCookies(list) {
  const validCookies = comparableCookies(list).filter(cookie =>
    cookie && typeof cookie === 'object' &&
    typeof cookie.value === 'string' && cookie.value.length > 0
  );
  const keys = new Set(validCookies.map(cookieKey).filter(Boolean));
  return (keys.has('c_user') || keys.has('i_user')) && keys.has('xs');
}

/**
 * A state is safe to persist or restore only when it contains enough
 * comparable Facebook cookies, non-empty cookie values, and a live login
 * session. Counting messenger.com mirrors must not satisfy the minimum.
 */
function hasUsableCookieState(list, minimum = MIN_COOKIES) {
  if (!Array.isArray(list)) return false;
  const comparable = comparableCookies(list);
  return comparable.length >= minimum &&
    comparable.every(cookie =>
      cookie && typeof cookie === 'object' &&
      !!cookieKey(cookie) &&
      typeof cookie.value === 'string' && cookie.value.length > 0
    ) &&
    hasEssentialSessionCookies(list);
}

/** Atomic synchronous write: crash-safe and never leaves a partial target. */
function atomicWriteFileSync(filePath, data, mode = 0o600) {
  // The override lives in data/, which may not exist on a fresh checkout.
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.tmp`;
  fs.writeFileSync(tmpPath, data, { encoding: 'utf8', mode });
  try {
    fs.renameSync(tmpPath, filePath);
  } catch (error) {
    try { fs.unlinkSync(tmpPath); } catch (_) { /* best-effort cleanup */ }
    throw error;
  }
  try { fs.chmodSync(filePath, mode); } catch (_) { /* best-effort on platforms that support it */ }
}

function createSessionGuard(options = {}) {
  const api = options.api;
  const log = typeof options.log === 'function' ? options.log : defaultLog;
  const onWriteStart = typeof options.onWriteStart === 'function' ? options.onWriteStart : null;
  const onWriteEnd = typeof options.onWriteEnd === 'function' ? options.onWriteEnd : null;
  const cookiePath = options.cookiePath || DEFAULT_COOKIE_PATH;
  const backupPath = options.backupPath || `${cookiePath}.bak`;
  const altPath = options.altPath || DEFAULT_ALT_PATH;
  const overridePath = options.overridePath || path.join(path.dirname(cookiePath), 'data', 'cookie-overrides.json');
  const intervalMs = options.intervalMs !== undefined ? options.intervalMs : SAVE_INTERVAL_MS;
  const debounceMs = options.debounceMs !== undefined ? options.debounceMs : DEBOUNCE_MS;
  const saveOnLogin = options.saveOnLogin !== false;
  const saveOnLoginDelayMs = options.saveOnLoginDelayMs !== undefined ? options.saveOnLoginDelayMs : DEFAULT_SAVE_ON_LOGIN_DELAY_MS;
  const minCookies = options.minCookies !== undefined ? options.minCookies : MIN_COOKIES;

  let periodicTimer = null;
  let renewalTimer = null;
  let renewalActive = false;
  let renewalGeneration = 0;
  let immediateSaveTimer = null;
  let sendPatch = null;
  let lastSaveAt = 0;
  // Recap telemetry (read by the !server command). Timestamps and counters
  // only â€” never cookie values.
  let lastSaveReason = '';
  let saveCount = 0;
  let skipCount = 0;
  let lastSkipReason = '';
  let renewalNextAt = 0;
  let renewalIntervalMinutes = 0;
  // Set by suspend(): the live api still holds the previous account cookies
  // (e.g. after an admin !cookie update), so automatic saves / the shutdown
  // final backup must not overwrite the new files until the bot restarts.
  let suspended = false;

  /** Backup file used for a given target (primary path uses backupPath). */
  function backupPathFor(target) {
    return target === cookiePath ? backupPath : `${target}.bak`;
  }

  /**
   * Guarded state write: min-cookie check + corruption guard (essential
   * session cookies must survive; a catastrophic >50% drop is rejected) +
   * .bak rotation + atomic write. Mirrors the fca sessionGuard saveToDisk
   * logic, hardened so a disk error is logged instead of thrown.
   */
  function writeGuardedState(state, filePath, reason = 'manual') {
    const target = filePath || cookiePath;
    if (!hasUsableCookieState(state, minCookies)) {
      skipCount += 1;
      lastSkipReason = `unusable session state (${comparableCookieCount(state)} comparable cookies; needs ${minCookies} + c_user/i_user + xs)`;
      log('warn', `SessionGuard: skipped save â€” ${lastSkipReason}.`);
      return null;
    }

    if (onWriteStart) { try { onWriteStart(); } catch (_) { /* hook best-effort */ } }
    try {
      // Corruption guard: never drop the live login session or write a
      // catastrophically truncated state over a healthy file.
      if (fs.existsSync(target)) {
        let existing = null;
        try {
          existing = JSON.parse(fs.readFileSync(target, 'utf8'));
        } catch (_) {
          existing = null; // unreadable/corrupt primary: overwrite with valid state
        }
        if (Array.isArray(existing) && hasUsableCookieState(existing, minCookies)) {
          const missingGroups = missingEssentialCookieGroups(existing, state);
          if (missingGroups.length > 0) {
            skipCount += 1;
            lastSkipReason = `missing essential session cookie(s): ${missingGroups.map(group => group.join('/')).join(', ')}`;
            log('warn', `SessionGuard: skipped save â€” state is ${lastSkipReason}.`);
            return null;
          }
          const baseline = comparableCookieCount(existing);
          const live = comparableCookieCount(state);
          if (baseline > 0 && live < baseline * 0.5) {
            skipCount += 1;
            lastSkipReason = `state looks truncated (${live} cookies vs ${baseline} on disk)`;
            log('warn', `SessionGuard: skipped save â€” ${lastSkipReason}.`);
            return null;
          }
          // Never rotate a known-good recovery backup with an invalid primary.
          try {
            atomicWriteFileSync(backupPathFor(target), JSON.stringify(existing, null, 2));
          } catch (backupError) {
            log('warn', `SessionGuard: backup write failed: ${backupError && backupError.message ? backupError.message : String(backupError)}`);
          }
        }
      }

      // Persist de-duplicated state (vanilla getAppState repeats entries
      // per domain); truncation guard above already ran on the raw list.
      state = dedupeCookies(state);

      // loadCookies() prefers the durable override over appstate.json. Write
      // it first so a crash between file replacements cannot make restart
      // select an older session than the one being persisted.
      if (target === cookiePath) {
        if (!writeOverride(state)) {
          log('error', 'SessionGuard: primary save skipped â€” restart override is stale or could not be made safe');
          return null;
        }
        // Keep the fallback mirror current before replacing the primary too.
        mirrorCompanions(state, target);
      }
      atomicWriteFileSync(target, JSON.stringify(state, null, 2));
      lastSaveAt = Date.now();
      lastSaveReason = reason;
      saveCount += 1;
      log('success', `SessionGuard: session saved â†’ ${target} (${state.length} cookies)`);
      return state;
    } catch (error) {
      log('error', `SessionGuard: save failed → ${target}: ${error && error.message ? error.message : String(error)}`);
      return null;
    } finally {
      if (onWriteEnd) { try { onWriteEnd(); } catch (_) { /* hook best-effort */ } }
    }
  }

  /**
   * Rewrite the durable cookie override. loadCookies() prefers this file over
   * appstate.json (it exists for env-var deployments, where the env value
   * would otherwise win forever), so it must be exactly as fresh as the
   * primary file. Without this, every restart would discard the cookies the
   * guard refreshed since the last admin update.
   */
  function writeOverride(state) {
    try {
      atomicWriteFileSync(overridePath, JSON.stringify({
        appstate: state,
        alt: state,
        envFingerprint: cookieEnvFingerprint(),
        updatedAt: Date.now()
      }, null, 2));
      return true;
    } catch (error) {
      log('warn', `SessionGuard: cookie override write failed: ${error && error.message ? error.message : String(error)}`);
      // A failed write must not leave an older override behind that would
      // mask the newer primary file on the next restart.
      let staleOverrideRemoved = false;
      try {
        if (fs.existsSync(overridePath)) fs.unlinkSync(overridePath);
        staleOverrideRemoved = !fs.existsSync(overridePath);
      } catch (_) {
        staleOverrideRemoved = false;
      }
      if (!staleOverrideRemoved) {
        log('error', 'SessionGuard: stale cookie override could not be removed; refusing to update primary state');
      }
      return staleOverrideRemoved;
    }
  }

  /** Keep the alt.json companion mirror in sync. The override is written before the primary. */
  function mirrorCompanions(state, target) {
    if (target !== cookiePath) return;
    // Mirror exactly what was written to the primary file. Atomic like the
    // primary write, and best-effort: a failed mirror must not fail a save.
    try {
      atomicWriteFileSync(altPath, JSON.stringify(state, null, 2));
    } catch (error) {
      log('warn', `SessionGuard: alt.json mirror write failed: ${error && error.message ? error.message : String(error)}`);
    }
  }

  /**
   * Persist a known-live state: guarded primary write + ZAO alt.json mirror +
   * durable restart override. Used by every save path (periodic, send, login,
   * renewal, shutdown) so all three files always agree.
   */
  function persistState(state, reason = 'periodic') {
    if (suspended) return null;
    return writeGuardedState(state, cookiePath, reason);
  }

  /** Guarded persist: read the live state, then save + mirror. */
  function persist(reason = 'periodic') {
    if (suspended) return null;
    return persistState(readAppState(api), reason);
  }

  /** Manual save (fca api.saveSession parity): no path mirrors the primary and companions. */
  function save(filePath) {
    if (!filePath) return persist('manual');
    return writeGuardedState(readAppState(api), filePath, 'manual');
  }

  /** Final backup (ZAO shutdown / manual renew): primary + alt mirror. */
  function finalBackup() {
    if (suspended) {
      log('warn', 'SessionGuard: final backup skipped â€” cookies were replaced and the new session has not been reloaded yet.');
      return null;
    }
    return persist('shutdown');
  }

  /** Renew now: guarded save + alt.json mirror. Returns saved cookies or null. */
  async function renew() {
    try {
      return persist('renewal');
    } catch (error) {
      log('error', `SessionGuard: cookie renewal save failed: ${error && error.message ? error.message : String(error)}`);
      return null;
    }
  }

  /**
   * Random-interval cookie renewal (ZAO timing kept): first save happens after
   * a random interval between minIntervalMinutes and maxIntervalMinutes, then
   * the next renewal is scheduled from scratch (fully random again).
   *
   * @param {Object}   [options]
   * @param {number}   [options.minIntervalMinutes]
   * @param {number}   [options.maxIntervalMinutes]
   * @param {Function} [options.onSaved] called with the saved cookies after a
   *   successful renewal (lets the bot keep its in-memory backup in sync).
   */
  function startRenewal({ minIntervalMinutes = DEFAULT_RENEWAL_MIN_MINUTES, maxIntervalMinutes = DEFAULT_RENEWAL_MAX_MINUTES, onSaved } = {}) {
    stopRenewal();
    const normalizeMinutes = (value, fallback) => {
      if (value === null || value === undefined ||
          (typeof value === 'string' && value.trim() === '') ||
          !['number', 'string'].includes(typeof value)) return fallback;
      const parsed = Number(value);
      return Number.isFinite(parsed) ? Math.max(1, Math.min(10080, Math.floor(parsed))) : fallback;
    };
    const safeMinMinutes = normalizeMinutes(minIntervalMinutes, DEFAULT_RENEWAL_MIN_MINUTES);
    const safeMaxMinutes = Math.max(
      safeMinMinutes,
      normalizeMinutes(maxIntervalMinutes, DEFAULT_RENEWAL_MAX_MINUTES)
    );
    renewalActive = true;
    const generation = ++renewalGeneration;
    const isCurrent = () => renewalActive && generation === renewalGeneration;

    const scheduleNext = () => {
      if (!isCurrent()) return;
      const intervalMinutes = randomInt(safeMinMinutes, safeMaxMinutes);
      const intervalMsRenewal = Math.max(60 * 1000, intervalMinutes * 60 * 1000);
      renewalIntervalMinutes = intervalMinutes;
      renewalNextAt = Date.now() + intervalMsRenewal;
      renewalTimer = setTimeout(async () => {
        let saved = null;
        if (isCurrent()) {
          try { saved = await renew(); } catch (_) { /* reschedule regardless */ }
        }
        // stop()/suspend() may have run while the renewal was in flight â€”
        // never resurrect the timer in that case.
        if (!isCurrent()) return;
        if (saved && typeof onSaved === 'function') {
          try { onSaved(saved); } catch (callbackError) {
            log('error', `SessionGuard: renewal callback failed: ${callbackError && callbackError.message ? callbackError.message : String(callbackError)}`);
          }
        }
        scheduleNext();
      }, intervalMsRenewal);
      if (renewalTimer && typeof renewalTimer.unref === 'function') renewalTimer.unref();
      log('info', `SessionGuard: cookie renewal scheduled in ${intervalMinutes} minutes`);
    };
    scheduleNext();
    return renewalTimer;
  }

  function stopRenewal() {
    renewalActive = false;
    renewalGeneration++;
    renewalNextAt = 0;
    if (renewalTimer) {
      clearTimeout(renewalTimer);
      renewalTimer = null;
    }
  }

  /** fca periodic auto-save. */
  function start(interval) {
    stopPeriodic();
    const saveInterval = interval !== undefined ? interval : intervalMs;
    if (saveInterval > 0) {
      periodicTimer = setInterval(() => {
        try {
          persist('periodic');
        } catch (error) {
          // persist() is internally guarded; this is the last-resort safety net
          log('error', `SessionGuard: periodic save failed: ${error && error.message ? error.message : String(error)}`);
        }
      }, saveInterval);
      if (periodicTimer && typeof periodicTimer.unref === 'function') periodicTimer.unref();
    }
    return periodicTimer;
  }

  function stopPeriodic() {
    if (periodicTimer) {
      clearInterval(periodicTimer);
      periodicTimer = null;
    }
  }

  /** fca debounced save-on-send. */
  function startAutoSaveOnSend(debounce) {
    const cooldown = debounce !== undefined ? debounce : debounceMs;
    if (typeof api.sendMessage !== 'function') return false;
    if (sendPatch) {
      sendPatch.cooldown = cooldown;
      sendPatch.state.active = true;
      return true;
    }
    const originalSendMessage = api.sendMessage;
    const patchState = { active: true };
    const patchedSendMessage = function () {
      const result = originalSendMessage.apply(this, arguments);
      if (!patchState.active) return result;
      Promise.resolve(result).then(() => {
        if (!patchState.active) return;
        if (Date.now() - lastSaveAt <= (sendPatch?.cooldown ?? cooldown)) return;
        const state = readAppState(api);
        if (state) persistState(state, 'send');
      }).catch(() => { /* debounced save is best-effort */ });
      return result;
    };
    api.sendMessage = patchedSendMessage;
    sendPatch = {
      original: originalSendMessage,
      patched: patchedSendMessage,
      state: patchState,
      cooldown
    };
    return true;
  }

  function stopAutoSaveOnSend() {
    if (!sendPatch) return;
    sendPatch.state.active = false;
    // The handler may have wrapped api.sendMessage after the guard was
    // installed (bot message tracker). Only unwrap when the guard is still
    // the outermost wrapper; otherwise keep the deactivated patch so
    // enable/start can reactivate it without stacking wrappers.
    if (api.sendMessage === sendPatch.patched) {
      api.sendMessage = sendPatch.original;
      sendPatch = null;
    }
  }

  /** fca save-on-login (delayed guarded save). */
  function startSaveOnLogin(delay) {
    const delayMs = delay !== undefined ? delay : saveOnLoginDelayMs;
    stopImmediateSave();
    immediateSaveTimer = setTimeout(() => {
      immediateSaveTimer = null;
      try {
        persist('login');
      } catch (error) {
        log('error', `SessionGuard: login save failed: ${error && error.message ? error.message : String(error)}`);
      }
    }, delayMs);
    if (immediateSaveTimer && typeof immediateSaveTimer.unref === 'function') immediateSaveTimer.unref();
    return immediateSaveTimer;
  }

  function stopImmediateSave() {
    if (immediateSaveTimer) {
      clearTimeout(immediateSaveTimer);
      immediateSaveTimer = null;
    }
  }

  /** Arm the combined session keeper: periodic save + debounced save-on-send + save-on-login. */
  function enable({ saveOnLogin: armSaveOnLogin = saveOnLogin } = {}) {
    start();
    startAutoSaveOnSend(debounceMs);
    if (armSaveOnLogin) startSaveOnLogin();
    return true;
  }

  /** Full teardown: periodic save, renewal, save-on-login, debounced save-on-send. */
  function stop() {
    stopPeriodic();
    stopRenewal();
    stopImmediateSave();
    stopAutoSaveOnSend();
  }

  /**
   * Suspend auto-saving after an admin replaced the cookie files. The live
   * api still holds the OLD session, so every automatic path (periodic,
   * debounced, renewal, shutdown final backup) must stay quiet until the bot
   * restarts and installs a guard around the freshly loaded cookies.
   */
  function suspend() {
    stop();
    suspended = true;
  }

  function isSuspended() {
    return suspended;
  }

  /** Restore from the .bak backup (fca api.restoreSessionBackup parity). */
  function restore(filePath) {
    // After an admin cookie replacement the .bak belongs to the OLD account;
    // restoring it would silently roll back the cookies that were just set.
    if (suspended) {
      log('warn', 'SessionGuard: restore skipped â€” cookies were replaced and the new session has not been reloaded yet.');
      return false;
    }

    const target = filePath || cookiePath;
    const bakPath = backupPathFor(target);
    if (!fs.existsSync(bakPath)) {
      log('warn', `SessionGuard: no backup file found at ${bakPath}`);
      return false;
    }

    let backup;
    try {
      backup = JSON.parse(fs.readFileSync(bakPath, 'utf8'));
    } catch (error) {
      log('error', `SessionGuard: restore aborted â€” backup is not valid JSON: ${error && error.message ? error.message : String(error)}`);
      return false;
    }

    if (!hasUsableCookieState(backup, minCookies)) {
      log('warn', `SessionGuard: restore aborted â€” backup is not a usable login session (${comparableCookieCount(backup)} comparable cookies; requires at least ${minCookies} and c_user/i_user + xs).`);
      return false;
    }

    try {
      // As with normal saves, establish the restart source before replacing
      // appstate.json; otherwise a crash could resurrect the old override.
      if (target === cookiePath) {
        if (!writeOverride(backup)) {
          log('error', 'SessionGuard: restore aborted â€” restart override could not be made safe');
          return false;
        }
        mirrorCompanions(backup, target);
      }
      atomicWriteFileSync(target, JSON.stringify(backup, null, 2));
      lastSaveAt = Date.now();
      log('success', `SessionGuard: backup restored from ${bakPath}`);
      return true;
    } catch (error) {
      log('error', `SessionGuard: restore failed: ${error && error.message ? error.message : String(error)}`);
      return false;
    }
  }

  /**
   * Read-only recap data for the !server command. Counts and timestamps only.
   */
  function status() {
    return {
      lastSaveAt: lastSaveAt || 0,
      lastSaveReason: lastSaveReason || 'none yet',
      saveCount,
      skipCount,
      lastSkipReason,
      suspended: Boolean(suspended),
      renewalActive: Boolean(renewalActive),
      renewalNextAt: renewalNextAt || 0,
      renewalIntervalMinutes: renewalIntervalMinutes || 0,
      minCookies,
      cookiePath
    };
  }

  const guard = {
    save,
    finalBackup,
    renew,
    status,
    startRenewal,
    stopRenewal,
    start,
    stopPeriodic,
    startAutoSaveOnSend,
    stopAutoSaveOnSend,
    startSaveOnLogin,
    stopSaveOnLogin: stopImmediateSave,
    enable,
    disable: stop,
    stop,
    suspend,
    isSuspended,
    restore
  };

  if (api && typeof api === 'object') {
    api[API_GUARD_KEY] = guard;
  }

  return guard;
}

function install(api, options = {}) {
  if (!api || typeof api.getAppState !== 'function') {
    throw new Error('SessionGuard: a valid api object with getAppState() is required');
  }

  // Replace a previous guard instead of stacking sendMessage wrappers.
  const previous = api[API_GUARD_KEY];
  if (previous && typeof previous.stop === 'function') {
    try { previous.stop(); } catch (_) { /* best-effort */ }
  }

  const guard = createSessionGuard({ api, ...options });
  guard.enable({ saveOnLogin: options.saveOnLogin !== false });
  return guard;
}

module.exports = {
  createSessionGuard,
  install,
  dedupeCookies,
  SAVE_INTERVAL_MS,
  DEBOUNCE_MS,
  MIN_COOKIES,
  DEFAULT_COOKIE_PATH,
  DEFAULT_BACKUP_PATH,
  DEFAULT_ALT_PATH,
  DEFAULT_OVERRIDE_PATH,
  API_GUARD_KEY
};


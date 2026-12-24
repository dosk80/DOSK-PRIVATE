'use strict';

const path = require('path');

function defaultLog(level, ...args) {
  try {
    const logger = global.log;
    if (logger && typeof logger[level] === 'function') logger[level](...args);
    else if (level === 'warn' || level === 'error') console[level](...args);
  } catch (_) { /* logging must never throw */ }
}

/**
 * Resolve the package entry first, then load the bundled model by absolute
 * path. A package's "exports" map may intentionally block the
 * <fca>/src/... subpath even though the model files ship in the tarball.
 * ZAO 2.5 note: vanilla fca-unofficial ships no Thread model, so this
 * resolves to null and cache invalidation stays disabled (guarded below).
 * Resolving from the entry point bypasses that subpath restriction while
 * still loading the exact installed FCA copy (and its shared require cache).
 */
let _loadThreadModelWarned = false;
function loadThreadModel() {
  try {
    const fcaEntry = require.resolve('@vangbanlanhat/fca-unofficial');
    const fcaRoot = path.dirname(fcaEntry);
    const modelsPath = path.join(fcaRoot, 'src', 'database', 'models');
    const models = require(modelsPath);
    const Thread = models && models.Thread ? models.Thread : null;
    if (!Thread && !_loadThreadModelWarned) {
      _loadThreadModelWarned = true;
      // Vanilla fca-unofficial has no Thread-model cache (that was an
      // EryXenX-fork Sequelize store), so there is no local cache to
      // invalidate; getThreadInfo always reads from Facebook. Expected
      // under ZAO 2.5 — debug level, once.
      try { defaultLog('debug', 'thread_info_sync: no FCA Thread cache under vanilla fca-unofficial; invalidation no-op'); } catch (_) {}
    }
    return Thread;
  } catch (e) {
    if (!_loadThreadModelWarned) {
      _loadThreadModelWarned = true;
      try { defaultLog('debug', `thread_info_sync: FCA Thread model unavailable (${e?.message || e}); invalidation no-op under vanilla FCA`); } catch (_) {}
    }
    return null;
  }
}

// Events after which the cached thread row is known to be stale.
const INVALIDATING_LOG_TYPES = new Set([
  'log:thread-name',
  'log:thread-image',
  'log:thread-icon',
  'log:thread-color',
  'log:thread-admins',
  'log:thread-approval-mode',
  'log:link-status',
  'log:approval-queue',
  'log:subscribe',
  'log:unsubscribe',
  'log:user-nickname'
]);

function shouldInvalidateThreadInfo(event) {
  if (!event || event.type !== 'event') return false;
  const threadID = event.threadID == null ? '' : String(event.threadID).trim();
  if (!threadID) return false;
  return INVALIDATING_LOG_TYPES.has(String(event.logMessageType || ''));
}

/**
 * @param {object} [options]
 * @param {object|null} [options.Thread] Model override. Omit for lazy FCA
 *   lookup; pass null to disable DB access (tests / DB-less deployments).
 * @param {(error: Error) => void} [options.onError]
 */
function createThreadInfoSync(options = {}) {
  const hasOverride = Object.prototype.hasOwnProperty.call(options, 'Thread');
  let Thread = hasOverride ? options.Thread : null;
  let resolved = hasOverride;
  const onError = typeof options.onError === 'function' ? options.onError : null;

  function getThreadModel() {
    if (!resolved) {
      Thread = loadThreadModel();
      resolved = true;
    }
    return Thread;
  }

  /**
   * Mark one thread's cached getThreadInfo row stale. Returns true when a row
   * was invalidated. Best-effort: never throws into the event pipeline.
   */
  async function invalidate(threadID) {
    const id = threadID == null ? '' : String(threadID).trim();
    if (!id) return false;
    const Model = getThreadModel();
    if (!Model || typeof Model.update !== 'function') return false;
    try {
      const result = await Model.update({ data: null }, { where: { threadID: id } });
      const affected = Array.isArray(result) ? result[0] : result;
      return typeof affected === 'number' ? affected > 0 : true;
    } catch (error) {
      if (onError) {
        try { onError(error); } catch { /* logging must not break events */ }
      }
      return false;
    }
  }

  async function handleEvent(event) {
    if (!shouldInvalidateThreadInfo(event)) return false;
    return invalidate(event.threadID);
  }

  return { invalidate, handleEvent, shouldInvalidate: shouldInvalidateThreadInfo };
}

const defaultThreadInfoSync = createThreadInfoSync();

module.exports = {
  INVALIDATING_LOG_TYPES,
  shouldInvalidateThreadInfo,
  createThreadInfoSync,
  defaultThreadInfoSync,
  loadThreadModel
};


'use strict';

const DEFAULT_TTL_MS = 2 * 60 * 1000;
const DEFAULT_MAX_ENTRIES = 20000;
const DEFAULT_CLEANUP_INTERVAL_MS = 30 * 1000;

function createDedupState(options = {}) {
  const ttlMs = Number.isFinite(options.ttlMs) && options.ttlMs > 0 ? options.ttlMs : DEFAULT_TTL_MS;
  const maxEntries = Number.isInteger(options.maxEntries) && options.maxEntries > 0 ? options.maxEntries : DEFAULT_MAX_ENTRIES;
  const cleanupIntervalMs = Number.isFinite(options.cleanupIntervalMs) && options.cleanupIntervalMs > 0
    ? options.cleanupIntervalMs : DEFAULT_CLEANUP_INTERVAL_MS;
  const now = typeof options.now === 'function' ? options.now : Date.now;
  const seen = new Map();
  let timer = null;

  function cleanup() {
    const timestamp = now();
    // LRU hits move entries without changing expiry, so expiry order is not guaranteed.
    for (const [key, expiresAt] of seen) {
      if (expiresAt <= timestamp) seen.delete(key);
    }
    while (seen.size > maxEntries) seen.delete(seen.keys().next().value);
  }

  if (cleanupIntervalMs > 0) {
    timer = setInterval(cleanup, cleanupIntervalMs);
    timer.unref?.();
  }

  return {
    isDuplicate(id, ttl = ttlMs, namespace = '') {
      if (id === undefined || id === null || id === '') return false;
      const key = namespace ? String(namespace) + ':' + String(id) : String(id);
      const timestamp = now();
      const expiresAt = seen.get(key);
      if (expiresAt !== undefined && expiresAt > timestamp) {
        seen.delete(key);
        seen.set(key, expiresAt);
        return true;
      }
      if (expiresAt !== undefined) seen.delete(key);
      seen.set(key, timestamp + ttl);
      while (seen.size > maxEntries) seen.delete(seen.keys().next().value);
      return false;
    },
    clear() { seen.clear(); },
    get size() { return seen.size; },
    stop() { if (timer) { clearInterval(timer); timer = null; } }
  };
}

module.exports = { DEFAULT_TTL_MS, DEFAULT_MAX_ENTRIES, createDedupState };

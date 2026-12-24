'use strict';

const DEFAULT_RETRIES = 2;
const MAX_DELAY_MS = 10000;

function isTransientReadError(error) {
  const status = Number(error?.response?.status ?? error?.statusCode ?? 0);
  if (status === 408 || status === 425 || status === 429 || status >= 500) return true;
  if (status >= 400 && status < 500) return false;
  return /^(ETIMEDOUT|ECONNRESET|ECONNREFUSED|EAI_AGAIN|ENOTFOUND|UND_ERR_CONNECT_TIMEOUT)$/i.test(String(error?.code || ''))
    || /timeout|network error|fetch failed|socket hang up/i.test(String(error?.message || error));
}

/** Retry only operations explicitly known to be read-only/idempotent. */
async function retryRead(operation, options = {}) {
  if (typeof operation !== 'function') throw new TypeError('retryRead requires an operation function.');
  const retries = Number.isInteger(options.retries) ? Math.max(0, Math.min(options.retries, 5)) : DEFAULT_RETRIES;
  const baseDelayMs = Number.isFinite(options.baseDelayMs) ? Math.max(0, options.baseDelayMs) : 300;
  const onRetry = typeof options.onRetry === 'function' ? options.onRetry : null;

  for (let attempt = 0; ; attempt += 1) {
    try {
      return await operation();
    } catch (error) {
      if (attempt >= retries || !isTransientReadError(error)) throw error;
      const retryAfter = Number(error?.response?.headers?.['retry-after']);
      const delay = Number.isFinite(retryAfter) && retryAfter > 0
        ? Math.min(retryAfter * 1000, MAX_DELAY_MS)
        : Math.min(baseDelayMs * (2 ** attempt), MAX_DELAY_MS) + Math.floor(Math.random() * Math.max(1, baseDelayMs));
      try { onRetry?.({ attempt: attempt + 1, delayMs: delay, error }); } catch (_) {}
      await new Promise(resolve => setTimeout(resolve, delay));
    }
  }
}

module.exports = { retryRead, isTransientReadError };

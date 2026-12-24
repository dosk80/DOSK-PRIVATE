function defaultLog(level, ...args) {
  try {
    const logger = global.log;
    if (logger && typeof logger[level] === 'function') logger[level](...args);
    else if (level === 'warn' || level === 'error') console[level](...args);
  } catch (_) { /* logging must never throw */ }
}

/**
 * Callback- and Promise-safe refreshFb_dtsg backoff.
 *
 * FCA invokes its callback even when the caller also receives a Promise.
 * When an explicit callback is supplied, FCA's returned Promise may remain
 * pending, so the wrapper must settle from the callback as well.
 */
const BACKOFF_MS = 10 * 60 * 1000;

function install(api, options = {}) {
  const log = typeof options.log === 'function' ? options.log : defaultLog;
  if (!api || typeof api.refreshFb_dtsg !== 'function') return false;
  if (api.__zaoDtsgBackoff) return false;
  api.__zaoDtsgBackoff = true;

  const rawRefresh = api.refreshFb_dtsg.bind(api);
  let failing = false;
  let lastFail = 0;

  api.refreshFb_dtsg = function (obj, callback) {
    if (typeof obj === 'function') { callback = obj; obj = undefined; }

    if (failing && Date.now() - lastFail < BACKOFF_MS) {
      const error = new Error('refreshFb_dtsg skipped - failure backoff active');
      if (typeof callback === 'function') {
        try { callback(error); } catch (callbackError) {
          log('error', 'refreshFb_dtsg callback failed:', callbackError);
        }
      }
      return Promise.resolve(null);
    }

    return new Promise(resolve => {
      let settled = false;
      const finish = (error, value) => {
        if (settled) return;
        settled = true;
        if (error) {
          if (!failing || Date.now() - lastFail >= BACKOFF_MS) {
            log('warn', 'fb_dtsg refresh failed - suppressing further refresh attempts for 10 min');
          }
          failing = true;
          lastFail = Date.now();
        } else {
          failing = false;
          lastFail = 0;
        }

        if (typeof callback === 'function') {
          try { callback(error || null, value); } catch (callbackError) {
            log('error', 'refreshFb_dtsg callback failed:', callbackError);
          }
        }
        resolve(error ? null : value);
      };

      try {
        const result = rawRefresh(obj, finish);
        if (result && typeof result.then === 'function') {
          result.then(value => finish(null, value), error => finish(error));
        } else if (result !== undefined) {
          finish(null, result);
        }
      } catch (error) {
        finish(error);
      }
    });
  };

  return true;
}

module.exports = { install, BACKOFF_MS };

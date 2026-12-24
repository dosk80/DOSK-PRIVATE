'use strict';

const { monitorEventLoopDelay } = require('perf_hooks');

function defaultLog(level, message) {
  try {
    const logger = global.log;
    if (logger && typeof logger[level] === 'function') logger[level](message);
    else if (level === 'warn' || level === 'error') console[level](message);
  } catch (_) { /* logging must never throw */ }
}

/**
 * Process watchdog.
 *
 * Long-running FCA bots fail in three predictable ways:
 *   1. memory creep from caches / native E2EE buffers
 *   2. a listener or E2EE socket that is "connected" but silently dead
 *   3. an event loop stalled by a synchronous database or crypto operation
 *
 * The watchdog observes all three and recovers in the least disruptive way:
 * GC first, then an in-process reconnect, then a clean process restart. Every
 * decision is rate-limited so a broken dependency cannot turn recovery into a
 * restart storm.
 */

const DEFAULT_CONFIG = Object.freeze({
  intervalMs: 60 * 1000,
  maxRssMb: 512,
  maxHeapMb: 384,
  memoryBreachLimit: 3,
  maxEventLoopDelayMs: 2000,
  eventLoopBreachLimit: 3,
  listenerDownRestartMs: 20 * 60 * 1000,
  e2eeReconnectAfterMs: 5 * 60 * 1000,
  e2eeRestartAfterMs: 30 * 60 * 1000,
  maxE2eeRecoveries: 2,
  maxRestartsPerHour: 4,
  unhandledRejectionLimit: 20,
  unhandledRejectionWindowMs: 5 * 60 * 1000
});

function envNumber(name, fallback) {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

function configFromSettings(settings = {}) {
  const watchdog = settings.protection?.watchdog || {};
  return {
    ...DEFAULT_CONFIG,
    intervalMs: Number.isFinite(watchdog.intervalSeconds) ? Math.max(10, watchdog.intervalSeconds) * 1000 : DEFAULT_CONFIG.intervalMs,
    maxRssMb: envNumber('ZAO_MAX_RSS_MB', Number.isFinite(watchdog.maxRssMb) ? watchdog.maxRssMb : DEFAULT_CONFIG.maxRssMb),
    maxHeapMb: envNumber('ZAO_MAX_HEAP_MB', Number.isFinite(watchdog.maxHeapMb) ? watchdog.maxHeapMb : DEFAULT_CONFIG.maxHeapMb),
    memoryBreachLimit: Number.isFinite(watchdog.memoryBreachLimit) ? Math.max(1, watchdog.memoryBreachLimit) : DEFAULT_CONFIG.memoryBreachLimit,
    maxEventLoopDelayMs: Number.isFinite(watchdog.maxEventLoopDelayMs) ? Math.max(100, watchdog.maxEventLoopDelayMs) : DEFAULT_CONFIG.maxEventLoopDelayMs,
    eventLoopBreachLimit: Number.isFinite(watchdog.eventLoopBreachLimit) ? Math.max(1, watchdog.eventLoopBreachLimit) : DEFAULT_CONFIG.eventLoopBreachLimit,
    listenerDownRestartMs: Number.isFinite(watchdog.listenerDownRestartMinutes) ? Math.max(1, watchdog.listenerDownRestartMinutes) * 60 * 1000 : DEFAULT_CONFIG.listenerDownRestartMs,
    e2eeReconnectAfterMs: Number.isFinite(watchdog.e2eeReconnectAfterMinutes)
      ? Math.max(1, watchdog.e2eeReconnectAfterMinutes) * 60 * 1000
      : (Number.isFinite(watchdog.e2eeReconnectMinutes) ? Math.max(1, watchdog.e2eeReconnectMinutes) * 60 * 1000 : DEFAULT_CONFIG.e2eeReconnectAfterMs),
    e2eeRestartAfterMs: Number.isFinite(watchdog.e2eeRestartAfterMinutes)
      ? Math.max(1, watchdog.e2eeRestartAfterMinutes) * 60 * 1000
      : (Number.isFinite(watchdog.e2eeRestartMinutes) ? Math.max(1, watchdog.e2eeRestartMinutes) * 60 * 1000 : DEFAULT_CONFIG.e2eeRestartAfterMs),
    maxE2eeRecoveries: Number.isFinite(watchdog.maxE2eeRecoveries) ? Math.max(1, watchdog.maxE2eeRecoveries) : DEFAULT_CONFIG.maxE2eeRecoveries,
    maxRestartsPerHour: Number.isFinite(watchdog.maxRestartsPerHour) ? Math.max(1, watchdog.maxRestartsPerHour) : DEFAULT_CONFIG.maxRestartsPerHour,
    unhandledRejectionLimit: Number.isFinite(watchdog.unhandledRejectionLimit) ? Math.max(1, watchdog.unhandledRejectionLimit) : DEFAULT_CONFIG.unhandledRejectionLimit,
    unhandledRejectionWindowMs: Number.isFinite(watchdog.unhandledRejectionWindowMinutes) ? Math.max(1, watchdog.unhandledRejectionWindowMinutes) * 60 * 1000 : DEFAULT_CONFIG.unhandledRejectionWindowMs
  };
}

function isListenerConnected(listener) {
  if (!listener) return false;
  try {
    if (typeof listener.isConnected === 'function') return Boolean(listener.isConnected());
    if (typeof listener.isConnected === 'boolean') return listener.isConnected;
    return Boolean(listener.connected);
  } catch (_) {
    return false;
  }
}

/**
 * Pure decision function (exported for tests).
 *
 * @param {object} state
 * @param {object} [config]
 * @returns {{action:string, reason?:string, detail?:string, hardRestart?:boolean}}
 */
function decide(state = {}, config = DEFAULT_CONFIG) {
  if (state.held || state.restarting) return { action: 'none', reason: 'busy' };

  const now = Number(state.now) || Date.now();
  const rejections = Array.isArray(state.unhandledRejections) ? state.unhandledRejections : [];
  const recentRejections = rejections.filter(at => now - Number(at) <= config.unhandledRejectionWindowMs);
  if (recentRejections.length >= config.unhandledRejectionLimit) {
    return {
      action: 'restart',
      reason: 'unhandled_rejections',
      detail: `${recentRejections.length} unhandled rejections in ${Math.round(config.unhandledRejectionWindowMs / 60000)} min`,
      hardRestart: false
    };
  }

  const rssMb = Number(state.rssMb) || 0;
  const heapUsedMb = Number(state.heapUsedMb) || 0;
  const memoryBreach = rssMb >= config.maxRssMb || heapUsedMb >= config.maxHeapMb;
  if (memoryBreach) {
    if ((Number(state.memoryBreaches) || 0) + 1 >= config.memoryBreachLimit) {
      return {
        action: 'restart',
        reason: 'memory',
        detail: `rss=${Math.round(rssMb)}MB heap=${Math.round(heapUsedMb)}MB`,
        // In-process restart cannot return native E2EE/database memory to the
        // OS. A clean process exit is the only reliable cure for RSS creep.
        hardRestart: true
      };
    }
    return {
      action: 'gc',
      reason: 'memory',
      detail: `rss=${Math.round(rssMb)}MB heap=${Math.round(heapUsedMb)}MB (breach ${(Number(state.memoryBreaches) || 0) + 1}/${config.memoryBreachLimit})`
    };
  }

  const eventLoopP99 = Number(state.eventLoopP99Ms) || 0;
  if (eventLoopP99 >= config.maxEventLoopDelayMs) {
    if ((Number(state.eventLoopBreaches) || 0) + 1 >= config.eventLoopBreachLimit) {
      return {
        action: 'restart',
        reason: 'event_loop_lag',
        detail: `p99=${Math.round(eventLoopP99)}ms`,
        hardRestart: true
      };
    }
    return {
      action: 'warn',
      reason: 'event_loop_lag',
      detail: `p99=${Math.round(eventLoopP99)}ms (breach ${(Number(state.eventLoopBreaches) || 0) + 1}/${config.eventLoopBreachLimit})`
    };
  }

  const restarts = (Array.isArray(state.restartTimestamps) ? state.restartTimestamps : [])
    .filter(at => now - Number(at) <= 60 * 60 * 1000);
  const restartBudgetExhausted = restarts.length >= config.maxRestartsPerHour;

  const listener = state.listener || {};
  if (listener.expected && !listener.connected) {
    const lastAlive = Number(listener.lastAliveAt) || Number(listener.startedAt) || now;
    const downFor = now - lastAlive;
    if (downFor >= config.listenerDownRestartMs) {
      if (restartBudgetExhausted) {
        return { action: 'warn', reason: 'listener_down_budget', detail: `${Math.round(downFor / 60000)} min down, restart budget exhausted` };
      }
      return {
        action: 'restart',
        reason: 'listener_down',
        detail: `${Math.round(downFor / 60000)} min without a usable listener`,
        hardRestart: false
      };
    }
  }

  const e2ee = state.e2ee || {};
  if (e2ee.expected && !e2ee.connected) {
    const downFor = now - (Number(e2ee.downSince) || now);
    if (downFor >= config.e2eeRestartAfterMs) {
      if (restartBudgetExhausted) {
        return { action: 'warn', reason: 'e2ee_down_budget', detail: `${Math.round(downFor / 60000)} min down, restart budget exhausted` };
      }
      return {
        action: 'restart',
        reason: 'e2ee_down',
        detail: `${Math.round(downFor / 60000)} min without an E2EE socket`,
        hardRestart: false
      };
    }
    if (downFor >= config.e2eeReconnectAfterMs && (Number(e2ee.recoveries) || 0) < config.maxE2eeRecoveries) {
      return {
        action: 'reconnect_e2ee',
        reason: 'e2ee_down',
        detail: `${Math.round(downFor / 60000)} min down, recovery ${(Number(e2ee.recoveries) || 0) + 1}/${config.maxE2eeRecoveries}`
      };
    }
  }

  return { action: 'none' };
}

function install(bot, options = {}) {
  const logger = typeof options.log === 'function' ? options.log : defaultLog;
  const config = { ...configFromSettings(bot?.settings), ...options };
  let stopped = false;
  let timer = null;
  let memoryBreaches = 0;
  let eventLoopBreaches = 0;
  let e2eeDownSince = 0;
  let e2eeRecoveries = 0;
  let tickInProgress = false;

  const histogram = monitorEventLoopDelay({ resolution: 20 });
  histogram.enable();

  function gatherState() {
    const memory = process.memoryUsage();
    const api = bot?.api;
    const listener = bot?.listener;
    const e2eeEnabled = bot?.settings?.e2ee?.enabled !== false;
    const e2eeAvailable = Boolean(api && api.e2ee && typeof api.e2ee.isConnected === 'function');
    const e2eeConnected = e2eeAvailable ? Boolean(api.e2ee.isConnected()) : false;
    const listenerExpected = Boolean(bot?.listenerExpected !== false && listener);
    const listenerConnected = isListenerConnected(listener);

    if (e2eeAvailable && e2eeEnabled && !e2eeConnected) {
      if (!e2eeDownSince) e2eeDownSince = Date.now();
    } else if (e2eeConnected) {
      e2eeDownSince = 0;
      e2eeRecoveries = 0;
    }

    return {
      now: Date.now(),
      held: Boolean(bot?.isHeld?.()),
      restarting: Boolean(bot?.isRestarting?.()),
      rssMb: memory.rss / (1024 * 1024),
      heapUsedMb: memory.heapUsed / (1024 * 1024),
      memoryBreaches,
      eventLoopP99Ms: histogram.percentile(99) / 1e6,
      eventLoopBreaches,
      restartTimestamps: Array.isArray(bot?.restartTimes) ? bot.restartTimes : [],
      unhandledRejections: Array.isArray(bot?.unhandledRejections) ? bot.unhandledRejections : [],
      listener: {
        expected: listenerExpected,
        connected: listenerConnected,
        startedAt: Number(listener?.startedAt) || Number(bot?.startedAt) || Date.now(),
        lastAliveAt: Number(listener?.lastEventAt) || Number(listener?.startedAt) || Number(bot?.startedAt) || Date.now()
      },
      e2ee: {
        expected: Boolean(e2eeEnabled && e2eeAvailable),
        connected: e2eeConnected,
        downSince: e2eeDownSince,
        recoveries: e2eeRecoveries
      }
    };
  }

  async function tick() {
    if (stopped || tickInProgress) return;
    tickInProgress = true;
    try {
      const state = gatherState();
      const decision = decide(state, config);

      if (decision.reason === 'memory' && (decision.action === 'gc' || decision.action === 'restart')) {
        memoryBreaches += 1;
      } else {
        memoryBreaches = 0;
      }

      if (decision.reason === 'event_loop_lag') eventLoopBreaches += 1;
      else eventLoopBreaches = 0;

      if (decision.action === 'gc') {
        logger('warn', `Watchdog: ${decision.detail} — forcing GC`);
        if (typeof global.gc === 'function') {
          try { global.gc(); } catch (_) { /* best-effort */ }
        } else {
          logger('warn', 'Watchdog: start Node with --expose-gc to enable forced GC');
        }
        return;
      }

      if (decision.action === 'warn') {
        logger('warn', `Watchdog: ${decision.reason}: ${decision.detail}`);
        return;
      }

      if (decision.action === 'reconnect_e2ee') {
        if (bot?.e2eeRecovering) {
          logger('debug', 'Watchdog: E2EE recovery already in progress; skipping duplicate recovery count');
          return;
        }
        e2eeRecoveries += 1;
        logger('warn', `Watchdog: E2EE down (${decision.detail}) — asking the bot to reconnect`);
        try {
          await bot.recoverE2EE?.('watchdog');
        } catch (error) {
          logger('error', 'Watchdog: E2EE recovery failed:', error?.message || error);
        }
        return;
      }

      if (decision.action === 'restart') {
        logger('error', `Watchdog: ${decision.reason}: ${decision.detail} — restarting`);
        try {
          await bot.softRestart?.(decision.reason, { hard: Boolean(decision.hardRestart), detail: decision.detail });
        } catch (error) {
          logger('error', 'Watchdog: restart failed:', error?.message || error);
        }
      }
    } finally {
      tickInProgress = false;
    }
  }

  timer = setInterval(() => { tick().catch(() => {}); }, config.intervalMs);
  timer.unref?.();
  logger('info', `Watchdog: active (interval ${Math.round(config.intervalMs / 1000)}s, rss limit ${config.maxRssMb}MB, heap limit ${config.maxHeapMb}MB)`);

  return {
    config,
    /** Live snapshot for the !server recap. Read-only, no side effects. */
    snapshot() {
      const state = gatherState();
      return { ...state, decision: decide(state, config), config };
    },
    stop() {
      stopped = true;
      if (timer) clearInterval(timer);
      timer = null;
      try { histogram.disable(); } catch (_) { /* best-effort */ }
    },
    reset() {
      memoryBreaches = 0;
      eventLoopBreaches = 0;
      e2eeDownSince = 0;
      e2eeRecoveries = 0;
      try { histogram.reset(); } catch (_) { /* best-effort */ }
    },
    tick
  };
}

module.exports = {
  DEFAULT_CONFIG,
  configFromSettings,
  decide,
  install,
  isListenerConnected
};

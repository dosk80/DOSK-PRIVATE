"use strict";
const test = require("node:test");
const assert = require("node:assert");

const { DEFAULT_CONFIG, configFromSettings, decide, isListenerConnected } = require("../src/protection/watchdog");

const now = 10_000_000;

test("busy states decide nothing", () => {
  assert.strictEqual(decide({ held: true }, DEFAULT_CONFIG).action, "none");
  assert.strictEqual(decide({ restarting: true }, DEFAULT_CONFIG).action, "none");
});

test("unhandled rejection storm forces a soft restart", () => {
  const rejections = Array.from({ length: 20 }, () => now - 1000);
  const decision = decide({ now, unhandledRejections: rejections }, DEFAULT_CONFIG);
  assert.strictEqual(decision.action, "restart");
  assert.strictEqual(decision.reason, "unhandled_rejections");
  assert.strictEqual(decision.hardRestart, false);
});

test("memory: first breaches force GC, the last one a hard restart", () => {
  const first = decide({ now, rssMb: 600, memoryBreaches: 0 }, DEFAULT_CONFIG);
  assert.strictEqual(first.action, "gc");
  const last = decide({ now, rssMb: 600, memoryBreaches: DEFAULT_CONFIG.memoryBreachLimit - 1 }, DEFAULT_CONFIG);
  assert.strictEqual(last.action, "restart");
  assert.strictEqual(last.reason, "memory");
  assert.strictEqual(last.hardRestart, true);

  const heap = decide({ now, rssMb: 10, heapUsedMb: 400 }, DEFAULT_CONFIG);
  assert.strictEqual(heap.action, "gc");
});

test("event loop lag warns first, then hard restarts", () => {
  const warn = decide({ now, eventLoopP99Ms: 3000 }, DEFAULT_CONFIG);
  assert.strictEqual(warn.action, "warn");
  const restart = decide(
    { now, eventLoopP99Ms: 3000, eventLoopBreaches: DEFAULT_CONFIG.eventLoopBreachLimit - 1 },
    DEFAULT_CONFIG
  );
  assert.strictEqual(restart.action, "restart");
  assert.strictEqual(restart.reason, "event_loop_lag");
  assert.strictEqual(restart.hardRestart, true);
});

test("listener down restarts unless the hourly budget is gone", () => {
  const base = {
    now,
    listener: { expected: true, connected: false, lastAliveAt: now - 21 * 60 * 1000 },
  };
  assert.strictEqual(decide(base, DEFAULT_CONFIG).reason, "listener_down");
  assert.strictEqual(decide(base, DEFAULT_CONFIG).action, "restart");

  const exhausted = {
    ...base,
    restartTimestamps: Array.from({ length: DEFAULT_CONFIG.maxRestartsPerHour }, () => now - 1000),
  };
  const decision = decide(exhausted, DEFAULT_CONFIG);
  assert.strictEqual(decision.action, "warn");
  assert.strictEqual(decision.reason, "listener_down_budget");
});

test("e2ee down reconnects, then restarts, then respects the budget", () => {
  const reconnect = decide(
    { now, e2ee: { expected: true, connected: false, downSince: now - 6 * 60 * 1000, recoveries: 0 } },
    DEFAULT_CONFIG
  );
  assert.strictEqual(reconnect.action, "reconnect_e2ee");

  const restart = decide(
    { now, e2ee: { expected: true, connected: false, downSince: now - 31 * 60 * 1000, recoveries: 2 } },
    DEFAULT_CONFIG
  );
  assert.strictEqual(restart.action, "restart");
  assert.strictEqual(restart.reason, "e2ee_down");

  const budget = decide(
    {
      now,
      restartTimestamps: Array.from({ length: DEFAULT_CONFIG.maxRestartsPerHour }, () => now - 1000),
      e2ee: { expected: true, connected: false, downSince: now - 31 * 60 * 1000, recoveries: 2 },
    },
    DEFAULT_CONFIG
  );
  assert.strictEqual(budget.action, "warn");
  assert.strictEqual(budget.reason, "e2ee_down_budget");
});

test("isListenerConnected understands both property styles", () => {
  assert.strictEqual(isListenerConnected(null), false);
  assert.strictEqual(isListenerConnected({ connected: true }), true);
  assert.strictEqual(isListenerConnected({ connected: false }), false);
  assert.strictEqual(isListenerConnected({ isConnected: true }), true);
  assert.strictEqual(isListenerConnected({ isConnected: () => true }), true);
  assert.strictEqual(isListenerConnected({}), false);
});

test("configFromSettings maps protection.watchdog keys", () => {  const config = configFromSettings({
    protection: {
      watchdog: {
        intervalSeconds: 30,
        maxRssMb: 256,
        memoryBreachLimit: 2,
        maxRestartsPerHour: 3,
        listenerDownRestartMinutes: 5,
      },
    },
  });
  assert.strictEqual(config.intervalMs, 30000);
  assert.strictEqual(config.maxRssMb, 256);
  assert.strictEqual(config.memoryBreachLimit, 2);
  assert.strictEqual(config.maxRestartsPerHour, 3);
  assert.strictEqual(config.listenerDownRestartMs, 5 * 60 * 1000);
});

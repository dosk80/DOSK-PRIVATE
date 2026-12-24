"use strict";
const test = require("node:test");
const assert = require("node:assert");

const { calcTypingDelay, simulateTyping } = require("../src/protection/humanTyping");
const { createTypingVariator } = require("../src/protection/typingVariator");
const { jitteredDelay } = require("../src/protection/connectionJitter");
const { rotateUserAgent, startUARotation } = require("../src/protection/antiDetection");
const { decidePresence, startPresencePulse } = require("../src/protection/naturalPresence");
const { markReadDelayed } = require("../src/protection/humanReadReceipt");
const { createSessionRefresher } = require("../src/protection/sessionRefresher");

test("calcTypingDelay is clamped and scales with text length", () => {
  for (let i = 0; i < 30; i++) {
    const delay = calcTypingDelay("hello there");
    assert.ok(delay >= 600 && delay <= 9000, `out of range: ${delay}`);
  }
  assert.strictEqual(calcTypingDelay(""), 600);
  assert.strictEqual(calcTypingDelay("word ".repeat(2000), { wpm: 180 }), 9000);
});

test("simulateTyping sends the indicator and waits an injected delay", async () => {
  const calls = [];
  let waited = 0;
  await simulateTyping(
    { sendTypingIndicator: (threadID, cb) => { calls.push(threadID); cb && cb(null); } },
    "T1",
    "hi",
    { delay: async (ms) => { waited = ms; }, wpm: 200 }
  );
  assert.deepStrictEqual(calls, ["T1"]);
  assert.ok(waited >= 600);
});

test("typing variator stays within bounds", () => {
  const variator = createTypingVariator();
  for (let i = 0; i < 20; i++) {
    const delay = variator.delay("some words here");
    assert.ok(delay >= 600 && delay <= 9000);
  }
});

test("jitteredDelay grows with attempts and caps", () => {
  assert.strictEqual(jitteredDelay(0, { jitter: 0 }), 500);
  assert.strictEqual(jitteredDelay(3, { jitter: 0 }), 4000);
  assert.strictEqual(jitteredDelay(99, { jitter: 0 }), 60000);
  for (let i = 0; i < 20; i++) {
    const value = jitteredDelay(2);
    assert.ok(value >= 250 && value <= 60000);
  }
});

test("rotateUserAgent calls setOptions unless disabled", () => {
  const seen = [];
  const api = { setOptions: (opts) => seen.push(opts.userAgent) };
  rotateUserAgent(api, { protection: { userAgentRotation: { enabled: true } } }, ["UA1", "UA2"]);
  assert.strictEqual(seen.length, 1);
  assert.ok(["UA1", "UA2"].includes(seen[0]));

  rotateUserAgent(api, { protection: { userAgentRotation: { enabled: false } } }, ["UA1"]);
  assert.strictEqual(seen.length, 1);
});

test("startUARotation schedules with an injected timer and stops cleanly", () => {
  const timers = [];
  const handle = startUARotation({
    api: { setOptions: () => {} },
    settings: {},
    intervalMs: 1000,
    setTimer: (fn, ms) => { timers.push({ fn, ms }); return timers.length; },
    clearTimer: () => {},
  });
  assert.strictEqual(timers.length, 1);
  assert.strictEqual(timers[0].ms, 1000);
  handle.stop();
});

test("presence decision respects hold, sleep and cooldown", () => {
  assert.strictEqual(decidePresence({ isHeld: true }), "none");
  assert.strictEqual(decidePresence({ shuttingDown: true }), "none");
  assert.strictEqual(decidePresence({ isSleepHour: true }), "off");
  assert.strictEqual(decidePresence({ inProtectionCooldown: true }), "off");
  assert.strictEqual(decidePresence({}), "on");
});

test("presence pulse does not touch the api while held", async () => {
  let called = 0;
  const handle = startPresencePulse({
    api: { setPresenceOnline: async () => { called += 1; } },
    settings: { protection: { presence: { enabled: true } } },
    isHeld: () => true,
  });
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.strictEqual(called, 0);
  handle.stop();
});

test("markReadDelayed calls markAsRead through the injected scheduler", () => {
  const read = [];
  const timer = markReadDelayed({ markAsRead: (id) => read.push(id) }, "MID", 500, {
    schedule: (fn, ms) => { assert.strictEqual(ms, 500); fn(); return 1; },
  });
  assert.deepStrictEqual(read, ["MID"]);
  assert.strictEqual(timer, 1);
});

test("session refresher delegates renewal to the guard", () => {
  const events = [];
  const refresher = createSessionRefresher({
    startRenewal: () => events.push("start"),
    stopRenewal: () => events.push("stop"),
  });
  refresher.start();
  refresher.stop();
  assert.deepStrictEqual(events, ["start", "stop"]);
});

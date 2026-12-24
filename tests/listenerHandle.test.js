"use strict";
const test = require("node:test");
const assert = require("node:assert");

const { toStopFn } = require("../src/utils/listenerHandle");

test("a stop function passes through unchanged", () => {
  const stop = () => {};
  assert.strictEqual(toStopFn(stop), stop);
});

test("an fca MessageEmitter is adapted to its stopListening method", () => {
  let called = 0;
  const emitter = { stopListening(cb) { called += 1; if (cb) cb(); } };
  const stop = toStopFn(emitter);
  assert.strictEqual(typeof stop, "function");
  stop();
  assert.strictEqual(called, 1);
});

test("an object with stop() is adapted, anything else is null", () => {
  let called = 0;
  const stop = toStopFn({ stop: () => { called += 1; } });
  stop();
  assert.strictEqual(called, 1);
  assert.strictEqual(toStopFn(null), null);
  assert.strictEqual(toStopFn({}), null);
});

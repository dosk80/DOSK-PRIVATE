"use strict";
const test = require("node:test");
const assert = require("node:assert");

const adapter = require("../Azriel-fca/e2ee");

test("adapter exposes its public surface", () => {
  assert.strictEqual(typeof adapter.createAdapter, "function");
  assert.strictEqual(typeof adapter.install, "function");
  assert.strictEqual(typeof adapter.normalizeE2EEEvent, "function");
});

test("deriveJazoest matches the shared helper", () => {
  assert.strictEqual(adapter.deriveJazoest("abc"), "2294");
  assert.strictEqual(adapter.deriveJazoest(""), "20");
});

test("isSessionDeadError separates dead sessions from transients", () => {
  assert.strictEqual(adapter.isSessionDeadError(null), false);
  assert.strictEqual(adapter.isSessionDeadError(new Error("checkpoint required")), true);
  assert.strictEqual(adapter.isSessionDeadError({ locked: true }), true);
  assert.strictEqual(adapter.isSessionDeadError({ error: "Not logged in" }), true);
  assert.strictEqual(adapter.isSessionDeadError(new Error("read ECONNRESET")), false);
});

test("extractFbDtsg reads token shapes out of HTML", () => {
  assert.strictEqual(adapter.extractFbDtsg('name="fb_dtsg" value="AQH123"'), "AQH123");
  assert.strictEqual(adapter.extractFbDtsg('"fb_dtsg":"AQH9"'), "AQH9");
  assert.strictEqual(adapter.extractFbDtsg("<html>nothing</html>"), "");
  assert.strictEqual(adapter.extractFbDtsg(null), "");
});

test("normalizeThreadId strips messenger suffixes", () => {
  assert.strictEqual(adapter._normalizeThreadId("123@msgr"), "123");
  assert.strictEqual(adapter._normalizeThreadId("123"), "123");
  assert.strictEqual(adapter._normalizeThreadId(123), 123);
});

"use strict";
const test = require("node:test");
const assert = require("node:assert");

const {
  classifyFailure,
  shouldHoldSession,
  nextBackoff,
  redact,
  safeError,
} = require("../src/protection/resilience");

test("checkpoints and logouts classify as session holds", () => {
  for (const input of [
    "checkpoint_1234",
    new Error("User logged out"),
    { type: "account_inactive", reason: "login_blocked" },
    { error: "Error retrieving userID" },
    { locked: true, lockedReasons: { reason: "account locked" } },
  ]) {
    const result = classifyFailure(input);
    assert.strictEqual(result.kind, "session", `got ${result.kind} for ${JSON.stringify(input)}`);
    assert.strictEqual(result.hold, true);
    assert.strictEqual(result.retryable, false);
  }
  assert.strictEqual(shouldHoldSession("session expired"), true);
});

test("network and rate-limit failures classify as transient", () => {
  for (const input of [
    new Error("read ECONNRESET"),
    new Error("connect ETIMEDOUT"),
    new Error("HTTP 429 Too Many Requests"),
    new Error("socket hang up"),
  ]) {
    assert.strictEqual(classifyFailure(input).kind, "transient", String(input.message));
  }
});

test("scraping warning is soft, missing appstate is not a hold", () => {
  assert.strictEqual(classifyFailure("checkpoint_scraping_warning").kind, "scraping_warning");
  assert.strictEqual(classifyFailure("checkpoint_scraping_warning").hold, false);

  const missing = classifyFailure({ error: "missing_appstate" });
  assert.strictEqual(missing.kind, "missing_appstate");
  assert.strictEqual(missing.hold, false);
});

test("unknown failures retry with normal backoff", () => {
  const result = classifyFailure(new Error("something odd happened"));
  assert.strictEqual(result.kind, "unknown");
  assert.strictEqual(result.retryable, true);
});

test("nextBackoff is monotonic and capped", () => {
  assert.strictEqual(nextBackoff(0, { baseMs: 1000, maxMs: 5000, jitter: 0 }), 1000);
  assert.strictEqual(nextBackoff(1, { baseMs: 1000, maxMs: 5000, jitter: 0 }), 2000);
  assert.strictEqual(nextBackoff(99, { baseMs: 1000, maxMs: 5000, jitter: 0 }), 5000);
  assert.strictEqual(nextBackoff(0, { baseMs: 100, maxMs: 5000, jitter: 0 }), 250); // 250ms floor
  for (let i = 0; i < 20; i++) {
    const value = nextBackoff(3, { baseMs: 1000, maxMs: 5000, jitter: 0.2 });
    // raw is capped at maxMs; jitter may spread it by ±20% around the cap.
    assert.ok(value >= 4000 && value <= 6000, `out of range: ${value}`);
  }
});

test("redact removes cookies, tokens and credential assignments", () => {
  const text = redact(
    "Cookie: c_user=61595927493694; xs=42%3Aabcd; datr=zzz; token=EAAAAAbcdefghijklmnopqrstuv wx password=hunter2"
  );
  assert.ok(!text.includes("61595927493694"), text);
  assert.ok(!text.includes("42%3Aabcd"), text);
  assert.ok(!text.includes("EAAAAAbcdefghijklmnopqrstuv"), text);
  assert.ok(!text.includes("hunter2"), text);
});

test("safeError never carries raw credentials", () => {
  const err = new Error("login failed for c_user=61595927493694; xs=secretvalue");
  err.code = "ELOGIN";
  const safe = safeError(err);
  assert.strictEqual(safe.code, "ELOGIN");
  assert.ok(!safe.message.includes("61595927493694"));
  assert.ok(!safe.message.includes("secretvalue"));
});

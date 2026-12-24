"use strict";
const test = require("node:test");
const assert = require("node:assert");

const { retryRead, isTransientReadError } = require("../src/protection/retryRead");

test("retryRead retries transient failures and returns the result", async () => {
  let attempts = 0;
  const result = await retryRead(
    async () => {
      attempts += 1;
      if (attempts < 3) throw new Error("socket hang up");
      return "ok";
    },
    { retries: 3, baseDelayMs: 1 }
  );
  assert.strictEqual(result, "ok");
  assert.strictEqual(attempts, 3);
});

test("retryRead does not retry non-transient errors", async () => {
  let attempts = 0;
  const error = new Error("bad request");
  error.response = { status: 400 };
  await assert.rejects(
    retryRead(async () => {
      attempts += 1;
      throw error;
    }, { retries: 5, baseDelayMs: 1 }),
    /bad request/
  );
  assert.strictEqual(attempts, 1);
});

test("isTransientReadError classifies status codes and codes", () => {
  assert.strictEqual(isTransientReadError({ response: { status: 429 } }), true);
  assert.strictEqual(isTransientReadError({ response: { status: 503 } }), true);
  assert.strictEqual(isTransientReadError({ response: { status: 404 } }), false);
  assert.strictEqual(isTransientReadError({ code: "ECONNRESET" }), true);
  assert.strictEqual(isTransientReadError({ code: "EPERM" }), false);
});

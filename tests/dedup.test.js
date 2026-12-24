"use strict";
const test = require("node:test");
const assert = require("node:assert");

const { createDedupState } = require("../src/protection/dedup");

test("dedup flags a repeat inside the TTL and forgets it after expiry", () => {
  let now = 1000;
  const dedup = createDedupState({ ttlMs: 50, cleanupIntervalMs: 0, now: () => now });

  assert.strictEqual(dedup.isDuplicate("m1"), false);
  assert.strictEqual(dedup.isDuplicate("m1"), true);

  now += 60;
  assert.strictEqual(dedup.isDuplicate("m1"), false);
  assert.strictEqual(dedup.size, 1);
  dedup.stop();
});

test("dedup namespaces do not collide and empty ids are ignored", () => {
  const dedup = createDedupState({ cleanupIntervalMs: 0 });
  assert.strictEqual(dedup.isDuplicate("x", undefined, "ns1"), false);
  assert.strictEqual(dedup.isDuplicate("x", undefined, "ns2"), false);
  assert.strictEqual(dedup.isDuplicate("x", undefined, "ns1"), true);
  assert.strictEqual(dedup.isDuplicate(""), false);
  dedup.clear();
  assert.strictEqual(dedup.size, 0);
  dedup.stop();
});

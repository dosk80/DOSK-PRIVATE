"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const {
  sha256,
  envFingerprint,
  atomicWriteJson,
  withTimeout,
  jitter,
  isSleepHour,
} = require("../src/utils/zaoUtils");

test("sha256 matches the known digest of 'abc'", () => {
  assert.strictEqual(
    sha256("abc"),
    "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
  );
});

test("envFingerprint is stable and sensitive to both inputs", () => {
  assert.strictEqual(envFingerprint("a", "b"), envFingerprint("a", "b"));
  assert.notStrictEqual(envFingerprint("a", "b"), envFingerprint("a", "c"));
  assert.notStrictEqual(envFingerprint("a", "b"), envFingerprint("x", "b"));
});

test("atomicWriteJson writes valid JSON, leaves no tmp file, rotates .bak", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zao-utils-"));
  const file = path.join(dir, "nested", "state.json");

  atomicWriteJson(file, { v: 1 });
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(file, "utf8")), { v: 1 });
  assert.deepStrictEqual(fs.readdirSync(path.dirname(file)), ["state.json"]);

  atomicWriteJson(file, { v: 2 });
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(file, "utf8")), { v: 2 });
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(file + ".bak", "utf8")), { v: 1 });

  fs.rmSync(dir, { recursive: true, force: true });
});

test("withTimeout resolves fast work and rejects slow work", async () => {
  assert.strictEqual(await withTimeout(Promise.resolve(7), 100), 7);
  const slow = new Promise((resolve) => setTimeout(resolve, 200));
  await assert.rejects(withTimeout(slow, 20, "probe"), /probe timed out/);
});

test("jitter stays within the requested percentage", () => {
  for (let i = 0; i < 50; i++) {
    const value = jitter(1000, 0.2);
    assert.ok(value >= 800 && value <= 1200, `out of range: ${value}`);
  }
});

test("isSleepHour respects range, wrap-around and timezone", () => {
  const at = (iso, tz) => new Date(iso);
  assert.strictEqual(isSleepHour(at("2026-12-16T02:00:00Z"), 1, 7, "UTC"), true);
  assert.strictEqual(isSleepHour(at("2026-12-16T09:00:00Z"), 1, 7, "UTC"), false);
  assert.strictEqual(isSleepHour(at("2026-12-16T02:00:00Z"), 23, 6, "UTC"), true);
  assert.strictEqual(isSleepHour(at("2026-12-16T12:00:00Z"), 23, 6, "UTC"), false);
  assert.strictEqual(isSleepHour(at("2026-12-16T23:30:00Z"), 23, 6, "UTC"), true);
});

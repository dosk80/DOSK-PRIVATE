"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const {
  cookieKey,
  validateAppState,
  hardenFile,
  hardenSensitiveFiles,
} = require("../src/protection/security");

const cookie = (key, value) => ({ key, value });
const validState = () => [
  cookie("c_user", "61595927493694"),
  cookie("xs", "42%3Aabcd1234"),
  cookie("datr", "x1"),
  cookie("sb", "x2"),
  cookie("fr", "x3"),
  cookie("presence", "x4"),
];

test("rejects a non-array appstate", () => {
  const result = validateAppState("nope");
  assert.strictEqual(result.ok, false);
  assert.match(result.reason, /not an array/);
});

test("rejects fewer than the minimum usable cookies", () => {
  const result = validateAppState([cookie("a", "1"), cookie("b", "2"), cookie("c", "3")]);
  assert.strictEqual(result.ok, false);
  assert.match(result.reason, /minimum 5/);
});

test("rejects a state without a numeric c_user", () => {
  const state = validState().filter((c) => c.key !== "c_user");
  assert.strictEqual(validateAppState(state).ok, false);
  const bad = validState().map((c) => (c.key === "c_user" ? cookie("c_user", "abc") : c));
  assert.strictEqual(validateAppState(bad).ok, false);
});

test("rejects a deleted xs (logged-out session)", () => {
  const state = validState().map((c) => (c.key === "xs" ? cookie("xs", "deleted") : c));
  const result = validateAppState(state);
  assert.strictEqual(result.ok, false);
  assert.match(result.reason, /deleted/);
});

test("accepts a full state and reports its count", () => {
  const result = validateAppState(validState());
  assert.strictEqual(result.ok, true);
  assert.strictEqual(result.count, 6);
});

test("cookieKey reads key or name, case-insensitively", () => {
  assert.strictEqual(cookieKey({ key: "XS" }), "xs");
  assert.strictEqual(cookieKey({ name: "c_user" }), "c_user");
  assert.strictEqual(cookieKey(null), "");
});

test("hardenFile is best-effort and never throws", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zao-sec-"));
  const file = path.join(dir, "secret.txt");
  fs.writeFileSync(file, "x");
  assert.strictEqual(hardenFile(file), true);
  assert.strictEqual(hardenFile(path.join(dir, "missing.txt")), false);
  assert.strictEqual(hardenSensitiveFiles([file, path.join(dir, "missing.txt")]), 1);
  fs.rmSync(dir, { recursive: true, force: true });
});

"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const { createSessionGuard } = require("../src/protection/sessionGuard");

const cookie = (key, value) => ({ key, value, domain: ".facebook.com" });
const fullState = (tag = "a") => [
  cookie("c_user", "61595927493694"),
  cookie("xs", `42%3A${tag}`),
  cookie("datr", "d1"),
  cookie("sb", "s1"),
  cookie("fr", "f1"),
  cookie("presence", "p1"),
];

function tempEnv() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zao-guard-"));
  const cookiePath = path.join(dir, "account.txt");
  return {
    dir,
    cookiePath,
    backupPath: cookiePath + ".bak",
    altPath: path.join(dir, "alt.json"),
    overridePath: path.join(dir, "data", "cookie-overrides.json"),
  };
}

function fakeApi(state) {
  return {
    getAppState: () => state,
    sendMessage: (msg, threadID, cb) => cb && cb(null, { messageID: "m1" }),
  };
}

function makeGuard(env, state, extra = {}) {
  return createSessionGuard({
    api: fakeApi(state),
    cookiePath: env.cookiePath,
    backupPath: env.backupPath,
    altPath: env.altPath,
    overridePath: env.overridePath,
    log: () => {},
    ...extra,
  });
}

test("save writes primary, alt mirror and durable override", () => {
  const env = tempEnv();
  const guard = makeGuard(env, fullState());
  assert.ok(guard.save());

  const primary = JSON.parse(fs.readFileSync(env.cookiePath, "utf8"));
  assert.strictEqual(primary.length, 6);
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(env.altPath, "utf8")), primary);
  const override = JSON.parse(fs.readFileSync(env.overridePath, "utf8"));
  assert.deepStrictEqual(override.appstate, primary);
  assert.ok(override.envFingerprint);
  assert.strictEqual(guard.status().saveCount, 1);

  guard.stop();
  fs.rmSync(env.dir, { recursive: true, force: true });
});

test("second save rotates the previous good state into .bak", () => {
  const env = tempEnv();
  makeGuard(env, fullState("first")).save();
  makeGuard(env, fullState("second")).save();

  const backup = JSON.parse(fs.readFileSync(env.backupPath, "utf8"));
  assert.strictEqual(backup.find((c) => c.key === "xs").value, "42%3Afirst");
  fs.rmSync(env.dir, { recursive: true, force: true });
});

test("refuses a truncated or logged-out state", () => {
  const env = tempEnv();
  makeGuard(env, fullState()).save();

  const truncated = [cookie("c_user", "61595927493694"), cookie("xs", "x")];
  const guard2 = makeGuard(env, truncated);
  assert.strictEqual(guard2.save(), null);
  assert.strictEqual(guard2.status().skipCount, 1);

  const loggedOut = fullState().filter((c) => c.key !== "xs");
  const guard3 = makeGuard(env, loggedOut);
  assert.strictEqual(guard3.save(), null);

  const onDisk = JSON.parse(fs.readFileSync(env.cookiePath, "utf8"));
  assert.strictEqual(onDisk.find((c) => c.key === "xs").value, "42%3Aa");

  guard2.stop();
  guard3.stop();
  fs.rmSync(env.dir, { recursive: true, force: true });
});

test("suspend stops every automatic write and restore", () => {
  const env = tempEnv();
  const guard = makeGuard(env, fullState());
  guard.save();
  guard.suspend();
  assert.strictEqual(guard.save(), null);
  assert.strictEqual(guard.finalBackup(), null);
  assert.strictEqual(guard.restore(), false);
  assert.strictEqual(guard.isSuspended(), true);
  guard.stop();
  fs.rmSync(env.dir, { recursive: true, force: true });
});

test("restore brings back a validated .bak", () => {
  const env = tempEnv();
  makeGuard(env, fullState("first")).save();
  makeGuard(env, fullState("second")).save();
  fs.writeFileSync(env.cookiePath, "not json at all");

  const guard = makeGuard(env, fullState("third"));
  assert.strictEqual(guard.restore(), true);
  const restored = JSON.parse(fs.readFileSync(env.cookiePath, "utf8"));
  assert.strictEqual(restored.find((c) => c.key === "xs").value, "42%3Afirst");
  guard.stop();
  fs.rmSync(env.dir, { recursive: true, force: true });
});

test("write hooks bracket every save", () => {
  const env = tempEnv();
  const events = [];
  const guard = makeGuard(env, fullState(), {
    onWriteStart: () => events.push("start"),
    onWriteEnd: () => events.push("end"),
  });
  guard.save();
  assert.deepStrictEqual(events, ["start", "end"]);
  guard.stop();
  fs.rmSync(env.dir, { recursive: true, force: true });
});

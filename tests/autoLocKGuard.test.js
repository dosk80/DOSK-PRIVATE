"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const { createAutoLockGuard } = require("../src/protection/autoLockGuard");

function harness(overrides = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zao-autolock-"));
  let locked = false;
  let now = 1000;
  const guard = createAutoLockGuard({
    stateFile: path.join(dir, "state.json"),
    log: () => {},
    now: () => now,
    getLocked: () => locked,
    setLocked: (value) => {
      locked = value;
    },
    getConfig: () => ({
      enable: true,
      maxCommands: 3,
      windowSeconds: 30,
      unlockAfterMinutes: 0,
      notifyAdmins: false,
      senderMaxCmds: 2,
      senderWindowSeconds: 20,
      ...overrides,
    }),
  });
  return {
    guard,
    dir,
    isLocked: () => locked,
    advance: (ms) => {
      now += ms;
    },
  };
}

test("locks after the command threshold inside the window", () => {
  const h = harness();
  h.guard.record("a");
  h.guard.record("b");
  assert.strictEqual(h.isLocked(), false);
  h.guard.record("c");
  assert.strictEqual(h.isLocked(), true);
  assert.strictEqual(h.guard.status().lockCount, 1);
  assert.strictEqual(h.guard.status().autoLocked, true);

  const saved = JSON.parse(fs.readFileSync(path.join(h.dir, "state.json"), "utf8"));
  assert.strictEqual(saved.lockCount, 1);

  h.guard.setLock(false, "test");
  assert.strictEqual(h.isLocked(), false);
  assert.strictEqual(h.guard.status().lockCount, 0);
  h.guard.stop();
  fs.rmSync(h.dir, { recursive: true, force: true });
});

test("old attempts fall out of the sliding window", () => {
  const h = harness();
  h.guard.record("a");
  h.guard.record("a");
  h.advance(31 * 1000);
  h.guard.record("a");
  assert.strictEqual(h.isLocked(), false);
  h.guard.stop();
  fs.rmSync(h.dir, { recursive: true, force: true });
});

test("disabled config ignores records", () => {
  const h = harness({ enable: false });
  h.guard.record("a");
  h.guard.record("b");
  h.guard.record("c");
  assert.strictEqual(h.isLocked(), false);
  h.guard.stop();
  fs.rmSync(h.dir, { recursive: true, force: true });
});

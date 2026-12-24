"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const {
  InstanceLockError,
  acquire,
  readLock,
  isProcessAlive,
} = require("../src/protection/instanceLock");

function tempLock() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zao-lock-"));
  return { dir, lockPath: path.join(dir, "bot.lock") };
}

test("acquires once, refuses the second, allows re-acquire after release", () => {
  const { dir, lockPath } = tempLock();
  const first = acquire(lockPath);
  assert.strictEqual(first.acquired, true);
  assert.strictEqual(readLock(lockPath).pid, process.pid);

  assert.throws(() => acquire(lockPath), InstanceLockError);

  first.release();
  assert.strictEqual(readLock(lockPath), null);

  const second = acquire(lockPath);
  assert.strictEqual(second.acquired, true);
  second.release();
  fs.rmSync(dir, { recursive: true, force: true });
});

test("reclaims a stale lock whose pid is dead on this host", () => {
  const { dir, lockPath } = tempLock();
  fs.writeFileSync(
    lockPath,
    JSON.stringify({ version: 1, pid: 999999, hostname: os.hostname(), startedAt: Date.now() - 1000 })
  );
  const lock = acquire(lockPath);
  assert.strictEqual(lock.acquired, true);
  lock.release();
  fs.rmSync(dir, { recursive: true, force: true });
});

test("ZAO_ALLOW_MULTI_INSTANCE disables the lock", () => {
  const { dir, lockPath } = tempLock();
  const previous = process.env.ZAO_ALLOW_MULTI_INSTANCE;
  process.env.ZAO_ALLOW_MULTI_INSTANCE = "1";
  try {
    const lock = acquire(lockPath);
    assert.strictEqual(lock.disabled, true);
    lock.release();
  } finally {
    if (previous === undefined) delete process.env.ZAO_ALLOW_MULTI_INSTANCE;
    else process.env.ZAO_ALLOW_MULTI_INSTANCE = previous;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("isProcessAlive is true for this process and false for a dead pid", () => {
  assert.strictEqual(isProcessAlive(process.pid), true);
  assert.strictEqual(isProcessAlive(999999), false);
  assert.strictEqual(isProcessAlive(0), false);
  assert.strictEqual(isProcessAlive(NaN), false);
});

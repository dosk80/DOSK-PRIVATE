"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const {
  HOLD_LADDER_MS,
  holdDurationMs,
  readHold,
  beginHold,
  clearHold,
  describeHold,
  install,
} = require("../src/protection/sessionHold");

function tempHold() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zao-hold-"));
  return { dir, holdPath: path.join(dir, "session-hold.json") };
}

function fakeApi() {
  const handlers = new Map();
  return {
    on(event, handler) {
      if (!handlers.has(event)) handlers.set(event, []);
      handlers.get(event).push(handler);
    },
    off(event, handler) {
      const list = handlers.get(event) || [];
      const index = list.indexOf(handler);
      if (index !== -1) list.splice(index, 1);
    },
    emit(event, payload) {
      for (const handler of [...(handlers.get(event) || [])]) handler(payload);
    },
    count(event) {
      return (handlers.get(event) || []).length;
    },
  };
}

test("hold ladder escalates and caps", () => {
  assert.strictEqual(holdDurationMs(1), HOLD_LADDER_MS[0]);
  assert.strictEqual(holdDurationMs(2), HOLD_LADDER_MS[1]);
  assert.strictEqual(holdDurationMs(6), HOLD_LADDER_MS[5]);
  assert.strictEqual(holdDurationMs(99), HOLD_LADDER_MS[5]);
  assert.strictEqual(holdDurationMs(0), HOLD_LADDER_MS[0]);
});

test("beginHold persists a secret-free record and escalates when recent", () => {
  const { dir, holdPath } = tempHold();
  const first = beginHold({ holdPath, reason: "checkpoint c_user=61595927493694; xs=SECRET" });
  assert.strictEqual(first.attempts, 1);
  assert.ok(first.until > Date.now());
  assert.ok(!JSON.stringify(first).includes("SECRET"));
  assert.ok(!JSON.stringify(first).includes("61595927493694"));

  const second = beginHold({ holdPath, reason: "checkpoint" });
  assert.strictEqual(second.attempts, 2);
  assert.ok(second.until - Date.now() > first.until - Date.now() - 1000);

  const read = readHold(holdPath);
  assert.strictEqual(read.active, true);
  assert.match(describeHold(read.record), /checkpoint/);

  assert.strictEqual(clearHold(holdPath), true);
  assert.strictEqual(readHold(holdPath).active, false);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("an old hold does not escalate a new one", () => {
  const { dir, holdPath } = tempHold();
  const old = Date.now() - 40 * 24 * 60 * 60 * 1000;
  fs.writeFileSync(holdPath, JSON.stringify({ version: 1, reason: "checkpoint", attempts: 6, since: old, until: old + 1000 }));
  const record = beginHold({ holdPath, reason: "checkpoint" });
  assert.strictEqual(record.attempts, 1);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("install wires checkpoint events and debounces duplicates", () => {
  const { dir, holdPath } = tempHold();
  const api = fakeApi();
  const holds = [];
  const controller = install({ api, holdPath, onHold: (record, source) => holds.push({ record, source }) });

  assert.strictEqual(controller.active, true);
  api.emit("checkpoint", { type: "checkpoint" });
  api.emit("checkpoint", { type: "checkpoint" });
  assert.strictEqual(holds.length, 1);

  api.emit("loginBlocked", {});
  assert.strictEqual(holds.length, 2);

  const failure = controller.handleAuthFailure("session expired");
  assert.strictEqual(failure.hold, true);
  assert.strictEqual(holds.length, 3);

  const soft = install({ api: fakeApi(), holdPath, onSoftWarning: () => holds.push({ soft: true }) });
  soft.uninstall();
  controller.uninstall();
  assert.strictEqual(api.count("checkpoint"), 0);
  fs.rmSync(dir, { recursive: true, force: true });
});

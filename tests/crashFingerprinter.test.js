"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const { createCrashFingerprinter } = require("../src/protection/crashFingerprinter");

function boom() {
  const error = new Error("boom in worker");
  error.stack = "Error: boom in worker\n    at run (C:\\app\\src\\worker.js:10:4)\n    at main (C:\\app\\index.js:1:2)";
  return error;
}

test("same crash normalizes to one signature with an incrementing count", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zao-crash-"));
  const fp = createCrashFingerprinter({ storePath: path.join(dir, "crashes.json"), now: () => 1000 });

  const first = fp.recordCrash(boom());
  const second = fp.recordCrash(boom());
  assert.strictEqual(first.count, 1);
  assert.strictEqual(second.count, 2);
  assert.match(second.topFrame, /worker\.js:10:4/);

  const report = fp.getReport();
  assert.strictEqual(report.summary.uniqueSignatures, 1);
  assert.strictEqual(report.summary.totalCrashes, 2);

  fp.clearAll();
  assert.strictEqual(fp.getReport().summary.totalCrashes, 0);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("notify fires on every third repeat", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zao-crash-"));
  const notified = [];
  const fp = createCrashFingerprinter({
    storePath: path.join(dir, "crashes.json"),
    notify: (entry) => notified.push(entry.count),
  });
  fp.recordCrash(boom());
  fp.recordCrash(boom());
  fp.recordCrash(boom());
  fp.recordCrash(boom());
  assert.deepStrictEqual(notified, [3]);
  fs.rmSync(dir, { recursive: true, force: true });
});

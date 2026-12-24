"use strict";
const test = require("node:test");
const assert = require("node:assert");

const { LogFilter, install, DEFAULT_PATTERNS } = require("../src/protection/logFilter");

test("LogFilter drops known spam and keeps real lines", () => {
  const filter = new LogFilter();
  assert.strictEqual(filter.keep("ERR! refreshFb_dtsg something failed"), false);
  assert.strictEqual(filter.keep("Could not find fb_dtsg in HTML"), false);
  assert.strictEqual(filter.keep("[2026-12-16 10:00:00] bot started"), true);
  assert.strictEqual(filter.dropped, 2);
  assert.strictEqual(filter.kept, 1);
});

test("stack frames after a spam header are suppressed until a real line", () => {
  const filter = new LogFilter();
  assert.strictEqual(filter.keep("ERR! refreshFb_dtsg boom"), false);
  assert.strictEqual(filter.keep("    at refresh (fca-unofficial\\src\\actions\\refreshFb_dtsg.js:1:2)"), false);
  assert.strictEqual(filter.keep("    at save (fca-unofficial\\src\\core\\save.js:3:4)"), false);
  assert.strictEqual(filter.keep("a normal message"), true);
  // window closed: a stack frame is now kept
  assert.strictEqual(filter.keep("    at save (fca-unofficial\\src\\core\\save.js:3:4)"), true);
});

test("filterText cleans a multi-line log", () => {
  const filter = new LogFilter();
  const input = "start\nERR! refreshFb_dtsg x\n    at bluebird\\js\\main\\async.js:1:2)\nend";
  const output = filter.filterText(input);
  assert.deepStrictEqual(output.split("\n"), ["start", "end"]);
});

test("install patches console and uninstall restores it", () => {
  const originalLog = console.log;
  const originalError = console.error;
  const handle = install({ logFilter: { enabled: true, patterns: DEFAULT_PATTERNS } });
  assert.ok(handle && typeof handle.uninstall === "function");
  assert.notStrictEqual(console.log, originalLog);
  assert.notStrictEqual(console.error, originalError);

  // idempotent while installed
  const again = install({ logFilter: { enabled: true } });
  assert.strictEqual(again, handle);

  handle.uninstall();
  assert.strictEqual(console.log, originalLog);
  assert.strictEqual(console.error, originalError);
});

test("install returns null when disabled", () => {
  assert.strictEqual(install({ logFilter: { enabled: false } }), null);
});

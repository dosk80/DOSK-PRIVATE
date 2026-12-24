"use strict";
const test = require("node:test");
const assert = require("node:assert");

const { normalizeProtectionConfig, PROTECTION_DEFAULTS } = require("../src/utils/configNormalize");

test("fills the protection defaults", () => {
  const out = normalizeProtectionConfig({});
  assert.deepStrictEqual(out.protection, PROTECTION_DEFAULTS);
});

test("maps legacy keys with new-key precedence", () => {
  const out = normalizeProtectionConfig({
    stealth: { enable: true, sleepHourStart: 2, sleepHourEnd: 6 },
    protection: { sleepHours: { start: 3 } },
  });
  assert.strictEqual(out.protection.sleepHours.enabled, true);
  assert.strictEqual(out.protection.sleepHours.start, 3); // new key wins
  assert.strictEqual(out.protection.sleepHours.end, 6);
  assert.strictEqual(out.protection.sleepHours.timezone, PROTECTION_DEFAULTS.sleepHours.timezone);
});

test("legacy stealth disabled maps to sleepHours disabled", () => {
  const out = normalizeProtectionConfig({ stealth: { enable: false, sleepHourStart: 2 } });
  assert.strictEqual(out.protection.sleepHours.enabled, false);
  assert.strictEqual(out.protection.sleepHours.start, 2);
});

test("does not mutate the input config", () => {
  const input = { stealth: { enable: true } };
  normalizeProtectionConfig(input);
  assert.strictEqual(input.protection, undefined);
});

test("keeps unrelated top-level keys", () => {
  const out = normalizeProtectionConfig({ prefix: "/", ownerID: "1" });
  assert.strictEqual(out.prefix, "/");
  assert.strictEqual(out.ownerID, "1");
});

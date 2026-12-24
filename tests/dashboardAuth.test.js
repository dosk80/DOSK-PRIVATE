"use strict";
const test = require("node:test");
const assert = require("node:assert");

const { createLoginLimiter, safeEqual, redactConfig, isAllowedFilePath, extractSocketToken } = require("../src/dashboard/auth");

test("login limiter blocks after max failures and resets on success", () => {
  let now = 0;
  const limiter = createLoginLimiter({ max: 5, windowMs: 1000, now: () => now });
  for (let i = 0; i < 5; i++) {
    assert.strictEqual(limiter.check("1.2.3.4").allowed, true);
    limiter.fail("1.2.3.4");
  }
  const blocked = limiter.check("1.2.3.4");
  assert.strictEqual(blocked.allowed, false);
  assert.ok(blocked.retryAfterMs > 0);
  assert.strictEqual(limiter.check("5.6.7.8").allowed, true);

  now += 1001;
  assert.strictEqual(limiter.check("1.2.3.4").allowed, true);

  limiter.fail("1.2.3.4");
  limiter.success("1.2.3.4");
  for (let i = 0; i < 4; i++) limiter.fail("1.2.3.4");
  assert.strictEqual(limiter.check("1.2.3.4").allowed, true); // 4 < 5 after reset
});

test("safeEqual is timing-safe and length-tolerant", () => {
  assert.strictEqual(safeEqual("secret", "secret"), true);
  assert.strictEqual(safeEqual("secret", "secreT"), false);
  assert.strictEqual(safeEqual("short", "a-much-longer-value"), false);
  assert.strictEqual(safeEqual("", ""), false);
  assert.strictEqual(safeEqual(null, "x"), false);
});

test("redactConfig removes both passwords and keeps the rest", () => {
  const cfg = {
    prefix: "/",
    dashboard: { port: 5000, password: "dash-secret" },
    facebookAccount: { email: "e", password: "fb-secret" },
    protection: { watchdog: { enabled: true } },
  };
  const out = redactConfig(cfg);
  assert.strictEqual(out.dashboard.password, "");
  assert.strictEqual(out.facebookAccount.password, "");
  assert.strictEqual(out.dashboard.port, 5000);
  assert.strictEqual(out.prefix, "/");
  assert.strictEqual(cfg.dashboard.password, "dash-secret"); // input untouched
});

test("extractSocketToken reads auth payload or headers, never the query string", () => {
  assert.strictEqual(extractSocketToken({ auth: { token: "abc" } }), "abc");
  assert.strictEqual(extractSocketToken({ headers: { authorization: "Bearer def" } }), "def");
  assert.strictEqual(extractSocketToken({ headers: { "x-azriel-token": "ghi" } }), "ghi");
  assert.strictEqual(extractSocketToken({ query: { token: "leak" }, headers: {} }), null);
  assert.strictEqual(extractSocketToken(null), null);
});

test("isAllowedFilePath only allows source trees and safe extensions", () => {  assert.strictEqual(isAllowedFilePath("src/engine/core.js"), true);
  assert.strictEqual(isAllowedFilePath("Azriel-fca/index.js"), true);
  assert.strictEqual(isAllowedFilePath("docs/notes.md"), true);
  assert.strictEqual(isAllowedFilePath("src/data/x.json"), true);

  assert.strictEqual(isAllowedFilePath("account.txt"), false);
  assert.strictEqual(isAllowedFilePath("config.json"), false);
  assert.strictEqual(isAllowedFilePath(".env"), false);
  assert.strictEqual(isAllowedFilePath(".nexca/devices/1.json"), false);
  assert.strictEqual(isAllowedFilePath("data/cookie-overrides.json"), false);
  assert.strictEqual(isAllowedFilePath("src/../account.txt"), false);
  assert.strictEqual(isAllowedFilePath("src/engine/core.exe"), false);
  assert.strictEqual(isAllowedFilePath(""), false);
});

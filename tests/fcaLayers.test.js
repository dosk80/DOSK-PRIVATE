"use strict";
const test = require("node:test");
const assert = require("node:assert");

const { deriveJazoest } = require("../Azriel-fca/tokens");
const { createDefaultFuncsShim, createCtxShim, parseBody } = require("../Azriel-fca/shim");
const { createFcaClient } = require("../Azriel-fca/client");
const { install: installRefreshBackoff, BACKOFF_MS } = require("../Azriel-fca/refreshBackoff");
const { shouldInvalidateThreadInfo, createThreadInfoSync } = require("../Azriel-fca/threadInfoSync");

test("deriveJazoest sums char codes behind a leading 2", () => {
  assert.strictEqual(deriveJazoest("abc"), "2294");
  assert.strictEqual(deriveJazoest(""), "20");
});

test("parseBody strips the for(;;) prefix", () => {
  assert.deepStrictEqual(parseBody('for (;;);{"a":1}'), { a: 1 });
  assert.deepStrictEqual(parseBody("not json"), { body: "not json" });
  assert.deepStrictEqual(parseBody({ a: 2 }), { a: 2 });
});

test("shim post injects fb_dtsg/jazoest and parses the response", async () => {
  const seen = [];
  const api = {
    fb_dtsg: "initial",
    refreshFb_dtsg: async () => ({ data: { fb_dtsg: "tok" } }),
    httpPost: async (url, form) => {
      seen.push({ url, form });
      return 'for (;;);{"ok":true}';
    },
    httpGet: async () => ({ body: "get-body" }),
  };
  const df = createDefaultFuncsShim(api);
  const result = await df.post("https://x/y", null, { a: 1, skip: undefined });
  assert.deepStrictEqual(result, { ok: true });
  assert.strictEqual(seen[0].form.fb_dtsg, "tok");
  assert.strictEqual(seen[0].form.jazoest, deriveJazoest("tok"));
  assert.ok(!("skip" in seen[0].form));

  assert.deepStrictEqual(await df.get("https://x/z", null, {}), { body: "get-body" });

  await assert.rejects(() => df.postFormData("https://x/y", null, {}, { file: Buffer.from("x") }), /not supported/);
});

test("ctx shim exposes the fca identity surface", () => {
  const api = { getCurrentUserID: () => "U1", fb_dtsg: "T", jazoest: "2J" };
  const ctx = createCtxShim(api);
  assert.strictEqual(ctx.userID, "U1");
  assert.strictEqual(ctx.i_userID, "U1");
  assert.strictEqual(ctx.fb_dtsg, "T");
  assert.strictEqual(ctx.jazoest, "2J");
});

test("client builds namespaces from the raw api", () => {
  const sent = [];
  const api = {
    sendMessage: (msg, tid, cb) => { sent.push({ msg, tid }); cb && cb(null, {}); },
    getThreadInfo: () => {},
  };
  const client = createFcaClient(api);
  assert.strictEqual(client.raw, api);
  client.messages.send("hi", "T1");
  assert.deepStrictEqual(sent, [{ msg: "hi", tid: "T1" }]);
  assert.strictEqual(typeof client.threads.getInfo, "function");
  assert.strictEqual(client.users.getID, undefined);
});

test("refresh backoff suppresses retries after a failure", async () => {
  let calls = 0;
  const api = {
    refreshFb_dtsg: (obj, cb) => {
      calls += 1;
      cb(new Error("boom"));
    },
  };
  assert.strictEqual(installRefreshBackoff(api, { log: () => {} }), true);
  await new Promise((resolve) => api.refreshFb_dtsg(resolve));
  const skipped = await api.refreshFb_dtsg();
  assert.strictEqual(skipped, null);
  assert.strictEqual(calls, 1);
  assert.ok(BACKOFF_MS >= 60 * 1000);
});

test("thread info sync recognizes metadata events", async () => {
  assert.strictEqual(
    shouldInvalidateThreadInfo({ type: "event", threadID: "1", logMessageType: "log:thread-name" }),
    true
  );
  assert.strictEqual(shouldInvalidateThreadInfo({ type: "message", threadID: "1" }), false);
  const sync = createThreadInfoSync({ Thread: null });
  assert.strictEqual(await sync.invalidate("1"), false);
  assert.strictEqual(await sync.handleEvent({ type: "event", threadID: "1", logMessageType: "log:subscribe" }), false);
});

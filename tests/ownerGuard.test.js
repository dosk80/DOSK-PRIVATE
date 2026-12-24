"use strict";
const test = require("node:test");
const assert = require("node:assert");

const { resolveOwnerID, ensureOwnerAdmin } = require("../src/protection/ownerGuard");

function fakeApi(overrides = {}) {
  const calls = [];
  const api = {
    getCurrentUserID: () => "BOT",
    getThreadInfo: (threadID, done) =>
      done(null, {
        adminIDs: [{ id: "BOT" }],
        participantIDs: ["OWNER", "BOT"],
        ...overrides.threadInfo,
      }),
    changeAdminStatus: (threadID, userID, admin, done) => {
      calls.push({ threadID, userID, admin });
      done(null, {});
    },
  };
  return { api, calls };
}

test("resolveOwnerID prefers settings then env", () => {
  assert.strictEqual(resolveOwnerID({ ownerID: "123" }), "123");
  assert.strictEqual(resolveOwnerID({ owner: "456" }), "456");
  const previous = process.env.OWNER_ID;
  process.env.OWNER_ID = "789";
  try {
    assert.strictEqual(resolveOwnerID({}), "789");
  } finally {
    if (previous === undefined) delete process.env.OWNER_ID;
    else process.env.OWNER_ID = previous;
  }
  assert.strictEqual(resolveOwnerID({}), null);
});

test("promotes the owner when the bot is admin and the owner is a member", async () => {
  const { api, calls } = fakeApi();
  const result = await ensureOwnerAdmin(api, "T1", "OWNER");
  assert.deepStrictEqual(result, { ok: true, changed: true });
  assert.deepStrictEqual(calls, [{ threadID: "T1", userID: "OWNER", admin: true }]);
});

test("does nothing when the owner is already admin", async () => {
  const { api, calls } = fakeApi({ threadInfo: { adminIDs: [{ id: "BOT" }, { id: "OWNER" }] } });
  assert.deepStrictEqual(await ensureOwnerAdmin(api, "T1", "OWNER"), { ok: true, already: true });
  assert.strictEqual(calls.length, 0);
});

test("refuses when the owner is not a member or the bot is not admin", async () => {
  const notMember = fakeApi({ threadInfo: { participantIDs: ["BOT"] } });
  assert.deepStrictEqual(await ensureOwnerAdmin(notMember.api, "T1", "OWNER"), {
    ok: false,
    reason: "owner-not-member",
  });

  const botNotAdmin = fakeApi({ threadInfo: { adminIDs: [] } });
  assert.deepStrictEqual(await ensureOwnerAdmin(botNotAdmin.api, "T1", "OWNER"), {
    ok: false,
    reason: "bot-not-admin",
  });
});

test("missing owner or api is reported, never thrown", async () => {
  assert.deepStrictEqual(await ensureOwnerAdmin(null, "T1", "OWNER"), {
    ok: false,
    reason: "owner-not-configured",
  });
  assert.deepStrictEqual(await ensureOwnerAdmin({}, "T1", ""), {
    ok: false,
    reason: "owner-not-configured",
  });
});

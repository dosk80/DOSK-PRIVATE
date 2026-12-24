/**
 * AZRIEL V1 - /addlock - member lock
 * Copyright (c) 2025 DOSK - v5.0
 *
 *
 * /addlock link link link
 *
 * /addlock UID UID UID
 *
 * /addlock https://www.facebook.com/profile.php?id=UID
 *
 * /addlock Group:GROUP_ID link link
 *
 * /addlock Group:GROUP_ID
 *
 * /addlock on
 * /addlock off
 * /addlock status
 * /addlock list
 * /addlock clear
 */

"use strict";

const fs = require("fs-extra");
const path = require("path");
const axios = require("axios");

/* ========================================================================= */
/* SETTINGS                                                                  */
/* ========================================================================= */

const DATA_FILE = path.join(
  process.cwd(),
  "database",
  "data",
  "addLockConfig.json"
);

const MAX_GROUP_MEMBERS = 250;

const MAX_ACCOUNTS = 15;
const ADD_DELAY    = 500;
const DELETE_AFTER = 2000;

const sleep = ms => new Promise(r => setTimeout(r, ms));

function autoDelete(api, message) {
  const unsendLater = (mid, ms) => {
    if (!mid) return;
    const t = setTimeout(() => {
      try { api.unsendMessage(String(mid), () => {}); } catch (_) {}
    }, ms || DELETE_AFTER);
    t.unref?.();
  };
  return {
    ...message,
    reply: (msg, keepMs) => new Promise(resolve => {
      let settled = false;
      const cb = (err, info) => {
        if (!settled) { settled = true; if (!err) unsendLater(info?.messageID, keepMs); resolve(info); }
      };
      try {
        const r = message.reply(msg, cb);
        if (r && typeof r.then === "function")
          r.then(info => cb(null, info), err => cb(err));
      } catch (e) { cb(e); }
    })
  };
}

const ADD_TIMEOUT = 12000;
const INFO_TIMEOUT = 10000;

const RETRY_MIN = 500;
const RETRY_MAX = 30000;

fs.ensureDirSync(
  path.dirname(DATA_FILE)
);

/* ========================================================================= */
/* GLOBAL MEMORY                                                             */
/* ========================================================================= */

function readConfigFile() {
  try {
    if (!fs.existsSync(DATA_FILE)) {
      return {};
    }

    const raw = fs.readFileSync(
      DATA_FILE,
      "utf8"
    );

    if (!raw.trim()) {
      return {};
    }

    const parsed = JSON.parse(raw);

    if (
      !parsed ||
      typeof parsed !== "object" ||
      Array.isArray(parsed)
    ) {
      return {};
    }

    return parsed;
  } catch (error) {
    global.log?.warn?.(
      "ADDLOCK",
      `Could not read AddLock file: ${error.message}`
    );

    return {};
  }
}

/*
 */
if (
  !global._addLockConfigV3 ||
  typeof global._addLockConfigV3 !== "object"
) {
  global._addLockConfigV3 =
    global._addLockConfig &&
    typeof global._addLockConfig === "object"
      ? global._addLockConfig
      : readConfigFile();
}

global._addLockConfig =
  global._addLockConfigV3;

if (!global._addLockRuntimeV3) {
  global._addLockRuntimeV3 = new Map();
}

global._addLockApiV3 =
  global._addLockApiV3 || null;

function loadConfig() {
  return global._addLockConfigV3;
}

function saveConfig(cfg) {
  global._addLockConfigV3 = cfg;
  global._addLockConfig = cfg;

  try {
    fs.writeFileSync(
      DATA_FILE,
      JSON.stringify(cfg, null, 2),
      "utf8"
    );
  } catch (error) {
    global.log?.warn?.(
      "ADDLOCK",
      `Failed to save AddLock: ${error.message}`
    );
  }
}

/* ========================================================================= */
/* HELPERS                                                                   */
/* ========================================================================= */

function normalizeUID(value) {
  if (
    value &&
    typeof value === "object"
  ) {
    value =
      value.id ||
      value.userID ||
      value.fbId ||
      value.uid ||
      "";
  }

  return String(value || "")
    .trim()
    .replace(/^["'<>\[\]()]+|["'<>\[\](),]+$/g, "");
}

function uniqueIDs(values) {
  return [
    ...new Set(
      (
        Array.isArray(values)
          ? values
          : []
      )
        .map(normalizeUID)
        .filter(Boolean)
    )
  ];
}

function errorText(error) {
  return String(
    error?.message ||
    error?.error ||
    error ||
    ""
  );
}

function runtimeFor(tid) {
  const key = String(tid);

  let state =
    global._addLockRuntimeV3.get(key);

  if (!state) {
    state = {
      running: false,
      timer: null,
      retryMs: RETRY_MIN,
      queue: 0,
      lastRun: 0
    };

    global._addLockRuntimeV3.set(
      key,
      state
    );
  }

  return state;
}

/* ========================================================================= */
/* CONFIG NORMALIZATION                                                       */
/* ========================================================================= */

function normalizeGroup(data) {
  if (
    !data ||
    typeof data !== "object"
  ) {
    return {
      enabled: false,
      accounts: [],
      links: [],
      pending: 0,
      lastEventAt: 0,
      lastSuccessAt: 0,
      retryAt: 0
    };
  }

  let accounts = [];

  /*
   */
  if (
    Array.isArray(data.accounts)
  ) {
    accounts =
      uniqueIDs(data.accounts);
  }

  /*
   */
  if (
    !accounts.length &&
    Array.isArray(data.links)
  ) {
    accounts =
      uniqueIDs(data.links);
  }

  data.accounts = accounts;

  /*
   */
  data.links =
    accounts.slice();

  data.enabled =
    Boolean(data.enabled);

  data.pending = 0;

  data.lastEventAt =
    Number(data.lastEventAt) || 0;

  data.lastSuccessAt =
    Number(data.lastSuccessAt) || 0;

  data.retryAt =
    Number(data.retryAt) || 0;

  return data;
}

function normalizeAllConfig() {
  const cfg = loadConfig();

  let changed = false;

  for (
    const tid of Object.keys(cfg)
  ) {
    const before =
      JSON.stringify(cfg[tid]);

    cfg[tid] =
      normalizeGroup(cfg[tid]);

    const after =
      JSON.stringify(cfg[tid]);

    if (before !== after) {
      changed = true;
    }
  }

  if (changed) {
    saveConfig(cfg);
  }

  return cfg;
}

/* ========================================================================= */
/* ========================================================================= */

const LIST_KEEP = 30000;
const PICK_TTL  = 10 * 60 * 1000;
if (!global._addLockPick) global._addLockPick = {};
if (!global._groupListMsgs) global._groupListMsgs = {};   // messageID لرسالة القائمة → القائمة

function getGroupList(api) {
  return new Promise(resolve => {
    let done = false;
    const fin = v => { if (done) return; done = true; clearTimeout(t); resolve(v); };
    const t = setTimeout(() => fin(null), INFO_TIMEOUT);
    try {
      const r = api.getThreadList(50, null, ["INBOX"], (err, list) =>
        fin(err || !Array.isArray(list) ? null : list));
      if (r && typeof r.then === "function")
        r.then(l => fin(Array.isArray(l) ? l : null), () => fin(null));
    } catch (_) { fin(null); }
  });
}

async function loadGroups(api) {
  const raw = await getGroupList(api);
  const known = loadConfig();
  const seen = new Set();
  const out = [];
  for (const t of raw || []) {
    if (!t?.isGroup) continue;
    const id = String(t.threadID);
    seen.add(id);
    out.push({ id, name: t.name || t.threadName || "No name" });
  }
  for (const id of Object.keys(known))
    if (!seen.has(id)) out.push({ id, name: "-" });
  return { list: out, fromApi: Array.isArray(raw) };
}

function mergeAccounts(cfg, tid, ids) {
  if (!cfg[tid]) cfg[tid] = { enabled: false, accounts: [], links: [], pending: 0, lastEventAt: 0, lastSuccessAt: 0, retryAt: 0 };
  normalizeGroup(cfg[tid]);
  const merged = uniqueIDs([...cfg[tid].accounts, ...ids]);
  cfg[tid].accounts = merged.slice(0, MAX_ACCOUNTS);
  cfg[tid].links = cfg[tid].accounts.slice();
  return Math.max(0, merged.length - MAX_ACCOUNTS);
}

async function resolveMany(values) {
  const ok = [];
  let bad = 0;
  for (const raw of values) {
    const uid = await resolveFacebookUID(raw);
    if (uid) ok.push(uid); else bad++;
  }
  return { ids: uniqueIDs(ok), bad };
}

function clearGroup(cfg, tid) {
  delete cfg[tid];
  const st = runtimeFor(tid);
  if (st.timer) { clearTimeout(st.timer); st.timer = null; }
  st.queue = 0;
}

/* ========================================================================= */
/* ADMIN                                                                     */
/* ========================================================================= */

function isBotAdmin(id) {
  const botConfig =
    global.GoatBot?.config || {};

  const sid =
    String(id || "");

  return [
    botConfig.ownerID,
    ...(botConfig.superAdminBot || []),
    ...(botConfig.adminBot || [])
  ]
    .filter(Boolean)
    .map(String)
    .includes(sid);
}

/* ========================================================================= */
/* FACEBOOK URL -> UID                                                       */
/* ========================================================================= */

function extractUID(raw) {
  /*
   */
  const s =
    String(raw || "")
      .trim()
      .replace(/^["'<>\[\]()]+|["'<>\[\](),]+$/g, "");

  /*
   *
   */
  if (
    /^\d{8,20}$/.test(s)
  ) {
    return s;
  }

  /*
   * profile.php?id=615...
   *
   */
  const profile =
    s.match(
      /(?:https?:\/\/)?(?:www\.)?facebook\.com\/profile\.php\?[^#]*?(?:^|&)id=(\d{8,20})(?:&|#|$)/i
    );

  if (profile?.[1]) {
    return profile[1];
  }

  /*
   */
  const queryID =
    s.match(
      /[?&]id=(\d{8,20})(?:[&#]|$)/i
    );

  if (queryID?.[1]) {
    return queryID[1];
  }

  /*
   * facebook.com/123456789
   */
  const numericPath =
    s.match(
      /(?:https?:\/\/)?(?:www\.)?facebook\.com\/(\d{8,20})(?:[/?#]|$)/i
    );

  if (numericPath?.[1]) {
    return numericPath[1];
  }

  return null;
}

async function resolveFacebookUID(raw) {
  const direct =
    extractUID(raw);

  if (direct) {
    return direct;
  }

  let input =
    String(raw || "")
      .trim()
      .replace(/^["'<>\[\]()]+|["'<>\[\](),]+$/g, "");

  /*
   */
  if (
    /^@?[a-zA-Z0-9._-]+$/.test(input)
  ) {
    input =
      `https://www.facebook.com/${input.replace(/^@/, "")}`;
  }

  const match =
    input.match(
      /(?:https?:\/\/)?(?:www\.)?facebook\.com\/([^/?#]+)/i
    );

  if (!match) {
    return null;
  }

  const username =
    match[1]
      .replace(/^@/, "")
      .trim();

  if (
    !username ||
    [
      "profile.php",
      "groups",
      "pages",
      "events",
      "watch",
      "share",
      "sharer",
      "marketplace"
    ].includes(
      username.toLowerCase()
    )
  ) {
    return null;
  }

  try {
    const response =
      await axios.get(
        `https://www.facebook.com/${encodeURIComponent(username)}`,
        {
          headers: {
            "User-Agent":
              "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120 Safari/537.36"
          },
          timeout: 9000,
          maxRedirects: 4
        }
      );

    const html =
      String(
        response.data || ""
      );

    const patterns = [
      /"userID"\s*:\s*"(\d+)"/i,
      /"USER_ID"\s*:\s*"(\d+)"/i,
      /"profile_id"\s*:\s*"(\d+)"/i,
      /"entity_id"\s*:\s*"(\d+)"/i,
      /"entity_id"\s*:\s*(\d+)/i
    ];

    for (
      const pattern of patterns
    ) {
      const found =
        html.match(pattern);

      if (
        found?.[1]
      ) {
        return found[1];
      }
    }
  } catch (error) {
    global.log?.warn?.(
      "ADDLOCK",
      `Could not resolve link ${input}: ${error.message}`
    );
  }

  return null;
}

/* ========================================================================= */
/* API: ADD USER                                                             */
/* ========================================================================= */

function addUserToGroup(
  api,
  uid,
  tid
) {
  return new Promise(
    (resolve, reject) => {
      if (
        typeof api?.addUserToGroup !==
        "function"
      ) {
        reject(
          new Error(
            "addUserToGroup is not supported"
          )
        );
        return;
      }

      let finished = false;

      const timer =
        setTimeout(() => {
          if (finished) return;

          finished = true;

          reject(
            new Error(
              `addUserToGroup timeout after ${ADD_TIMEOUT / 1000}s`
            )
          );
        }, ADD_TIMEOUT);

      const done = error => {
        if (finished) return;

        finished = true;

        clearTimeout(timer);

        if (error) {
          reject(error);
        } else {
          resolve();
        }
      };

      try {
        api.addUserToGroup(
          String(uid),
          String(tid),
          done
        );
      } catch (error) {
        done(error);
      }
    }
  );
}

/* ========================================================================= */
/* API: THREAD INFO                                                          */
/* ========================================================================= */

function getThreadInfo(
  api,
  tid
) {
  return new Promise(
    (resolve, reject) => {
      if (
        typeof api?.getThreadInfo !==
        "function"
      ) {
        reject(
          new Error(
            "getThreadInfo is not supported"
          )
        );
        return;
      }

      let finished = false;

      const timer =
        setTimeout(() => {
          if (finished) return;

          finished = true;

          reject(
            new Error(
              `getThreadInfo timeout after ${INFO_TIMEOUT / 1000}s`
            )
          );
        }, INFO_TIMEOUT);

      const done =
        (error, info) => {
          if (finished) return;

          finished = true;

          clearTimeout(timer);

          if (error) {
            reject(error);
          } else {
            resolve(info || {});
          }
        };

      try {
        api.getThreadInfo(
          String(tid),
          done
        );
      } catch (error) {
        done(error);
      }
    }
  );
}

/* ========================================================================= */
/* MEMBERS                                                                   */
/* ========================================================================= */

function getParticipantIDs(info) {
  const list =
    info?.participantIDs ||
    info?.participantIds ||
    info?.participants;

  if (!Array.isArray(list)) {
    throw new Error(
      "Messenger did not return a valid member list"
    );
  }

  return uniqueIDs(list);
}

async function isMemberConfirmed(
  api,
  tid,
  uid
) {
  try {
    const info =
      await getThreadInfo(
        api,
        tid
      );

    const members =
      new Set(
        getParticipantIDs(info)
      );

    return members.has(
      String(uid)
    );
  } catch (_) {
    return false;
  }
}

/* ========================================================================= */
/* ERRORS                                                                    */
/* ========================================================================= */

function isAlreadyMember(error) {
  return /already|already\s+(in|a)\s+group|exists|member|participant/i.test(
    errorText(error)
  );
}

function isGroupFull(error) {
  return /full|maximum|limit|too many|capacity|member.?limit/i.test(
    errorText(error)
  );
}

/* ========================================================================= */
/* ACCOUNT MEMORY                                                            */
/* ========================================================================= */

function removeConfirmedAccount(
  tid,
  uid
) {
  const cfg = loadConfig();
  const key = String(tid);
  const data = cfg[key];

  if (!data) {
    return false;
  }

  const target =
    String(uid);

  const before =
    uniqueIDs(data.accounts);

  const after =
    before.filter(
      id =>
        String(id) !== target
    );

  if (
    before.length === after.length
  ) {
    return false;
  }

  /*
   */
  data.accounts = after;
  data.links = after.slice();

  saveConfig(cfg);

  return true;
}

function rotateFailedAccount(
  tid,
  uid
) {
  const cfg = loadConfig();
  const key = String(tid);
  const data = cfg[key];

  if (!data) return;

  const target =
    String(uid);

  const list =
    uniqueIDs(data.accounts);

  const rest =
    list.filter(
      id =>
        String(id) !== target
    );

  /*
   */
  if (
    rest.length !== list.length
  ) {
    rest.push(target);
  }

  data.accounts = rest;
  data.links = rest.slice();

  saveConfig(cfg);
}

/* ========================================================================= */
/* EVENT QUEUE                                                               */
/* ========================================================================= */

function queueLeaveEvent(tid) {
  const state = runtimeFor(tid);
  state.queue = Math.max(0, Number(state.queue || 0)) + 1;
  state.lastEventAt = Date.now();
  return state.queue;
}

function consumeLeaveEvent(tid) {
  const state = runtimeFor(tid);
  state.queue = Math.max(0, Number(state.queue || 0) - 1);
  return state.queue;
}

/* ========================================================================= */
/* ACCOUNT ATTEMPT                                                           */
/* ========================================================================= */


async function attemptAccount(
  api,
  tid,
  uid
) {
  const key =
    String(tid);

  const candidate =
    String(uid);

  try {
    global.log?.info?.(
      "ADDLOCK",
      `Trying to add ${candidate} to ${key}`
    );

    /*
     */
    await addUserToGroup(
      api,
      candidate,
      key
    );

    /*
     */
    const confirmed =
      await isMemberConfirmed(
        api,
        key,
        candidate
      );

    if (confirmed) {
      removeConfirmedAccount(
        key,
        candidate
      );

      const cfg =
        loadConfig();

      if (cfg[key]) {
        cfg[key].lastSuccessAt =
          Date.now();

        cfg[key].retryAt = 0;
      }

      saveConfig(cfg);

      global.log?.info?.(
        "ADDLOCK",
        `Added ${candidate} and confirmed in ${key}`
      );

      return {
        status: "success",
        uid: candidate
      };
    }

    /*
     */
    global.log?.warn?.(
      "ADDLOCK",
      `Add attempted for ${candidate} but membership not confirmed`
    );

    return {
      status: "uncertain",
      uid: candidate
    };

  } catch (error) {

    /*
     */
    if (isAlreadyMember(error)) {
      const confirmed =
        await isMemberConfirmed(
          api,
          key,
          candidate
        );

      if (confirmed) {
        removeConfirmedAccount(
          key,
          candidate
        );

        global.log?.info?.(
          "ADDLOCK",
          `${candidate} is already a member, confirmed`
        );

        return {
          status: "success-existing",
          uid: candidate
        };
      }

      return {
        status: "uncertain",
        uid: candidate
      };
    }

    if (isGroupFull(error)) {
      global.log?.info?.(
        "ADDLOCK",
        `Group ${key} is full`
      );

      return {
        status: "full",
        uid: candidate
      };
    }

    /*
     */
    global.log?.warn?.(
      "ADDLOCK",
      `Failed to add ${candidate}: ${errorText(error)}`
    );

    return {
      status: "failed",
      uid: candidate,
      error
    };
  }
}

/* ========================================================================= */
/* WORKER                                                                    */
/* ========================================================================= */

async function runWorker(api, tid) {
  const key = String(tid);
  const state = runtimeFor(key);

  if (state.running) return;
  state.running = true;
  state.lastRun = Date.now();

  try {
    while (state.queue > 0) {
      const cfg = loadConfig();
      const data = cfg[key];

      if (!data?.enabled) return;
      normalizeGroup(data);

      const accounts = uniqueIDs(data.accounts);

      if (!accounts.length) {
        global.log?.warn?.(
          "ADDLOCK",
          `No accounts in list for ${key}`
        );
        scheduleRetry(api, key);
        return;
      }

      let completed = false;

      for (const candidate of accounts) {
        const latest = loadConfig()[key];
        if (!latest?.enabled) return;

        if (!uniqueIDs(latest.accounts).includes(String(candidate))) {
          continue;
        }

        const wait = (state.lastAttemptAt || 0) + ADD_DELAY - Date.now();
        if (wait > 0) await sleep(wait);
        state.lastAttemptAt = Date.now();

        const result = await attemptAccount(api, key, candidate);

        if (result.status === "success" || result.status === "success-existing") {
          consumeLeaveEvent(key);
          state.retryMs = RETRY_MIN;
          completed = true;
          break;
        }

        if (result.status === "failed") {
          rotateFailedAccount(key, candidate);
          continue;
        }

        if (result.status === "uncertain" || result.status === "full") {
          scheduleRetry(api, key);
          return;
        }
      }

      if (completed) continue;

      scheduleRetry(api, key);
      return;
    }
  } catch (error) {
    global.log?.warn?.(
      "ADDLOCK",
      `Worker error ${key}: ${errorText(error)}`
    );
    scheduleRetry(api, key);
  } finally {
    state.running = false;
  }
}

/* ========================================================================= */
/* RETRY                                                                     */
/* ========================================================================= */

function scheduleRetry(api, tid) {
  const key = String(tid);
  const state = runtimeFor(key);

  if (state.timer || state.queue <= 0) return;

  const cfg = loadConfig();
  const data = cfg[key];

  if (!data?.enabled) return;

  const wait = Math.max(
    RETRY_MIN,
    Math.min(RETRY_MAX, state.retryMs || RETRY_MIN)
  );

  state.retryMs = Math.min(RETRY_MAX, wait * 2);

  state.timer = setTimeout(() => {
    state.timer = null;
    runWorker(api, key).catch(() => scheduleRetry(api, key));
  }, wait);
}

/* ========================================================================= */
/* STARTUP                                                                    */
/* ========================================================================= */

function startRuntime(api) {
  global._addLockApiV3 = api || global._addLockApiV3;
}

/* ========================================================================= */
/* COMMAND PARSER                                                            */
/* ========================================================================= */

/*
 *
 *
 * Group:123 = Group ID.
 *
 *
 * /addlock 123456789 UID
 *
 */
function parseCommand(
  args,
  currentTid
) {
  const first =
    String(args[0] || "")
      .trim();

  /*
   * Group:123
   */
  const explicit =
    first.match(
      /^(?:group|groupid|g)\s*:\s*(\d{8,30})$/i
    );

  if (explicit) {
    return {
      targetTid: explicit[1],
      values: args.slice(1),
      activateOnly:
        args.length === 1
    };
  }

  /*
   * Group 123 UID UID
   */
  if (
    /^(?:group|groupid|g)$/i.test(first) &&
    /^\d{8,30}$/.test(
      String(args[1] || "")
    )
  ) {
    return {
      targetTid:
        String(args[1]),
      values:
        args.slice(2),
      activateOnly:
        args.length === 2
    };
  }

  /*
   *
   *
   * /addlock UID UID
   *
   */
  return {
    targetTid:
      String(currentTid),
    values:
      args.slice(),
    activateOnly: false
  };
}

/* ========================================================================= */
/* MODULE                                                                    */
/* ========================================================================= */

module.exports = {

  config: {
    name: "addlock",

    aliases: [
      "memberlock"
    ],

    version: "4.0",

    author: "DOSK",

    countDown: 5,

    role: 2,

    category: "management",

    description:
      "Instant replacement when a member leaves or is removed, using the saved account list",

    guide: {
      en:
        "{pn} UID/link UID/link ... - current group\n" +
        "{pn} Group:GROUP_ID UID/link ... - another group\n" +
        "{pn} Group:GROUP_ID - enable a saved group\n" +
        "{pn} on - enable current group\n" +
        "{pn} off - disable\n" +
        "{pn} status - status\n" +
        "{pn} list - saved groups\n" +
        "{pn} clear - clear"
    }
  },

  /* ======================================================================= */
  /* START                                                                    */
  /* ======================================================================= */

  onStart: async function ({
    api,
    event,
    args,
    message
  }) {

    startRuntime(api);
    normalizeAllConfig();

    if (
      !isBotAdmin(event.senderID)
    ) {
      return;
    }

    message = autoDelete(api, message);

    const currentTid =
      String(event.threadID || "");

    const cfg =
      loadConfig();

    const sub =
      String(args[0] || "")
        .toLowerCase();

    /* --------------------------------------------------------------------- */
    /* --------------------------------------------------------------------- */

    if (sub === "groups") {
      const sender = String(event.senderID);
      const pick   = parseInt(args[1], 10);
      // القائمة المقصودة: الرسالة التي رددت عليها، وإلا آخر قائمة لك
      const replied = global._groupListMsgs[event.messageReply?.messageID];
      const entry  = replied || global._addLockPick[sender];
      const fresh  = !!replied || (entry && Date.now() - entry.ts < PICK_TTL);

      if (!pick || !fresh) {
        const { list, fromApi } = await loadGroups(api);
        if (!list.length) return message.reply("No groups found.");
        global._addLockPick[sender] = { list, ts: Date.now() };
        const lines = ["Bot groups" + (fromApi ? "" : " (saved only)")];
        const shown = list.slice(0, 40);
        shown.forEach((g, i) => {
          const d = cfg[g.id];
          const st = d ? (d.enabled ? "[ON]" : "[OFF]") : "[-]";
          lines.push(`Group ${g.name}  ${i + 1}  ${st}  accounts: ${d ? uniqueIDs(d.accounts).length : 0}`);
        });
        lines.push("", "Reply to this message with:", "addlock groups NUMBER", "addlock groups NUMBER off");
        if (pick && !fresh) lines.unshift("List refreshed, reply to it with the number.", "");
        const info = await message.reply(lines.join("\n"), LIST_KEEP);
        if (info?.messageID) {
          const maps = global._groupListMsgs, now = Date.now();
          for (const k of Object.keys(maps)) if (now - maps[k].ts > 3600000) delete maps[k];
          maps[info.messageID] = { list: shown, ts: now };
        }
        return;
      }

      const g = (entry.list || [])[pick - 1];
      if (!g) return message.reply("Invalid number.");

      const rest = args.slice(2);
      if ((rest[0] || "").toLowerCase() === "off") {
        if (cfg[g.id]) { cfg[g.id].enabled = false; saveConfig(cfg); }
        return message.reply(`AddLock disabled in: ${g.name}`);
      }

      let note = "";
      if (rest.length) {
        const { ids, bad } = await resolveMany(rest);
        if (!ids.length) return message.reply("No valid UID found.");
        mergeAccounts(cfg, g.id, ids);
        if (bad) note = `\nCould not resolve ${bad} link(s).`;
      }

      const target = cfg[g.id];
      if (!target || !uniqueIDs(target.accounts).length) {
        const mine = uniqueIDs(cfg[currentTid]?.accounts);
        if (!mine.length)
          return message.reply("No saved accounts. Add accounts after the number, or save them here first.");
        mergeAccounts(cfg, g.id, mine);
        note += "\nAccounts copied from this group.";
      }

      cfg[g.id].enabled = true;
      saveConfig(cfg);
      return message.reply(
        `AddLock enabled in: ${g.name}\n` +
        `Accounts: ${uniqueIDs(cfg[g.id].accounts).length}` + note
      );
    }

    /* --------------------------------------------------------------------- */
    /* --------------------------------------------------------------------- */

    if (sub === "all" || (sub === "clear" && (args[1] || "").toLowerCase() === "all")) {
      const isClear = sub === "clear" || (args[1] || "").toLowerCase() === "clear";
      if (isClear) {
        const n = Object.keys(cfg).length;
        for (const id of Object.keys(cfg)) clearGroup(cfg, id);
        saveConfig(cfg);
        return message.reply(`AddLock cleared from ${n} group(s).`);
      }

      const { ids, bad } = await resolveMany(args.slice(1));
      if (!ids.length) return message.reply("Add a UID or link after all\nExample: addlock all UID UID");
      const { list } = await loadGroups(api);
      let over = 0;
      for (const g of list) over += mergeAccounts(cfg, g.id, ids) ? 1 : 0;
      saveConfig(cfg);
      return message.reply(
        `Saved ${ids.length} account(s) in ${list.length} group(s)` +
        (over ? `\n${over} group(s) reached the ${MAX_ACCOUNTS} limit.` : "") +
        (bad ? `\nCould not resolve ${bad} link(s).` : "") +
        "\nTo enable: addlock groups NUMBER"
      );
    }

    /* --------------------------------------------------------------------- */
    /* ON                                                                    */
    /* --------------------------------------------------------------------- */

    if (
      sub === "on" ||
      sub === "on"
    ) {
      if (!cfg[currentTid]) {
        return message.reply(
          "No settings for this group."
        );
      }

      normalizeGroup(
        cfg[currentTid]
      );

      cfg[currentTid].enabled =
        true;

      saveConfig(cfg);

      return message.reply(
        "AddLock enabled - replaces only when a member leaves or is removed."
      );
    }

    /* --------------------------------------------------------------------- */
    /* OFF                                                                   */
    /* --------------------------------------------------------------------- */

    if (
      sub === "off" ||
      sub === "off"
    ) {
      if (cfg[currentTid]) {
        cfg[currentTid].enabled =
          false;

        saveConfig(cfg);
      }

      return message.reply(
        "AddLock disabled"
      );
    }

    /* --------------------------------------------------------------------- */
    /* STATUS                                                                */
    /* --------------------------------------------------------------------- */

    if (
      sub === "status" ||
      sub === "status"
    ) {
      const data =
        cfg[currentTid];

      if (!data) {
        return message.reply(
          "AddLock is not set up for this group."
        );
      }

      normalizeGroup(data);

      return message.reply(
        "AddLock\n" +
        `Status: ${
          data.enabled
            ? "ON"
            : "OFF"
        }\n` +
        `Accounts in list: ${data.accounts.length}\n` +
        `Last add: ${
          data.lastSuccessAt
            ? new Date(
                data.lastSuccessAt
              ).toLocaleString()
            : "none"
        }`
      );
    }

    /* --------------------------------------------------------------------- */
    /* LIST                                                                  */
    /* --------------------------------------------------------------------- */

    if (
      sub === "list" ||
      sub === "list"
    ) {
      const entries =
        Object.entries(cfg);

      if (!entries.length) {
        return message.reply(
          "No saved groups."
        );
      }

      const lines = [
        "AddLock"
      ];

      for (
        const [id, data] of entries
      ) {
        normalizeGroup(data);

        lines.push(
          `${data.enabled ? "[ON] " : "[OFF]"} ${id} | accounts: ${data.accounts.length}`
        );
      }

      return message.reply(
        lines.join("\n")
      );
    }

    /* --------------------------------------------------------------------- */
    /* CLEAR                                                                 */
    /* --------------------------------------------------------------------- */

    if (
      sub === "clear" ||
      sub === "clear"
    ) {
      delete cfg[currentTid];

      const state =
        runtimeFor(currentTid);

      if (state.timer) {
        clearTimeout(state.timer);
        state.timer = null;
      }
      state.queue = 0;
      saveConfig(cfg);

      return message.reply(
        "AddLock cleared for this group."
      );
    }

    /* --------------------------------------------------------------------- */
    /* SET / DIRECT ACTIVATE                                                 */
    /* --------------------------------------------------------------------- */

    const parsed =
      parseCommand(
        args,
        currentTid
      );

    const targetTid =
      String(parsed.targetTid);

    /*
     * /addlock Group:ID
     *
     */
    if (
      parsed.activateOnly
    ) {
      if (!cfg[targetTid]) {
        return message.reply(
          "This group is not set up yet."
        );
      }

      normalizeGroup(
        cfg[targetTid]
      );

      cfg[targetTid].enabled =
        true;

      saveConfig(cfg);

      return message.reply(
        `AddLock enabled for group ${targetTid} - replaces on leave only.`
      );
    }

    const values =
      parsed.values;

    if (!values.length) {
      return message.reply(
        "Send a UID or account link."
      );
    }

    /*
     */
    const resolved = [];
    const failed = [];

    for (
      const raw of values
    ) {
      const uid =
        await resolveFacebookUID(raw);

      if (uid) {
        resolved.push(uid);
      } else {
        failed.push(
          String(raw)
        );
      }
    }

    const clean =
      uniqueIDs(resolved);

    /*
     */
    if (!clean.length) {
      return message.reply(
        "No valid UID found.\n" +
        "Example:\n" +
        "/addlock https://www.facebook.com/profile.php?id=61590418749973"
      );
    }

    if (!cfg[targetTid]) {
      cfg[targetTid] = {
        enabled: true,
        accounts: [],
        links: [],
        pending: 0,
        lastEventAt: 0,
        lastSuccessAt: 0,
        retryAt: 0
      };
    }

    normalizeGroup(
      cfg[targetTid]
    );

    /*
     *
     */
    const merged =
      uniqueIDs([
        ...cfg[targetTid].accounts,
        ...clean
      ]);

    const overflow = Math.max(0, merged.length - MAX_ACCOUNTS);
    cfg[targetTid].accounts =
      merged.slice(0, MAX_ACCOUNTS);

    cfg[targetTid].links =
      cfg[targetTid].accounts.slice();

    /*
     */
    cfg[targetTid].enabled =
      true;

    saveConfig(cfg);

    let reply =
      "AddLock set up and enabled\n" +
      `Group: ${targetTid}\n` +
      `Saved accounts: ${cfg[targetTid].accounts.length}`;

    if (overflow) {
      reply += `\nLimit is ${MAX_ACCOUNTS} accounts, ${overflow} ignored.`;
    }

    if (failed.length) {
      reply +=
        `\nCould not resolve ${failed.length} link(s); old accounts were kept.`;
    }

    return message.reply(
      reply
    );
  },

  /* ======================================================================= */
  /* EVENT                                                                    */
  /* ======================================================================= */

  onEvent: async function ({
    api,
    event
  }) {

    startRuntime(api);

    const tid =
      String(
        event?.threadID || ""
      );

    if (!tid) {
      return;
    }

    const cfg =
      loadConfig();

    const data =
      cfg[tid];

    if (!data?.enabled) {
      return;
    }

    normalizeGroup(data);

    const type =
      String(
        event?.logMessageType ||
        event?.type ||
        ""
      );

    const isLeave =
      type === "log:unsubscribe" ||
      type === "log:thread-remove-members" ||
      (
        type === "event" &&
        (
          event?.logMessageType ===
            "log:unsubscribe" ||
          event?.logMessageType ===
            "log:thread-remove-members"
        )
      );

    if (!isLeave) {
      return;
    }

    const logData =
      event?.logMessageData || {};

    const left =
      normalizeUID(
        logData.leftParticipantFbId ||
        logData.removedParticipantFbId ||
        (
          Array.isArray(
            logData.removed_participants
          )
            ? logData.removed_participants[0]
            : null
        ) ||
        (
          Array.isArray(
            logData.participants
          )
            ? logData.participants[0]
            : null
        )
      );

    global.log?.info?.(
      "ADDLOCK",
      `Member ${left || "unknown"} left ${tid}`
    );

    /*
     */
    queueLeaveEvent(tid);

    /*
     */
    runWorker(api, tid).catch(error => {
      global.log?.warn?.(
        "ADDLOCK",
        `Worker after leave ${tid}: ${errorText(error)}`
      );
      scheduleRetry(api, tid);
    });
  },

  /* ======================================================================= */
  /* MANUAL RECONCILE                                                        */
  /* ======================================================================= */

  reconcile: async function (
    api,
    tid
  ) {
    startRuntime(api);

    const key =
      String(tid);

    const cfg =
      loadConfig();

    if (!cfg[key]?.enabled) {
      return;
    }

    return runWorker(api, key);
  }
};

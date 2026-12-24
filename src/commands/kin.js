/**
 * AZRIEL V1 — /kin — حماية كنية المطور
 * Copyright © 2025 DOSK
 * ✦ /kin dosk [الكنية] — تعيين كنية المطور وحمايتها
 * ✦ /kin dosk          — يطلب الكنية، وترد عليه بها
 * ✦ /kin status        — الحالة
 * ✦ /kin off           — إيقاف الحماية
 */
"use strict";
const fs   = require("fs");
const path = require("path");

const DATA        = path.join(process.cwd(), "database/data/kinData.json");
const MAX_LENGTH  = 50;
const COOLDOWN_MS = 5000;          // أقل فاصل بين استرجاعين
const CHECK_MIN   = 3 * 60 * 1000; // الفحص الدوري الاحتياطي
const CHECK_MAX   = 5 * 60 * 1000;

function load() {
  try { return JSON.parse(fs.readFileSync(DATA, "utf8")); } catch (_) { return {}; }
}
function save(d) {
  fs.mkdirSync(path.dirname(DATA), { recursive: true });
  fs.writeFileSync(DATA, JSON.stringify(d, null, 2));
}
const devID = () => String(global.GoatBot?.config?.ownerID || "");

// locks: tid → { name, userID }
if (!global._kinLocks)   global._kinLocks   = load();
if (!global._kinPending) global._kinPending = {}; // tid → مؤقت استرجاع منتظر
if (!global._kinLast)    global._kinLast    = {}; // tid → وقت آخر استرجاع

function setNickname(api, nickname, tid, userID) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("انتهت مهلة تغيير الكنية")), 15000);
    const done  = err => { clearTimeout(timer); err ? reject(err) : resolve(); };
    try {
      const result = api.changeNickname(nickname, tid, userID, done);
      if (result && typeof result.then === "function") result.then(() => done(), done);
    } catch (e) { done(e); }
  });
}

function protectedMsg(name, title) {
  return [
    "『 𝐀𝐙𝐑𝐈𝐄𝐋 𝐒𝐘𝐒𝐓𝐄𝐌 』",
    "",
    `🛡 ${title}`,
    "",
    `✦ كنية المطور : ${name}`,
    "✦ المطور : DOSK",
    "✦ الحماية : مفعلة 🔒",
    "",
    "『 𝐏𝐎𝐖𝐄𝐑𝐄𝐃 𝐁𝐘 𝐃𝐎𝐒𝐊 』"
  ].join("\n");
}

// استرجاع واحد في كل مرة لكل مجموعة، مع فاصل زمني حتى لا يتكرر بسرعة
function scheduleRestore(api, tid) {
  if (global._kinPending[tid]) return;
  const wait = Math.max(800, (global._kinLast[tid] || 0) + COOLDOWN_MS - Date.now());
  global._kinPending[tid] = setTimeout(async () => {
    const lock = global._kinLocks[tid];
    try {
      if (!lock) return;
      global._kinLast[tid] = Date.now();
      await setNickname(api, lock.name, tid, lock.userID);
    } catch (e) {
      global.log?.error?.("KIN", e?.message || e?.error || String(e));
    } finally {
      delete global._kinPending[tid];
    }
  }, wait);
}

// ── الفحص الدوري: يعمل حتى بعد إعادة التشغيل أو ضياع حدث التغيير ────────────
async function checkAll() {
  const api = global.GoatBot?.fcaApi;
  if (!api) return;
  for (const [tid, lock] of Object.entries(global._kinLocks)) {
    try {
      const info = await api.getThreadInfo(tid);
      if (!info?.nicknames) continue; // لا نغير شيئاً إذا لم تصل الكنيات
      if (info.nicknames[lock.userID] !== lock.name) scheduleRestore(api, tid);
    } catch (_) {}
  }
}

function scheduleCheck() {
  clearTimeout(global._kinCheckTimer);
  const ms = CHECK_MIN + Math.floor(Math.random() * (CHECK_MAX - CHECK_MIN));
  global._kinCheckTimer = setTimeout(async () => { await checkAll(); scheduleCheck(); }, ms);
  global._kinCheckTimer.unref?.();
}
scheduleCheck();

async function activate(api, tid, name, message) {
  const userID = devID();
  if (!userID) return message.reply("❌ لم يتم ضبط ownerID في config.json");
  if (!name) return message.reply("❌ اكتب الكنية.");
  if (name.length > MAX_LENGTH) return message.reply(`❌ الكنية طويلة، الحد ${MAX_LENGTH} حرفاً.`);

  try {
    await setNickname(api, name, tid, userID);
  } catch (e) {
    const why = e?.message || e?.error || String(e);
    global.log?.error?.("KIN", why);
    return message.reply(`❌ تعذر تغيير الكنية، لم تتغير إعدادات الحماية: ${why}`);
  }
  global._kinLocks[tid] = { name, userID };
  save(global._kinLocks);
  return message.reply(protectedMsg(name, "تم تغيير الكنية وحمايتها"));
}

// ينتظر رد نفس الشخص على رسالة السؤال
function askName(api, event, message) {
  return new Promise(resolve => {
    api.sendMessage("✏️ رد على هذه الرسالة بالكنية التي تريدها.", event.threadID, (err, info) => {
      if (!err && info?.messageID) {
        global.GoatBot.onReply.set(info.messageID, {
          messageID: info.messageID,
          author: String(event.senderID),
          ts: Date.now(),
          callback: async ctx => {
            if (String(ctx.event.threadID) !== String(event.threadID)) return;
            await activate(ctx.api, String(ctx.event.threadID), (ctx.event.body || "").replace(/\s+/g, " ").trim(), ctx.message);
          }
        });
      }
      resolve();
    });
  });
}

module.exports = {
  config: {
    name: "kin", aliases: ["كنيتي"], version: "1.0", author: "DOSK",
    countDown: 3, role: 3, category: "management",
    description: "حماية كنية المطور",
    guide: { en: "{pn} dosk [الكنية] — حماية\n{pn} status — الحالة\n{pn} off — إيقاف" }
  },

  onStart: async function({ api, event, args, message, prefix }) {
    const tid = String(event.threadID);
    const p   = prefix ?? "/";
    const sub = (args[0] || "").toLowerCase();

    if (!event.isGroup) return message.reply("❌ هذا الأمر يعمل في المجموعات فقط.");

    if (!sub) {
      return message.reply(
        "『 𝐀𝐙𝐑𝐈𝐄𝐋 𝐒𝐘𝐒𝐓𝐄𝐌 』\n\n" +
        `✦ ${p}kin dosk الكنية — حماية\n` +
        `✦ ${p}kin status — الحالة\n` +
        `✦ ${p}kin off — إيقاف`
      );
    }

    if (sub === "status" && args.length === 1) {
      const lock = global._kinLocks[tid];
      return message.reply(lock ? protectedMsg(lock.name, "الحماية نشطة") : "💤 حماية الكنية غير مفعلة هنا.");
    }

    if (sub === "off" && args.length === 1) {
      if (!global._kinLocks[tid]) return message.reply("💤 حماية الكنية غير مفعلة هنا.");
      delete global._kinLocks[tid];
      clearTimeout(global._kinPending[tid]);
      delete global._kinPending[tid];
      save(global._kinLocks);
      return message.reply("✅ تم إيقاف حماية الكنية.");
    }

    const name = (sub === "dosk" ? args.slice(1) : args).join(" ").trim();
    if (!name) return askName(api, event, message);
    return activate(api, tid, name, message);
  },

  // ── مراقبة تغيير الكنية ────────────────────────────────────────────────────
  // ملاحظة: قد تُستدعى أكثر من مرة للحدث نفسه (مرة لكل اسم بديل)
  onEvent: async function({ api, event }) {
    if (event.logMessageType !== "log:user-nickname") return;
    const tid  = String(event.threadID);
    const lock = global._kinLocks[tid];
    if (!lock) return;

    const target = String(event.logMessageData?.participant_id || "");
    if (target !== lock.userID) return;

    const newName = event.logMessageData?.nickname || "";
    if (newName === lock.name) return;

    // المطور نفسه غيّر كنيته: تصبح الجديدة هي المحمية
    if (String(event.author || event.senderID || "") === lock.userID && newName) {
      lock.name = newName;
      save(global._kinLocks);
      return;
    }

    scheduleRestore(api, tid);
  }
};

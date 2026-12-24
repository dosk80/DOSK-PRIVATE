/**
 * AZRIEL V1 — /nm v3 — قفل اسم الغروب
 * Copyright © 2025 DOSK
 * ✦ يراقب عبر onEvent ويعيد الاسم فوراً وبصمت عند تغييره
 * ✦ /nm [اسم] — تفعيل القفل
 * ✦ /nm off — إيقاف القفل
 * ✦ /nm time [min] [max] — ضبط التجديد الدوري
 * ✦ /nm status — الحالة
 */
"use strict";
const fs   = require("fs-extra");
const path = require("path");

const DATA = path.join(process.cwd(), "database/data/nmData.json");

function load()  { try { if (fs.existsSync(DATA)) return JSON.parse(fs.readFileSync(DATA, "utf8")); } catch (_) {} return {}; }
function save(d) { fs.ensureDirSync(path.dirname(DATA)); fs.writeFileSync(DATA, JSON.stringify(d, null, 2)); }
function rand(a, b) { return Math.floor(Math.random() * (b - a + 1)) + a; }

function isBotAdmin(id) {
  const cfg = global.GoatBot?.config || {};
  const sid = String(id);
  return [cfg.ownerID, ...(cfg.superAdminBot || []), ...(cfg.adminBot || [])]
    .filter(Boolean).map(String).includes(sid);
}

// ── رسالة نجاح تغيير الاسم ────────────────────────────────────────────────────
function successMsg(oldName, newName) {
  return [
    "『 𝐀𝐙𝐑𝐈𝐄𝐋 𝐒𝐘𝐒𝐓𝐄𝐌 』",
    "",
    "✅ SUCCESS",
    "",
    "✦ تم تغيير اسم المجموعة بنجاح",
    `✦ الاسم السابق : ${oldName || "بدون اسم"}`,
    `✦ الاسم الجديد : ${newName}`,
    "✦ بواسطة : DOSK",
    "✦ الحالة : Updated Successfully",
    "",
    "『 𝐏𝐎𝐖𝐄𝐑𝐄𝐃 𝐁𝐘 𝐃𝐎𝐒𝐊 』"
  ].join("\n");
}

// ── Global state ──────────────────────────────────────────────────────────────
if (!global._nmLocks)     global._nmLocks     = {}; // tid → { active, name, minDelay, maxDelay }
if (!global._nmTimers)    global._nmTimers    = {}; // tid → setTimeout handle
if (!global._nmRestoring) global._nmRestoring = {}; // tid → true (منع التكرار)

// ── استعادة من الملف ──────────────────────────────────────────────────────────
function restoreAll(api) {
  if (global._nmRestored) return;
  global._nmRestored = true;
  const d = load();
  for (const [tid, lock] of Object.entries(d)) {
    if (lock.active && lock.name) {
      global._nmLocks[tid] = lock;
      startTimer(api, tid);
    }
  }
}

// ── التجديد الدوري ────────────────────────────────────────────────────────────
function stopTimer(tid) {
  clearTimeout(global._nmTimers[tid]);
  delete global._nmTimers[tid];
}

function startTimer(api, tid) {
  stopTimer(tid);
  const lock = global._nmLocks[tid];
  if (!lock?.active || !lock?.name) return;

  const ms = rand(lock.minDelay ?? 30, lock.maxDelay ?? 60) * 1000;
  global._nmTimers[tid] = setTimeout(async () => {
    const cur = global._nmLocks[tid];
    if (!cur?.active || !cur?.name) return;
    try { await api.setTitle(cur.name, tid); } catch (_) {}
    startTimer(api, tid);
  }, ms);
}

// ── Module ────────────────────────────────────────────────────────────────────
module.exports = {
  config: {
    name: "nm", aliases: ["namemute", "غلق", "lockname"], version: "3.0", author: "DOSK",
    countDown: 3, role: 2, category: "management",
    description: "قفل اسم الغروب ومنع تغييره",
    guide: {
      en: "{pn} [اسم] — تفعيل القفل\n" +
          "{pn} off — إيقاف القفل\n" +
          "{pn} time [min] [max] — ضبط التجديد الدوري بالثوانٍ\n" +
          "{pn} status — الحالة"
    }
  },

  onStart: async function({ api, event, args, message }) {
    const tid = String(event.threadID);
    restoreAll(api);
    const sub = (args[0] || "").toLowerCase();

    // ── status ────────────────────────────────────────────────────────────────
    if (sub === "status") {
      const lock = global._nmLocks[tid];
      if (!lock?.active) return message.reply("💤 قفل الاسم غير مفعل.");
      return message.reply(
        `🔒 قفل الاسم نشط\n` +
        `📝 الاسم: "${lock.name}"\n` +
        `⏱ تجديد كل: ${lock.minDelay}–${lock.maxDelay}s\n` +
        `👁 يراقب ويعيد الاسم فوراً عند تغييره`
      );
    }

    // ── off ───────────────────────────────────────────────────────────────────
    if (sub === "off" || sub === "فك" || sub === "unm" || sub === "stop") {
      stopTimer(tid);
      if (global._nmLocks[tid]) global._nmLocks[tid].active = false;
      const d = load(); if (d[tid]) { d[tid].active = false; save(d); }
      return message.reply("✅ تم فك قفل اسم الغروب.");
    }

    // ── time [min] [max] ──────────────────────────────────────────────────────
    if (sub === "time") {
      const minDelay = parseInt(args[1]) || 30;
      const maxDelay = Math.max(parseInt(args[2]) || minDelay, minDelay);
      if (!global._nmLocks[tid]) global._nmLocks[tid] = { active: false, name: "", minDelay, maxDelay };
      else { global._nmLocks[tid].minDelay = minDelay; global._nmLocks[tid].maxDelay = maxDelay; }
      const d = load(); if (!d[tid]) d[tid] = {}; d[tid].minDelay = minDelay; d[tid].maxDelay = maxDelay; save(d);
      if (global._nmLocks[tid].active) startTimer(api, tid);
      return message.reply(`✅ تم ضبط وقت التجديد: ${minDelay}–${maxDelay} ثانية`);
    }

    // ── [name] — تفعيل القفل ──────────────────────────────────────────────────
    const name = args.join(" ").trim();
    if (!name) return message.reply("❌ اكتب اسم الغروب.\nمثال: /nm AZRIEL GROUP");

    const existing = global._nmLocks[tid] || {};
    global._nmLocks[tid] = {
      active: true,
      name,
      minDelay: existing.minDelay ?? 30,
      maxDelay: existing.maxDelay ?? 60
    };

    const d = load(); d[tid] = global._nmLocks[tid]; save(d);

    // الاسم الحالي قبل التغيير
    let oldName = "";
    try { oldName = (await api.getThreadInfo(tid))?.threadName || ""; } catch (_) {}

    // تطبيق فوري
    let changed = false;
    try { await api.setTitle(name, tid); changed = true; } catch (_) {}
    startTimer(api, tid);

    if (!changed)
      return message.reply("⚠️ تم تفعيل القفل، لكن تعذر تغيير الاسم الآن. ستتم إعادة المحاولة تلقائياً.");

    message.reply(successMsg(oldName, name));
  },

  // ── onEvent: مراقبة تغييرات اسم الغروب ───────────────────────────────────────
  onEvent: async function({ api, event }) {
    if (event.logMessageType !== "log:thread-name") return;
    const tid  = String(event.threadID);
    const lock = global._nmLocks[tid];
    if (!lock?.active || !lock?.name) return;

    // أدمن البوت مسموح له
    const changer = String(event.author || event.senderID || "");
    if (isBotAdmin(changer)) return;

    // هل الاسم الجديد مختلف؟
    const newName = event.logMessageData?.name || "";
    if (newName === lock.name) return;

    // منع التكرار
    if (global._nmRestoring[tid]) return;
    global._nmRestoring[tid] = true;

    setTimeout(async () => {
      try {
        await api.setTitle(lock.name, tid);   // استعادة صامتة، بدون رسالة
      } catch (_) {}
      delete global._nmRestoring[tid];
    }, 800);
  }
};

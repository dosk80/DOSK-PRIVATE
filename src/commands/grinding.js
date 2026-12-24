/**
 * AZRIEL V1 — /grinding v7
 * ✦ /grinding [threadID] [الرسالة] [المدة مثل 30s] — تشغيل (مثال: /grinding hello 30s)
 *   الرسالة اختيارية: إن لم تكتبها يستعمل REPLY_TEXT (رسالة THE DØSK GAZETTE)
 * ✦ /grinding off [threadID]              — إيقاف يدوي
 * ✦ /grinding groups                       — قائمة مجموعات البوت مع أرقامها ومعرّفاتها
 * ✦ /grinding groups <ID|رقم> [الرسالة] [30s] — تشغيل في تلك المجموعة دون إرسال شيء فيها
 * ✦ /grinding groups <ID|رقم> off          — إيقافه فيها
 * ✦ كل X ثانية: إن وصلت رسالة بشرية جديدة → يظهر "يكتب..." 4 ثوانٍ ثم يرد عليها
 * ✦ 16 دقيقة بلا رسالة بشرية → رسالة ختامية ثم مغادرة المجموعة
 *
 * لا يحتاج توكن هنا: الدخول يتم بالكوكيز من لوحة التحكم، والمكتبة هي Azriel-fca (انظر Azriel.js).
 */
"use strict";
const fs   = require("fs-extra");
const path = require("path");

// ══════════════ الإعدادات (عدّلها هنا) ══════════════
const REPLY_TEXT   = String.raw`☣️⃟ 𝗧𝗛𝗘 𝗗Ø𝗦𝗞 𝗚𝗔𝗭𝗘𝗧𝗧𝗘 ☢️⃟
㷭 𝗗Ø𝗦𝗞 𝚾 𝗚Ø𝗗 𝗢𝗙 𝗛𝗘𝗟𝗟 㷭

- 𝜣⃢⃫̶𝐃Ø𝐒𝐊 𛀧 -

﹫𝗗Ø𝗦𝗞 𝐗 𝗚Ø𝗗 𝗢𝗙 𝗛𝗘𝗟𝗟 ☣️

﹟𝗗៹࣪. َ ᳸☣️᳭' 𑩜 ⃢יּ ☢️﹟𝗞 ៹࣪. َ 🪽'
﹟𝗗៹࣪. َ ᳸☢️᳭' 𑩜 ⃢יּ ⚡﹟𝗞 ៹࣪. َ ᳸☣️᳭'
﹟𝗗៹࣪. َ ᳸☣️᳭' 𑩜 ⃢יּ 🔥﹟𝗞 ៹࣪. َ ᳸☢️᳭'
﹟𝗗៹࣪. َ ᳸☢️᳭' 𑩜 ⃢יּ 🪽﹟𝗞 ៹࣪. َ ᳸☣️᳭'
﹟𝗗៹࣪. َ ᳸☣️᳭' 𑩜 ⃢יּ ⚔️﹟𝗞 ៹࣪. َ ᳸☢️᳭'
﹟𝗗៹࣪. َ ᳸☣️᳭' 𑩜 ⃢יּ ☢️﹟𝗞 ៹࣪. َ ᳸🪽'
﹟𝗗៹࣪. َ ᳸☢️᳭' 𑩜 ⃢יּ ⚡﹟𝗞 ៹࣪. َ ᳸☣️᳭'
﹟𝗗៹࣪. َ ᳸☣️᳭' 𑩜 ⃢יּ 🔥﹟𝗞 ៹࣪. َ ᳸☢️᳭
﹟𝗗៹࣪. َ ᳸☣️᳭' 𑩜 ⃢יּ ☢️﹟𝗞 ៹࣪. َ 🪽'
﹟𝗗៹࣪. َ ᳸☢️᳭' 𑩜 ⃢יּ ⚡﹟𝗞 ៹࣪. َ ᳸☣️᳭'
﹟𝗗៹࣪. َ ᳸☣️᳭' 𑩜 ⃢יּ 🔥﹟𝗞 ៹࣪. َ ᳸☢️᳭'
﹟𝗗៹࣪. َ ᳸☢️᳭' 𑩜 ⃢יּ 🪽﹟𝗞 ៹࣪. َ ᳸☣️᳭'
﹟𝗗៹࣪. َ ᳸☣️᳭' 𑩜 ⃢יּ ⚔️﹟𝗞 ៹࣪. َ ᳸☢️᳭'
﹟𝗗៹࣪. َ ᳸☣️᳭' 𑩜 ⃢יּ ☢️﹟𝗞 ៹࣪. َ ᳸🪽'
﹟𝗗៹࣪. َ ᳸☢️᳭' 𑩜 ⃢יּ ⚡﹟𝗞 ៹࣪. َ ᳸☣️᳭'
﹟𝗗៹࣪. َ ᳸☣️᳭' 𑩜 ⃢יּ 🔥﹟𝗞 ៹࣪. َ ᳸☢️᳭
- ⋮≬ 𝄞 𝗗𝗢𝗦𝗞♕𝗗𝗢𝗦𝗞 𒀗 𖠆❉҉ ⋆ ࣪ 𝕶𝗜𝗡𝗚 𝕺𝗙 𝗛𝗘𝗟𝗟

❞ 𝐃  𝐎  𝐒  𝐊 ፡ 𓉚𖠆𓉛
➣ 𝆺𝅥⃝𝗗Ø𝗦𝗞 ۬༐ 𝗚Ø𝗗 𝗢𝗙 𝗛𝗘𝗟𝗟 𒁂
𝆺𝅥⃝𝗗𝗢𝗦𝗞 ۬༐ 𝗗Ø𝗦𝗞 🪽𒁂
⏤͟͟͞͞⚡ 𝗧𝗛𝗘 𝗥𝗘𝗧𝗨𝗥𝗡 𝗢𝗙

𝗧𝗛𝗘 𝗛𝗘𝗟𝗟 𝗞𝗜𝗡𝗚 ─⃝͎̽𝗗𖠄˖𝗢ꜯ̶̷̸͜͡𝗦ɨ⃟⃫𝗞𝆺𝅥⃝✬ ⋮ ➣ ‖ 🚱 ‖〔 𐨿𒀗`;
const CLOSING_TEXT = "هروب ام.ك فارق 15 دقيقة ظاهر امام الجميع يا ڪُِٰٰٖٖﮯٰﮯٖﮯٰ░🧿⃟ـ‹<🔱>𝑲>";   // الرسالة الختامية قبل المغادرة
const DEFAULT_SEC  = 30;            // الفاصل الافتراضي بين الفحوص
const MIN_SEC      = 30;            // لا يقبل أقل من هذا
const TYPING_MS    = 4000;          // مدة "يكتب..."
const SILENCE_MS   = 16 * 60 * 1000;
// ═══════════════════════════════════════════════════

const DATA = path.join(process.cwd(), "database/data/grindingData.json");
const load = () => { try { return JSON.parse(fs.readFileSync(DATA, "utf8")); } catch (_) { return {}; } };
const save = d  => { fs.ensureDirSync(path.dirname(DATA)); fs.writeFileSync(DATA, JSON.stringify(d, null, 2)); };
const sleep = ms => new Promise(r => setTimeout(r, ms));

// tid → { tickTimer, silenceTimer, latest:{messageID}|null, busy }
if (!global._grindingState) global._grindingState = {};
const S = global._grindingState;
const getApi = () => global.GoatBot?.fcaApi;
const textOf = tid => (load()[tid]?.message || "").trim() || REPLY_TEXT;

function stop(tid) {
  const st = S[tid];
  if (!st) return;
  clearTimeout(st.tickTimer); clearTimeout(st.silenceTimer);
  delete S[tid];
}

// "30s" / "45" / "2m" → ثوانٍ
function parseSeconds(raw) {
  const m = String(raw || "").trim().match(/^(\d+)\s*(s|m)?$/i);
  if (!m) return null;
  return Math.max(MIN_SEC, parseInt(m[1], 10) * (m[2]?.toLowerCase() === "m" ? 60 : 1));
}

// إرسال كرد على رسالة محددة (يرجع للإرسال العادي إن فشل الرد)
function send(api, text, tid, replyTo) {
  const once = (to) => new Promise(resolve => {
    let fin = false;
    const done = err => { if (fin) return; fin = true; if (err) global.log?.error?.("GRINDING", String(err?.error || err?.message || err)); resolve(!err); };
    try {
      const r = to ? api.sendMessage(text, tid, done, to) : api.sendMessage(text, tid, done);
      if (r && typeof r.then === "function") r.then(() => done(), done);
    } catch (e) { done(e); }
  });
  // محاولة الرد على الرسالة، وإن فشلت يُرسل عادياً
  return once(replyTo).then(ok => (ok || !replyTo) ? ok : once(null));
}

async function typing(api, tid, ms) {
  try {
    const stopFn = api.sendTypingIndicator?.(tid, () => {});
    await sleep(ms);
    if (typeof stopFn === "function") stopFn();
  } catch (_) { await sleep(ms); }
}

// ── 16 دقيقة صمت → رسالة ختامية + مغادرة ─────────────────────────────────────
function armSilence(tid) {
  const st = S[tid]; if (!st) return;
  clearTimeout(st.silenceTimer);
  st.silenceTimer = setTimeout(async () => {
    if (S[tid] !== st) return;
    stop(tid);
    const d = load(); if (d[tid]) { d[tid].active = false; save(d); }
    const api = getApi(); if (!api) return;
    await send(api, CLOSING_TEXT, tid);
    await sleep(2000);
    try { await api.removeUserFromGroup(global.GoatBot.botID, tid); } catch (_) {}
  }, SILENCE_MS);
}

// ── الفحص الدوري: رد واحد على أحدث رسالة بشرية جديدة ──────────────────────────
function tick(tid, sec) {
  const st = S[tid]; if (!st) return;
  st.tickTimer = setTimeout(async () => {
    if (S[tid] !== st) return;
    const target = st.latest;
    const api = getApi();
    if (target && api && !st.busy) {
      st.latest = null;          // نرد مرة واحدة على كل رسالة
      st.busy = true;
      try {
        await typing(api, tid, TYPING_MS);
        const ok = await send(api, textOf(tid), tid, target.messageID);
        if (!ok) global.log?.error?.("GRINDING", "فشل الإرسال");
      } finally { st.busy = false; }
    }
    if (S[tid] === st) tick(tid, sec);
  }, sec * 1000);
}

function start(tid, sec) {
  stop(tid);
  S[tid] = { tickTimer: null, silenceTimer: null, latest: null, busy: false };
  armSilence(tid);
  tick(tid, sec);
}

// ── مراقبة الرسائل البشرية (تُسجَّل مرة واحدة) ──────────────────────────────────
global._grindingOnMessage = ({ threadID, messageID, body }) => {
  const st = S[String(threadID)];
  if (!st) return;
  const prefix = global.GoatBot?.config?.prefix;
  if (prefix && String(body || "").trimStart().startsWith(prefix)) return;   // أوامر البوت ليست رسائل
  st.latest = { messageID };
  armSilence(String(threadID));
};
if (!global._msgListeners) global._msgListeners = [];
if (!global._grindingListenerRegistered) {
  global._grindingListenerRegistered = true;
  global._msgListeners.push(info => global._grindingOnMessage?.(info));
}

// ── استعادة المحادثات المفعلة بعد إعادة التشغيل ────────────────────────────────
clearInterval(global._grindingRestoreTimer);
global._grindingRestoreTimer = setInterval(() => {
  if (!getApi()) return;
  clearInterval(global._grindingRestoreTimer);
  for (const [tid, d] of Object.entries(load()))
    if (d.active && !S[tid]) start(tid, d.seconds || DEFAULT_SEC);
}, 5000);
global._grindingRestoreTimer.unref?.();

// ── قائمة المجموعات ────────────────────────────────────────────────────────────
function fetchThreads(api) {
  return new Promise(resolve => {
    let done = false;
    const fin = v => { if (!done) { done = true; clearTimeout(t); resolve(v); } };
    const t = setTimeout(() => fin(null), 10000);
    try {
      const r = api.getThreadList(50, null, ["INBOX"], (err, l) => fin(err || !Array.isArray(l) ? null : l));
      if (r && typeof r.then === "function") r.then(l => fin(Array.isArray(l) ? l : null), () => fin(null));
    } catch (_) { fin(null); }
  });
}

async function groupList(api) {
  const raw = await fetchThreads(api);
  const out = [], seen = new Set();
  for (const t of raw || []) {
    if (!t?.isGroup) continue;
    seen.add(String(t.threadID));
    out.push({ id: String(t.threadID), name: t.name || t.threadName || "No name" });
  }
  for (const id of Object.keys(load())) if (!seen.has(id)) out.push({ id, name: "-" });   // محفوظة لم تظهر
  return out;
}

if (!global._grindingPick) global._grindingPick = {};
if (!global._groupListMsgs) global._groupListMsgs = {};   // messageID لرسالة القائمة → القائمة

// يرسل القائمة ويربطها برقم رسالتها، فيكفي الرد عليها لاختيار رقم
async function sendList(message, text, list) {
  const info = await new Promise(resolve => {
    try {
      const r = message.reply(text, (err, i) => resolve(err ? null : i));
      if (r && typeof r.then === "function") r.then(i => resolve(i), () => resolve(null));
    } catch (_) { resolve(null); }
  });
  if (info?.messageID) {
    const maps = global._groupListMsgs, now = Date.now();
    for (const k of Object.keys(maps)) if (now - maps[k].ts > 3600000) delete maps[k];
    maps[info.messageID] = { list, ts: now };
  }
}

// القائمة المقصودة: الرسالة التي رددت عليها، وإلا آخر قائمة لك
function pickList(event) {
  const m = global._groupListMsgs[event.messageReply?.messageID];
  if (m) return m.list;
  const e = global._grindingPick[String(event.senderID)];
  return e && Date.now() - e.ts < 600000 ? e.list : null;
}

// ── الأمر ──────────────────────────────────────────────────────────────────────
module.exports = {
  config: {
    name: "grinding", aliases: ["grind"], version: "7.0", author: "دوسك",
    countDown: 3, role: 2, category: "management",
    description: "رد تلقائي على أحدث رسالة بشرية كل مدة محددة",
    guide: { en: "{pn} [threadID] [الرسالة] [30s] — تشغيل\n{pn} off [threadID] — إيقاف\n{pn} groups — قائمة المجموعات\n{pn} groups ID [الرسالة] [30s] — تشغيل في مجموعة" }
  },

  onStart: async function({ api, event, args, message }) {
    const isId = a => /^\d{8,30}$/.test(a || "");

    // ── groups: عرض المجموعات، أو تشغيل في مجموعة مختارة ────────────────────────
    if (["groups", "grops", "group", "g"].includes((args[0] || "").toLowerCase())) {
      const me   = String(event.senderID);
      const pick = args[1];
      const data = load();

      if (!pick) {
        const list = await groupList(api);
        if (!list.length) return message.reply("No groups found.");
        global._grindingPick[me] = { list, ts: Date.now() };
        const shown = list.slice(0, 40);
        const lines = ["Bot groups:", ""];
        shown.forEach((g, i) => {
          lines.push(`Group ${g.name}  ${i + 1}  ${S[g.id] ? "[ON]" : "[OFF]"}\n    ID: ${g.id}`);
        });
        lines.push("", "Reply to this message with:", "grinding groups NUMBER message 30s", "grinding groups NUMBER off");
        return sendList(message, lines.join("\n"), shown);
      }

      // المجموعة: معرّف مباشر، أو رقم من آخر قائمة
      let tid = null, name = "";
      if (isId(pick)) tid = pick;
      else if (/^\d{1,3}$/.test(pick)) {
        const g = pickList(event)?.[parseInt(pick, 10) - 1];
        if (!g) return message.reply("Reply to the groups list message (or run  grinding groups  first), or use the ID.");
        tid = g.id; name = g.name;
      } else return message.reply("Use: grinding groups ID message 30s");

      const label = name ? `${name} (${tid})` : tid;
      const tail  = args.slice(2);
      if ((tail[0] || "").toLowerCase() === "off") {
        stop(tid);
        if (data[tid]) { data[tid].active = false; save(data); }
        return message.reply(`Grinding OFF — ${label}`);
      }

      const last   = tail[tail.length - 1];
      const hasDur = tail.length > 0 && /^\d+\s*[sm]$/i.test(last);
      const sec    = hasDur ? parseSeconds(tail.pop()) : (data[tid]?.seconds || DEFAULT_SEC);
      const text   = tail.join(" ").trim();

      data[tid] = { active: true, seconds: sec, message: text || "" };
      save(data);
      start(tid, sec);
      // التأكيد هنا فقط، ولا يُرسل شيء في المجموعة المستهدفة
      return message.reply(`Grinding ON — ${label}\nالرسالة: ${text || "(الافتراضية — THE DØSK GAZETTE)"}\nكل ${sec}s`);
    }
    const off  = (args[0] || "").toLowerCase() === "off";
    const rest = off ? args.slice(1) : args;

    const tid = String(isId(rest[0]) ? rest[0] : event.threadID);
    const d   = load();

    if (off) {
      stop(tid);
      if (d[tid]) { d[tid].active = false; save(d); }
      return message.reply(`Grinding OFF — ${tid}`);
    }

    // [threadID] [الرسالة ...] [المدة]
    const words = isId(rest[0]) ? rest.slice(1) : rest.slice();
    const last  = words[words.length - 1];
    const hasDur = words.length > 0 && parseSeconds(last) !== null && /^\d+\s*[sm]$/i.test(last);
    const sec   = hasDur ? parseSeconds(words.pop()) : (d[tid]?.seconds || DEFAULT_SEC);
    const text  = words.join(" ").trim();

    d[tid] = { active: true, seconds: sec, message: text || "" };
    save(d);
    start(tid, sec);
    return message.reply(`Grinding ON — ${tid}\nالرسالة: ${text || "(الافتراضية — THE DØSK GAZETTE)"}\nكل ${sec}s | typing ${TYPING_MS / 1000}s | خروج بعد 16 دقيقة صمت`);
  }
};

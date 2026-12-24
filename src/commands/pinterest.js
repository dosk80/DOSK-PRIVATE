/**
 * AZRIEL V1 — /pinterest — البحث عن صور من بنترست
 * Copyright © 2025 DOSK
 */
"use strict";
const fs   = require("fs");
const os   = require("os");
const path = require("path");

const BASE          = "https://www.pinterest.com";
const DEFAULT_COUNT = 4;
const MAX_COUNT     = 8;
const MAX_BYTES     = 8 * 1024 * 1024;

const HEADERS = {
  "Accept":                 "application/json",
  "X-Requested-With":       "XMLHttpRequest",
  "X-Pinterest-AppState":   "active",
  "X-Pinterest-Source-Url": "/ideas/",
  "X-Pinterest-PWS-Handler": "www/ideas.js",
  "User-Agent":             "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36"
};

// ── قراءة الطلب: الرقم في الآخر هو عدد الصور ─────────────────────────────────
function parseArgs(args) {
  const parts = [...args];
  let count = DEFAULT_COUNT;
  if (parts.length > 1 && /^\d+$/.test(parts[parts.length - 1])) {
    count = Math.min(Math.max(parseInt(parts.pop(), 10), 1), MAX_COUNT);
  }
  return { query: parts.join(" ").trim(), count };
}

// ── البحث ────────────────────────────────────────────────────────────────────
async function search(query) {
  const data = JSON.stringify({ options: { query, bookmarks: [""] }, context: {} });
  const url  = `${BASE}/resource/BaseSearchResource/get/?data=${encodeURIComponent(data)}`;
  const res  = await fetch(url, { headers: HEADERS, signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw new Error(`بنترست رفض الطلب (HTTP ${res.status})`);

  let json;
  try { json = await res.json(); }
  catch (_) { throw new Error("رد بنترست ليس بالشكل المتوقع"); }

  const results = json?.resource_response?.data?.results;
  if (!Array.isArray(results)) throw new Error("رد بنترست ليس بالشكل المتوقع");

  const links = results
    .filter(r => r && r.type !== "story")
    .map(r => r.images?.["736x"]?.url || r.images?.orig?.url)
    .filter(u => typeof u === "string" && /^https:\/\/[a-z0-9.-]+\.pinimg\.com\//i.test(u));

  return [...new Set(links)];
}

function shuffle(list) {
  for (let i = list.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [list[i], list[j]] = [list[j], list[i]];
  }
  return list;
}

// ── تنزيل صورة إلى ملف مؤقت ──────────────────────────────────────────────────
async function download(url, index) {
  const res = await fetch(url, { signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  if (!(res.headers.get("content-type") || "").startsWith("image/")) throw new Error("ليس صورة");
  const buf = Buffer.from(await res.arrayBuffer());
  if (!buf.length || buf.length > MAX_BYTES) throw new Error("حجم غير مناسب");

  const ext  = (url.split("?")[0].match(/\.(jpe?g|png|gif|webp)$/i)?.[1] || "jpg").toLowerCase();
  const file = path.join(os.tmpdir(), `azriel_pin_${Date.now()}_${index}_${Math.random().toString(36).slice(2, 7)}.${ext}`);
  await fs.promises.writeFile(file, buf);
  return file;
}

// يجرب روابط إضافية إذا فشل بعضها
async function downloadMany(links, count) {
  const files = [];
  for (let i = 0; i < links.length && files.length < count; ) {
    const batch = links.slice(i, i + (count - files.length));
    const done  = await Promise.allSettled(batch.map((u, k) => download(u, i + k)));
    done.forEach(d => { if (d.status === "fulfilled") files.push(d.value); });
    i += batch.length;
  }
  return files;
}

function cleanup(files) {
  const timer = setTimeout(() => files.forEach(f => fs.unlink(f, () => {})), 60000);
  timer.unref?.();
}

module.exports = {
  config: {
    name: "pinterest", aliases: ["pin", "بنترست"], version: "1.0", author: "DOSK",
    countDown: 10, role: 2, category: "media",
    description: "البحث عن صور من بنترست",
    guide: { en: "{pn} [كلمة البحث] [العدد 1-8]" }
  },

  onStart: async function({ event, args, message, prefix }) {
    const { query, count } = parseArgs(args);
    const p = prefix || "/";

    if (!query) {
      return message.reply(
        "『 𝐀𝐙𝐑𝐈𝐄𝐋 𝐒𝐘𝐒𝐓𝐄𝐌 』\n\n" +
        "✦ طريقة الاستعمال :\n" +
        `${p}pin قطط\n` +
        `${p}pin naruto wallpaper 6\n\n` +
        `✦ العدد من 1 إلى ${MAX_COUNT}`
      );
    }

    message.react?.("🔎", event.messageID);
    let files = [];
    try {
      const links = await search(query);
      if (!links.length) return message.reply(`❌ لم أجد صوراً لـ: ${query}`);

      // اختيار عشوائي من أول النتائج حتى لا تتكرر نفس الصور
      files = await downloadMany(shuffle(links.slice(0, 25)), count);
      if (!files.length) return message.reply("❌ وجدت نتائج لكن تعذر تنزيل الصور.");

      await message.reply({
        body:
          "『 𝐀𝐙𝐑𝐈𝐄𝐋 𝐏𝐈𝐍𝐓𝐄𝐑𝐄𝐒𝐓 』\n\n" +
          `✦ البحث : ${query}\n` +
          `✦ عدد الصور : ${files.length}\n\n` +
          "『 𝐏𝐎𝐖𝐄𝐑𝐄𝐃 𝐁𝐘 𝐃𝐎𝐒𝐊 』",
        attachment: files.map(f => fs.createReadStream(f))
      });
      message.react?.("✅", event.messageID);
    } catch (e) {
      global.log?.error?.("PINTEREST", e.message);
      message.react?.("❌", event.messageID);
      return message.reply(`❌ تعذر البحث: ${e.message}`);
    } finally {
      if (files.length) cleanup(files);
    }
  }
};

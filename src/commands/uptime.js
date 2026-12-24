/**
 * AZRIEL V1 — /uptime — صورة حالة البوت مع القيم الحقيقية
 * Copyright © 2025 DOSK
 */
"use strict";
const fs   = require("fs");
const os   = require("os");
const path = require("path");
const zlib = require("zlib");

const ASSETS = path.join(__dirname, "uptime_assets");

// ── قراءة وكتابة PNG (RGB) بدون مكتبات خارجية ─────────────────────────────────
function readPNG(buf) {
  let pos = 8, width = 0, height = 0;
  const data = [];
  while (pos < buf.length) {
    const len  = buf.readUInt32BE(pos);
    const type = buf.toString("ascii", pos + 4, pos + 8);
    const body = buf.subarray(pos + 8, pos + 8 + len);
    if (type === "IHDR") {
      width = body.readUInt32BE(0); height = body.readUInt32BE(4);
      if (body[8] !== 8 || body[9] !== 2 || body[12] !== 0) throw new Error("صيغة الخلفية غير مدعومة");
    }
    if (type === "IDAT") data.push(body);
    pos += len + 12;
  }
  const raw = zlib.inflateSync(Buffer.concat(data));
  const stride = width * 3;
  const px = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const src = y * (stride + 1) + 1, row = y * stride;
    for (let x = 0; x < stride; x++) {
      const a = x >= 3 ? px[row + x - 3] : 0;
      const b = y ? px[row + x - stride] : 0;
      const c = x >= 3 && y ? px[row + x - stride - 3] : 0;
      let v = raw[src + x];
      if (filter === 1) v += a;
      else if (filter === 2) v += b;
      else if (filter === 3) v += (a + b) >> 1;
      else if (filter === 4) {
        const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
        v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      px[row + x] = v & 255;
    }
  }
  return { width, height, px };
}

const CRC = Array.from({ length: 256 }, (_, n) => {
  for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
  return n >>> 0;
});
function chunk(type, body) {
  const out = Buffer.alloc(body.length + 12);
  out.writeUInt32BE(body.length, 0);
  out.write(type, 4, "ascii");
  body.copy(out, 8);
  let c = 0xffffffff;
  for (let i = 4; i < body.length + 8; i++) c = CRC[(c ^ out[i]) & 255] ^ (c >>> 8);
  out.writeUInt32BE((c ^ 0xffffffff) >>> 0, body.length + 8);
  return out;
}
function writePNG({ width, height, px }) {
  const stride = width * 3;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    const o = y * (stride + 1);
    raw[o] = 2; // filter: Up
    for (let x = 0; x < stride; x++)
      raw[o + 1 + x] = (px[y * stride + x] - (y ? px[(y - 1) * stride + x] : 0)) & 255;
  }
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0); head.writeUInt32BE(height, 4);
  head[8] = 8; head[9] = 2;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", head), chunk("IDAT", zlib.deflateSync(raw, { level: 6 })), chunk("IEND", Buffer.alloc(0))
  ]);
}

// ── الكتابة على الصورة ────────────────────────────────────────────────────────
let _cache = null;
function loadAssets() {
  if (!_cache) _cache = {
    bg:    readPNG(fs.readFileSync(path.join(ASSETS, "bg.png"))),
    fonts: JSON.parse(fs.readFileSync(path.join(ASSETS, "font.json"), "utf8"))
  };
  return _cache;
}
const textWidth = (font, text, gap) => [...text].reduce((w, ch) => w + (font.g[ch] || font.g[" "]).a + gap, 0);

// x = بداية النص، y = خط الأساس
function drawText(img, font, text, x, y, color, gap = 0) {
  for (const ch of text) {
    const g = font.g[ch] || font.g[" "];
    const alpha = g.bits || (g.bits = zlib.inflateSync(Buffer.from(g.d, "base64")));
    for (let j = 0; j < font.h; j++) {
      for (let i = 0; i < g.w; i++) {
        const a = alpha[j * g.w + i];
        const X = x + i - 4, Y = y - font.asc + j;
        if (!a || X < 0 || Y < 0 || X >= img.width || Y >= img.height) continue;
        const o = (Y * img.width + X) * 3;
        for (let k = 0; k < 3; k++) img.px[o + k] = Math.round((img.px[o + k] * (255 - a) + color[k] * a) / 255);
      }
    }
    x += g.a + gap;
  }
}

const WHITE  = [244, 244, 242];
const YELLOW = [255, 220, 30];

// أطول صيغة تتسع داخل خانة وقت التشغيل
function imageUptime(font, ms) {
  const s = Math.floor(ms / 1000);
  const d = Math.floor(s / 86400), h = Math.floor(s % 86400 / 3600);
  const m = Math.floor(s % 3600 / 60), sec = s % 60;
  const word = (n, w) => `${n} ${w}${n === 1 ? "" : "S"}`;
  const options = d ? [`${word(d, "DAY")} ${word(h, "HOUR")} ${m} MIN`, `${d}D ${h}H ${m}M`]
    : h ? [`${word(h, "HOUR")} ${m} MIN`]
    : m ? [`${word(m, "MINUTE")} ${sec} SEC`, `${m} MIN ${sec} SEC`]
    : [word(sec, "SECOND")];
  return options.find(t => textWidth(font, t, 1) <= 500) || options[options.length - 1];
}

function renderCard(info) {
  const { bg, fonts } = loadAssets();
  const img = { width: bg.width, height: bg.height, px: Buffer.from(bg.px) };
  const show = v => (v === undefined || v === null ? "-" : String(v));

  drawText(img, fonts.big, imageUptime(fonts.big, info.uptime), 949, 436, YELLOW, 1);
  drawText(img, fonts.num, show(info.messages), 172, 616, WHITE);
  drawText(img, fonts.num, show(info.commands), 723, 616, WHITE);
  drawText(img, fonts.num, show(info.users),    1266, 616, WHITE);
  drawText(img, fonts.num, show(info.groups),   175, 774, WHITE);
  drawText(img, fonts.label, "PING MS",         727, 714, WHITE);
  drawText(img, fonts.num, show(info.ping),     727, 774, WHITE);
  drawText(img, fonts.num, show(info.memory),   1268, 776, WHITE);
  drawText(img, fonts.small, `NODE ${process.version.toUpperCase()}  /  ${process.platform.toUpperCase()}`, 136, 896, WHITE, 1);
  drawText(img, fonts.small, new Date().toISOString().slice(0, 19).replace("T", " ") + " UTC", 1216, 896, WHITE);
  return writePNG(img);
}

// ── النص العربي ───────────────────────────────────────────────────────────────
// صيغة العدد بالعربية: يوم، يومين، 5 أيام، 32 دقيقة
function unit(n, one, two, many) {
  if (n === 1) return one;
  if (n === 2) return two;
  return n >= 3 && n <= 10 ? `${n} ${many}` : `${n} ${one}`;
}
function formatUptime(ms) {
  const s = Math.floor(ms / 1000);
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  const parts = [];
  if (d) parts.push(unit(d, "يوم", "يومين", "أيام"));
  if (h) parts.push(unit(h, "ساعة", "ساعتين", "ساعات"));
  if (m) parts.push(unit(m, "دقيقة", "دقيقتين", "دقائق"));
  if (!parts.length) parts.push(unit(s, "ثانية", "ثانيتين", "ثوان"));
  return parts.join(" و ");
}

// إحصائيات لوحة التحكم (تظهر "-" إذا لم تتوفر)
function readStats() {
  try { return require("../dashboard/server").getStats() || {}; } catch (_) { return {}; }
}

module.exports = {
  config: {
    name: "uptime", aliases: ["up","ping","وقت"], version: "3.0", author: "DOSK",
    countDown: 5, role: 2, category: "info",
    description: "صورة حالة البوت مع وقت التشغيل",
    guide: { en: "{pn} — عرض الحالة" }
  },

  onStart: async function({ api, event, message }) {
    // وقت تشغيل البوت، وإذا لم يكن مسجلاً يُحسب من عمر العملية نفسها
    const start  = global.GoatBot?.startTime || Date.now() - process.uptime() * 1000;
    const uptime = Date.now() - start;
    // الوقت المنقضي منذ إرسال الأمر
    const ping   = Math.max(0, Date.now() - (Number(event.timestamp) || Date.now()));

    const text = [
      `『 𝐀𝐙𝐑𝐈𝐄𝐋 𝐒𝐘𝐒𝐓𝐄𝐌 』`,
      ``,
      `✦ اسم البوت : AZRIEL`,
      `✦ المطور : DOSK`,
      `✦ الحالة : متصل 🟢`,
      `✦ مدة التشغيل : ${formatUptime(uptime)}`,
      `✦ وقت الاستجابة : ${ping}ms`,
      `✦ الإصدار : 1.0.0`,
      `✦ النظام : Messenger Bot`,
      ``,
      `『 𝐀𝐙𝐑𝐈𝐄𝐋 𝐈𝐒 𝐎𝐍𝐋𝐈𝐍𝐄 』`,
      `『 𝐏𝐎𝐖𝐄𝐑𝐄𝐃 𝐁𝐘 𝐃𝐎𝐒𝐊 』`
    ].join("\n");

    const file = path.join(os.tmpdir(), `azriel_uptime_${Date.now()}.png`);
    try {
      const stats = readStats();
      fs.writeFileSync(file, renderCard({
        uptime, ping,
        messages: stats.totalMessages, commands: stats.totalCommands,
        users: stats.activeUsers, groups: stats.activeThreads,
        memory: (process.memoryUsage().rss / 1048576).toFixed(1)
      }));
      await message.reply({ body: text, attachment: fs.createReadStream(file) });
    } catch (e) {
      // إذا تعذرت الصورة يصل النص وحده
      global.log?.warn?.("UPTIME", e.message);
      await api.sendMessage(text, event.threadID);
    } finally {
      // مهلة حتى ينتهي رفع الصورة قبل حذفها
      setTimeout(() => fs.unlink(file, () => {}), 60000).unref();
    }
  }
};

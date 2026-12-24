"use strict";
/**
 * zaoUtils - foundation helpers ported from Zao 2.5 (ZAO-ENGINE/utils.js and
 * main.js) for AZRIEL V1. Only the helpers the security stack actually uses
 * live here.
 */

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

function sha256(text) {
  return crypto.createHash("sha256").update(String(text ?? "")).digest("hex");
}

// Fingerprint cookie environment values without storing the credentials.
function envFingerprint(primary, alt) {
  return sha256(String(primary || "") + "\0" + String(alt || ""));
}

// Atomic JSON write: temp file in the same directory, optional .bak rotation,
// then rename over the target. A crash mid-write cannot truncate the state.
function atomicWriteJson(filePath, data, opts = {}) {
  const mode = opts.mode ?? 0o600;
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });

  if (opts.backup !== false && fs.existsSync(filePath)) {
    try {
      fs.copyFileSync(filePath, filePath + ".bak");
    } catch (_) {
      /* best effort */
    }
  }

  const tmpPath = path.join(dir, `${path.basename(filePath)}.${process.pid}.${Date.now()}.tmp`);
  try {
    fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), { encoding: "utf8", mode });
    fs.renameSync(tmpPath, filePath);
    try {
      fs.chmodSync(filePath, mode);
    } catch (_) {
      /* best effort on platforms that support it */
    }
    return true;
  } finally {
    if (fs.existsSync(tmpPath)) {
      try {
        fs.unlinkSync(tmpPath);
      } catch (_) {
        /* best effort */
      }
    }
  }
}

async function withTimeout(promise, ms, label = "operation") {
  let timer;
  try {
    return await Promise.race([
      Promise.resolve(promise),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
        timer.unref?.();
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function jitter(baseMs, pct = 0.2) {
  const base = Number(baseMs) || 0;
  const spread = Math.max(0, Math.min(1, Number(pct))) * base;
  return Math.round(base - spread + Math.random() * spread * 2);
}

function isSleepHour(date, start, end, timeZone) {
  try {
    const d = date instanceof Date ? date : new Date(date);
    const s = Number.isFinite(Number(start)) ? Number(start) : 1;
    const e = Number.isFinite(Number(end)) ? Number(end) : 7;
    const hourRaw = new Intl.DateTimeFormat("en-US", {
      timeZone: timeZone || "Africa/Cairo",
      hour: "numeric",
      hour12: false,
    }).format(d);
    const hour = Number(hourRaw === "24" ? 0 : hourRaw);
    if (!Number.isFinite(hour)) return false;
    return s < e ? hour >= s && hour < e : hour >= s || hour < e;
  } catch (_) {
    return false;
  }
}

module.exports = {
  sha256,
  envFingerprint,
  atomicWriteJson,
  withTimeout,
  jitter,
  isSleepHour,
};

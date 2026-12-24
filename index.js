
/**
 * AZRIEL V1 — Watchdog (مراقب العملية)
 * Copyright © 2025 DOSK — All rights reserved
 */
"use strict";

const { spawn, spawnSync } = require("child_process");
const fs        = require("fs");
const path      = require("path");
const os        = require("os");

const VERSION           = "1.0.0";
const MAX_RESTARTS      = 25;
const BASE_DELAY_MS     = 3000;
const MAX_DELAY_MS      = 5 * 60 * 1000;
const BACKOFF_MULT      = 1.8;
const RESET_STABLE_MS   = 10 * 60 * 1000;

let restarts     = 0;
let currentDelay = BASE_DELAY_MS;
let child        = null;
let stableTimer  = null;

// ── الألوان ───────────────────────────────────────────────────────────────────
const c = {
  reset: "\x1b[0m", bold: "\x1b[1m", dim: "\x1b[2m",
  red: "\x1b[31m", green: "\x1b[32m", yellow: "\x1b[33m",
  cyan: "\x1b[36m", white: "\x1b[97m", darkRed: "\x1b[38;5;124m"
};

const LOGO = [
  " █████╗ ███████╗██████╗ ██╗███████╗██╗     ",
  "██╔══██╗╚══███╔╝██╔══██╗██║██╔════╝██║     ",
  "███████║  ███╔╝ ██████╔╝██║█████╗  ██║     ",
  "██╔══██║ ███╔╝  ██╔══██╗██║██╔══╝  ██║     ",
  "██║  ██║███████╗██║  ██║██║███████╗███████╗",
  "╚═╝  ╚═╝╚══════╝╚═╝  ╚═╝╚═╝╚══════╝╚══════╝"
];

const LINE = c.darkRed + "━".repeat(46) + c.reset;

function banner() {
  if (process.stdout.isTTY) console.clear();
  console.log("\n" + LINE);
  LOGO.forEach((l, i) => console.log("  " + (i < 3 ? c.red : c.darkRed) + c.bold + l + c.reset));
  console.log(`${c.white}${c.bold}          『 AZRIEL SYSTEM 』${c.reset}`);
  console.log(LINE);
  const rows = [
    ["Bot",       "AZRIEL"],
    ["Developer", "DOSK"],
    ["Version",   VERSION],
    ["Platform",  "Messenger Bot"],
    ["Node.js",   process.version],
    ["System",    `${os.platform()} ${os.arch()}`],
    ["RAM",       `${(os.totalmem() / 1073741824).toFixed(2)} GB`]
  ];
  rows.forEach(([k, v]) =>
    console.log(`  ${c.red}✦${c.reset} ${k.padEnd(10)} ${c.dim}:${c.reset} ${c.white}${v}${c.reset}`));
  console.log(LINE);
  console.log(`${c.white}${c.bold}         『 POWERED BY DOSK 』${c.reset}`);
  console.log(LINE + "\n");
}

// ── المراقب ───────────────────────────────────────────────────────────────────
const ts = () => new Date().toTimeString().slice(0, 8);
const log = (msg) => console.log(`${c.dim}${ts()}${c.reset} ${c.red}[AZRIEL WATCHDOG]${c.reset} ${msg}`);

function start() {
  if (restarts >= MAX_RESTARTS) {
    log(`وصل لأقصى إعادات التشغيل (${MAX_RESTARTS}). توقف.`);
    process.exit(1);
  }

  restarts++;
  log(`تشغيل AZRIEL V1... (محاولة ${restarts})`);

  child = spawn(process.execPath, [
    "--max-old-space-size=400",
    "--gc-interval=100",
    "--optimize-for-size",
    path.join(__dirname, "Azriel.js"),
  ], {
    stdio: "inherit",
    env:   { ...process.env, AZRIEL_SUPERVISED: "1" },
  });

  if (stableTimer) clearTimeout(stableTimer);
  stableTimer = setTimeout(() => {
    restarts = 0;
    currentDelay = BASE_DELAY_MS;
    log("البوت مستقر — تم إعادة تعيين العداد");
  }, RESET_STABLE_MS);

  child.on("exit", (code, signal) => {
    if (stableTimer) clearTimeout(stableTimer);
    if (code === 0) {
      log("خروج نظيف — إعادة تشغيل فورية…");
      restarts = 0; currentDelay = BASE_DELAY_MS;
      setTimeout(start, 1000);
      return;
    }
    log(`خرج بكود ${code}/${signal} — إعادة بعد ${Math.round(currentDelay/1000)}s`);
    setTimeout(() => { currentDelay = Math.min(currentDelay * BACKOFF_MULT, MAX_DELAY_MS); start(); }, currentDelay);
  });

  child.on("error", err => {
    log(`خطأ: ${err.message}`);
    setTimeout(start, currentDelay);
  });
}

// ── فحص صياغة ملفات الكود قبل التشغيل ─────────────────────────────────────────
const SKIP_DIRS = new Set(["node_modules", ".git", "android", "app", "attached_assets", "gradle", "screenshots", "data", "database"]);

function listJs(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) { if (!SKIP_DIRS.has(e.name)) listJs(full, out); }
    else if (e.name.endsWith(".js")) out.push(full);
  }
  return out;
}

function checkFiles() {
  try {
    const files = listJs(__dirname);
    let bad = 0;
    for (const file of files) {
      const r = spawnSync(process.execPath, ["--check", file], { encoding: "utf8", timeout: 15000 });
      if (r.status === 0 || !r.stderr) continue;
      bad++;
      const lines = r.stderr.split("\n");
      const where = (lines[0] || file).replace(__dirname + path.sep, "");
      const why   = lines.find(l => /Error:/.test(l)) || "";
      log(`❌ ملف معطوب: ${where}`);
      log(`   السطر: ${(lines[1] || "").trim().slice(0, 160)}`);
      log(`   السبب: ${why.trim()}`);
    }
    log(bad ? `الفحص: ${bad} ملف معطوب من ${files.length}` : `✅ الفحص: ${files.length} ملف بدون أخطاء صياغة`);
  } catch (e) {
    log(`تعذر فحص الملفات: ${e.message}`);
  }
}

process.on("SIGINT",  () => { if (child) child.kill("SIGINT");  process.exit(0); });
process.on("SIGTERM", () => { if (child) child.kill("SIGTERM"); process.exit(0); });
process.on("SIGHUP",  () => { if (child) child.kill("SIGTERM"); });

banner();
checkFiles();
start();

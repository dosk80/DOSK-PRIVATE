/**
 * ╔══════════════════════════════════════════════════════════════════╗
 * ║           AZRIEL V1 — DoskBot Engine (المحرك الرئيسي)            ║
 * ║           Copyright © 2025 DOSK — All rights reserved            ║
 * ║                   Version 2.0 | Engine: AZRIEL                   ║
 * ╚══════════════════════════════════════════════════════════════════╝
 */
"use strict";

// ─── Global Polyfills ──────────────────────────────────────────────────────────
(function polyfill() {
  try { if (!global.ReadableStream) { const s = require("stream/web"); Object.assign(global, { ReadableStream: s.ReadableStream, WritableStream: s.WritableStream, TransformStream: s.TransformStream }); } } catch (_) {}
  try { if (!global.Blob)         global.Blob        = require("buffer").Blob; }   catch (_) {}
  try { if (!global.TextEncoder)  { const { TextEncoder, TextDecoder } = require("util"); Object.assign(global, { TextEncoder, TextDecoder }); } } catch (_) {}
  if (!global.File) {
    global.File = class File extends (global.Blob || Object) {
      constructor(c, n, o = {}) { try { super(c, o); } catch (_) {} this._name = n; this._lm = o.lastModified ?? Date.now(); }
      get name() { return this._name; }
      get lastModified() { return this._lm; }
    };
  }
})();

process.on("unhandledRejection", e => {
  try {
    global._unhandledRejections = global._unhandledRejections || [];
    global._unhandledRejections.push(Date.now());
    if (global._unhandledRejections.length > 200) global._unhandledRejections.shift();
  } catch (_) {}
  try { (global.log?.error || console.error)("AZRIEL", e?.stack || e?.message || String(e)); } catch (_) {}
});
process.on("uncaughtException", e => {
  try { (global.log?.error || console.error)("AZRIEL", e?.stack || e?.message || String(e)); } catch (_) {}
  try { require("./src/protection/crashFingerprinter").recordCrash(e, { source: "uncaughtException" }); } catch (_) {}
  // A wedged process must die so the watchdog can restart it cleanly.
  try { setTimeout(() => process.exit(1), 500); } catch (_) { process.exit(1); }
});

const fs       = require("fs-extra");
const path     = require("path");
const chalk    = require("chalk");
const gradient = require("gradient-string");
const moment   = require("moment-timezone");

const DoskFCA                   = require("./Azriel-fca");
const { initGlobals }             = require("./src/engine/core");
const { loadCommands }            = require("./src/engine/loader");
const handlerEvents               = require("./src/engine/handlerEvents");
const { startDashboard, getIO, interceptLogs } = require("./src/dashboard/server");
const { initDB }                  = require("./src/utils/database");
const { startPoller, stopPoller } = require("./src/utils/customPoller");
const { normalizeProtectionConfig }             = require("./src/utils/configNormalize");
const { install: installLogFilter }             = require("./src/protection/logFilter");
const { acquire: acquireInstanceLock }          = require("./src/protection/instanceLock");
const sessionHold                              = require("./src/protection/sessionHold");
const { createSessionGuard }                    = require("./src/protection/sessionGuard");
const { install: installWatchdog }              = require("./src/protection/watchdog");
const { classifyFailure }                       = require("./src/protection/resilience");
const { startPresencePulse }                    = require("./src/protection/naturalPresence");
const { startUARotation }                       = require("./src/protection/antiDetection");
const { createSessionRefresher }                = require("./src/protection/sessionRefresher");
const { isSleepHour }                           = require("./src/utils/zaoUtils");
const { toStopFn }                              = require("./src/utils/listenerHandle");

global._unhandledRejections = global._unhandledRejections || [];

const ROOT         = __dirname;
const CONFIG_PATH  = path.join(ROOT, "config.json");
const ACCOUNT_PATH = path.join(ROOT, "account.txt");
const CMDS_DIR     = path.join(ROOT, "src/commands");
const PORT         = parseInt(process.env.PORT || process.env.DASHBOARD_PORT || "5000", 10);

const HOLD_PATH = path.join(ROOT, "data", "session-hold.json");
const _listenerState = { startedAt: Date.now(), lastEventAt: Date.now(), connected: false };
const _restartTimes = [];
let _instanceLock = null;

const isHeld = () => {
  try { return sessionHold.readHold(HOLD_PATH).active; } catch (_) { return false; }
};
const isSleep = () => {
  const c = config.protection?.sleepHours || {};
  return c.enabled === true && isSleepHour(new Date(), c.start, c.end, c.timezone);
};

// ─── Load Config ───────────────────────────────────────────────────────────────
function loadConfig() {
  try { return JSON.parse(fs.readFileSync(CONFIG_PATH, "utf8")); }
  catch (e) { console.error("❌ config.json خطأ:", e.message); process.exit(1); }
}

let config = normalizeProtectionConfig(loadConfig());
initGlobals(config);
const log = global.log;

// Log filter first: spam must never reach the console, the dashboard
// interceptor or any redirected log file.
try { installLogFilter(config); } catch (_) {}

// ─── Live log interceptor (for dashboard logs page) ───────────────────────────
interceptLogs();

// ─── Hot-reload config (تحديث الإعدادات بدون إعادة تشغيل) ──────────────────
let _cfgDebounce = null;
fs.watch(CONFIG_PATH, () => {
  if (global._selfWriteConfig) return;
  clearTimeout(_cfgDebounce);
  _cfgDebounce = setTimeout(() => {
    try {
      const newCfg = normalizeProtectionConfig(loadConfig());
      config = newCfg;
      global.GoatBot.config = newCfg;
      global.config = newCfg;
      global.commandPrefix = newCfg.prefix || "/";
      log.ok("HOT", "config.json تم تحديثه تلقائياً بدون إعادة تشغيل ✔");
      const io = getIO();
      if (io) io.emit("config-reloaded", { ts: Date.now() });
    } catch (e) { log.error("HOT", "فشل تحديث config: " + e.message); }
  }, 800);
});

// ─── Banner ────────────────────────────────────────────────────────────────────
function printBanner() {
  console.clear();
  const art = `
 █████╗ ███████╗██████╗ ██╗███████╗██╗         ██╗   ██╗ ██╗
██╔══██╗╚══███╔╝██╔══██╗██║██╔════╝██║         ██║   ██║███║
███████║  ███╔╝ ██████╔╝██║█████╗  ██║         ██║   ██║╚██║
██╔══██║ ███╔╝  ██╔══██╗██║██╔══╝  ██║         ╚██╗ ██╔╝ ██║
██║  ██║███████╗██║  ██║██║███████╗███████╗     ╚████╔╝  ██║
╚═╝  ╚═╝╚══════╝╚═╝  ╚═╝╚═╝╚══════╝╚══════╝      ╚═══╝   ╚═╝`;
  console.log(gradient.pastel(art));
  console.log(chalk.hex("#00b4d8")("  ═".repeat(30)));
  console.log(chalk.hex("#ffd166")(`  Developer  : DOSK`));
  console.log(chalk.hex("#06d6a0")(`  Engine     : AZRIEL v2.0`));
  console.log(chalk.hex("#90e0ef")(`  Library    : Azriel-fca v4.1 (@vangbanlanhat/fca-unofficial)`));
  console.log(chalk.hex("#ff6b6b")(`  Framework  : WHITE V3 + Jarfis Merged`));
  console.log(chalk.hex("#00b4d8")(`  Port       : ${PORT}`));
  console.log(chalk.hex("#00b4d8")("  ═".repeat(30)));
  console.log();
}

// ─── Stop listeners ────────────────────────────────────────────────────────────
function stopListening() {
  _listenerState.connected = false;
  stopPoller();
  try { if (global._currentListener) { global._currentListener(); global._currentListener = null; } } catch (_) {}
  try { if (global._listenTimer) { clearTimeout(global._listenTimer); global._listenTimer = null; } } catch (_) {}
  try { if (global.GoatBot?.fcaApi?.ctx?.mqttClient) global.GoatBot.fcaApi.ctx.mqttClient.end(true); } catch (_) {}
}

// ─── Message handler wrapper ────────────────────────────────────────────────────
function onEvent(api, event) {
  if (!event) return;
  global.lastMqttActivity = Date.now();
  _listenerState.lastEventAt = Date.now();
  try {
    const type = event.type || "unknown";
    const sender = event.senderID || "—";
    const thread = event.threadID || "—";
    const body = event.body ? String(event.body).slice(0, 80) : "";
    log.info("EVT", `[${type}] from=${sender} tid=${thread}${body ? ` body="${body}"` : ""}`);
  } catch (_) {}

  Promise.resolve(handlerEvents(api, event, global.GoatBot.commands)).catch(e => {
    log.error("EVENT", e?.stack || e?.message || String(e));
  });
}

// ─── HTTP Long-Poll fallback ────────────────────────────────────────────────────
function startPolling(api, attempt = 1) {
  const MAX = 3;
  if (typeof api.listen !== "function") {
    log.warn("POLL", "api.listen غير متاح — تشغيل Custom Poller مباشرة");
    startPoller(api, handlerEvents, config.pollIntervalMs || 6000);
    return;
  }

  log.warn("POLL", `بدء HTTP Long-Poll (محاولة ${attempt}/${MAX})…`);
  let started = false;

  const stop = api.listen((err, event) => {
    if (err) {
      _listenerState.connected = false;
      const failure = classifyFailure(err);
      if (failure.hold) {
        try { sessionHold.beginHold({ holdPath: HOLD_PATH, reason: failure.code || failure.message || "session_invalid", detail: "poll" }); } catch (_) {}
        log.error("POLL", "الجلسة محظورة من فيسبوك — إيقاف مؤقت (session hold)");
        return;
      }
      const msg = String(err.error || err.message || err);
      log.error("POLL", msg);
      if (attempt < MAX) setTimeout(() => startPolling(api, attempt + 1), attempt * 8000);
      else { log.warn("POLL", "→ Custom Poller"); startPoller(api, handlerEvents, config.pollIntervalMs || 6000); }
      return;
    }
    if (!started) {
      started = true;
      _listenerState.connected = true;
      _listenerState.startedAt = Date.now();
      log.ok("POLL", `نشط ✔ — UID: ${chalk.bold.green(api.getCurrentUserID())}`);
      const io = getIO();
      if (io) io.emit("bot-status", { status: "online", uid: api.getCurrentUserID() });
    }
    onEvent(api, event);
  });
  global._currentListener = toStopFn(stop);
}

// ─── MQTT Connection ───────────────────────────────────────────────────────────
function startMqtt(api, attempt = 1) {
  const MAX = 4;
  if (typeof api.listenMqtt !== "function") {
    log.warn("MQTT", "api.listenMqtt غير متاحة — الانتقال إلى Long-Poll");
    startPolling(api);
    return;
  }

  log.info("MQTT", `اتصال عبر listenMqtt (محاولة ${attempt}/${MAX})…`);
  let mqttOk = false;

  const timer = setTimeout(() => {
    if (!mqttOk) { log.warn("MQTT", "timeout → Long-Poll"); startPolling(api); }
  }, 25000);
  global._listenTimer = timer;

  // One owner of the MQTT transport: stop any previous listener first.
  if (global._currentListener) { try { global._currentListener(); } catch (_) {} global._currentListener = null; }

  const stop = api.listenMqtt((err, event) => {
    if (err) {
      clearTimeout(timer);
      _listenerState.connected = false;
      const failure = classifyFailure(err);
      if (failure.hold) {
        try { sessionHold.beginHold({ holdPath: HOLD_PATH, reason: failure.code || failure.message || "session_invalid", detail: "mqtt" }); } catch (_) {}
        log.error("MQTT", "الجلسة محظورة من فيسبوك — إيقاف مؤقت (session hold)");
        return;
      }
      const msg = String(err.error || err.message || err.type || err);
      log.warn("MQTT", `${msg} (${attempt}/${MAX})`);
      if (attempt < MAX) setTimeout(() => startMqtt(api, attempt + 1), Math.min(attempt * 8000, 40000));
      else startPolling(api);
      return;
    }
    if (!mqttOk) {
      mqttOk = true;
      _listenerState.connected = true;
      _listenerState.startedAt = Date.now();
      clearTimeout(timer);
      global._listenTimer = null;
      log.ok("MQTT", `متصل بالاستماع ✔ — UID: ${chalk.bold.green(api.getCurrentUserID())}`);
      const io = getIO();
      if (io) io.emit("bot-status", { status: "online", uid: api.getCurrentUserID() });
    }
    onEvent(api, event);
  });

  if (stop) global._currentListener = toStopFn(stop);
}

// ─── Protection Engine (ported Zao 2.5 security stack) ───────────────────────
const _protectionStops = [];

function startProtection(api) {
  stopProtection();
  const add = (fn) => { if (typeof fn === "function") _protectionStops.push(fn); };

  try {
    require("./src/protection/keepAlive").start(api);
    add(() => require("./src/protection/keepAlive").stop());
  } catch (_) {}
  try {
    require("./src/protection/mqttHealthCheck").startHealthCheck();
    add(() => require("./src/protection/mqttHealthCheck").stopHealthCheck());
  } catch (_) {}

  const presence = startPresencePulse({
    api,
    settings: config,
    isHeld,
    isSleepHour: isSleep,
    inProtectionCooldown: () => false,
  });
  add(() => presence.stop());

  const ua = startUARotation({ api, settings: config });
  add(() => ua.stop());

  if (global.sessionGuard) {
    const refresher = createSessionRefresher(global.sessionGuard);
    refresher.start();
    add(() => refresher.stop());
  }

  if (config.protection?.watchdog?.enabled !== false) {
    try {
      const watchdog = installWatchdog(
        {
          settings: config,
          api,
          listenerExpected: true,
          listener: _listenerState,
          restartTimes: _restartTimes,
          unhandledRejections: global._unhandledRejections || [],
          isHeld,
          isRestarting: () => _loginLock,
          softRestart: async (reason, opts = {}) => {
            _restartTimes.push(Date.now());
            log.warn("WATCHDOG", `إعادة تشغيل (${reason})${opts.detail ? `: ${opts.detail}` : ""}`);
            if (opts.hard) process.exit(1);
            await startBot();
          },
          recoverE2EE: async () => {
            try {
              await api.disconnectE2EE?.();
              await api.connectE2EE?.(path.join(ROOT, ".nexca", "devices", `${api.getCurrentUserID()}.json`));
            } catch (_) {}
          },
          e2eeRecovering: false,
        },
        {
          log: (level, ...args) => {
            try {
              const fn = log[level] || log.info;
              fn.call(log, "WATCHDOG", ...args);
            } catch (_) {}
          },
        }
      );
      global.GoatBot.watchdog = watchdog;
      add(() => watchdog.stop());
    } catch (e) {
      log.warn("WATCHDOG", String(e.message || e));
    }
  }

  global._protectionCount = _protectionStops.length;
  log.ok("PROTECTION", `🛡️  ${_protectionStops.length} modules active ✔`);
}

function stopProtection() {
  while (_protectionStops.length) {
    try { _protectionStops.pop()(); } catch (_) {}
  }
  global._protectionCount = 0;
  try { require("./src/protection/keepAlive").stop(); } catch (_) {}
  try { require("./src/protection/mqttHealthCheck").stopHealthCheck(); } catch (_) {}
}

// ─── Login lock ──────────────────────────────────────────────────────────────────
let _loginLock = false;

// ─── تسجيل الدخول الرئيسي ──────────────────────────────────────────────────────
async function startBot() {
  if (_loginLock) { log.warn("LOGIN", "تسجيل دخول جارٍ — تجاهل"); return; }
  _loginLock = true;

  // Retire the previous guard before a new session is loaded: its periodic
  // saver still holds the old api and could overwrite the fresh cookies.
  try { global.sessionGuard?.suspend(); } catch (_) {}
  global.sessionGuard = null;

  // A persisted checkpoint hold always wins over a restart/reconnect.
  const hold = sessionHold.readHold(HOLD_PATH);
  if (hold.expired) sessionHold.clearHold(HOLD_PATH);
  if (hold.active) {
    const waitMs = Math.max(60000, Number(hold.record.until) - Date.now());
    log.warn("HOLD", `الجلسة موقوفة مؤقتاً: ${sessionHold.describeHold(hold.record)} — إعادة المحاولة بعد ${Math.ceil(waitMs / 60000)} دقيقة`);
    _loginLock = false;
    setTimeout(() => { startBot().catch(() => {}); }, waitMs).unref?.();
    return;
  }

  const io = getIO();
  stopListening();
  stopProtection();

  global.GoatBot.fcaApi = null;
  global.GoatBot.botID  = null;
  global.api            = null;

  if (io) io.emit("bot-status", { status: "connecting", uid: null });

  if (!fs.existsSync(ACCOUNT_PATH)) fs.writeFileSync(ACCOUNT_PATH, "", "utf8");
  const rawCookie = fs.readFileSync(ACCOUNT_PATH, "utf8").trim();

  if (!rawCookie) {
    log.error("LOGIN", "لا توجد كوكيز — ارفعها من لوحة التحكم");
    if (io) io.emit("bot-status", { status: "offline", message: "لا توجد كوكيز" });
    _loginLock = false; return;
  }

  const { parseCookieInput, hasMandatory, checkLiveCookie, cookiesToString, getUA } = DoskFCA;
  const parsed = parseCookieInput(rawCookie);
  const cookies = parsed.cookies;

  if (!cookies.length || !hasMandatory(cookies)) {
    log.error("LOGIN", "الكوكيز غير صالحة (c_user أو xs مفقود)");
    if (io) io.emit("bot-status", { status: "offline", message: "كوكيز غير صالحة" });
    _loginLock = false; return;
  }

  const UA = config.facebookAccount?.userAgent || getUA();
  log.info("LOGIN", "التحقق من صلاحية الكوكيز…");
  if (typeof checkLiveCookie === "function") {
    const valid = await checkLiveCookie(cookiesToString(cookies), UA);
    if (valid) log.ok("LOGIN", "الكوكيز صالحة ✔");
    else log.warn("LOGIN", "تحذير: التحقق من mbasic فشل — سنحاول رغم ذلك");
  }

  let attempt = 0;
  const MAX_ATTEMPTS = 3;

  function tryLogin() {
    attempt++;
    log.info("LOGIN", `محاولة ${attempt}/${MAX_ATTEMPTS}…`);
    DoskFCA(cookies, { userAgent: UA }, async (err, api, extras) => {
      if (err) {
        const msg = err.message || String(err);
        const failure = classifyFailure(err);
        if (failure.hold) {
          try {
            sessionHold.beginHold({ holdPath: HOLD_PATH, reason: failure.code || failure.message || "session_invalid", detail: "login" });
          } catch (_) {}
          log.error("LOGIN", "الجلسة محظورة من فيسبوك — إيقاف مؤقت بدل إعادة المحاولة (session hold)");
          if (io) io.emit("bot-status", { status: "offline", message: "session hold" });
          _loginLock = false;
          return;
        }
        log.error("LOGIN", `فشل (${attempt}/${MAX_ATTEMPTS}): ${msg}`);
        if (io) io.emit("bot-status", { status: "error", message: `فشل: ${msg}` });
        if (attempt < MAX_ATTEMPTS) { setTimeout(tryLogin, attempt * 5000); return; }
        log.error("LOGIN", "وصل لأقصى محاولات");
        if (io) io.emit("bot-status", { status: "offline", message: "فشل تسجيل الدخول" });
        _loginLock = false; return;
      }

      try {
        if (extras?.appState?.length) {
          global._selfWrite = true;
          fs.writeFileSync(ACCOUNT_PATH, JSON.stringify(extras.appState, null, 2));
          setTimeout(() => { global._selfWrite = false; }, 6000);
        }
      } catch (_) {}

      const uid = api.getCurrentUserID();
      global.GoatBot.fcaApi = api;
      global.GoatBot.botID  = uid;
      global.api            = api;

      // Guarded cookie persistence (Zao session_guard) - mirrors to alt/override,
      // refuses truncated states, and suspends the account.txt watcher while writing.
      try {
        const guard = createSessionGuard({
          api,
          cookiePath: ACCOUNT_PATH,
          backupPath: ACCOUNT_PATH + ".bak",
          altPath: path.join(ROOT, "alt.json"),
          overridePath: path.join(ROOT, "data", "cookie-overrides.json"),
          log: (level, msg) => { try { (log[level] || log.info).call(log, "SESSION", msg); } catch (_) {} },
          onWriteStart: () => { global._selfWrite = true; },
          onWriteEnd: () => { setTimeout(() => { global._selfWrite = false; }, 6000); },
        });
        guard.enable({ saveOnLogin: false });
        global.sessionGuard = guard;
      } catch (e) {
        log.warn("SESSION", String(e.message || e));
      }

      // E2EE transport (Zao fca_e2ee_adapter + fb-messenger-e2ee).
      try {
        const e2ee = require("./Azriel-fca/e2ee").install(api, {
          appStatePath: ACCOUNT_PATH,
          log: {
            info: (...a) => log.info("E2EE", ...a),
            warn: (...a) => log.warn("E2EE", ...a),
            error: (...a) => log.error("E2EE", ...a),
            success: (...a) => log.ok("E2EE", ...a),
          },
        });
        if (config.protection?.e2ee?.enabled !== false) {
          e2ee
            .connectE2EE(path.join(ROOT, ".nexca", "devices", `${uid}.json`))
            .then(() => { try { e2ee.onMessage((e2eeEvent) => onEvent(api, e2eeEvent)); } catch (_) {} })
            .catch((e) => log.warn("E2EE", String(e?.message || e)));
        }
      } catch (e) {
        log.warn("E2EE", String(e?.message || e));
      }

      let botName = config.botName || "AZRIEL V1";
      try {
        const info = await new Promise((res, rej) =>
          api.getUserInfo(uid, (e, d) => e ? rej(e) : res(d)));
        botName = info?.[uid]?.name || botName;
      } catch (_) {}

      log.ok("LOGIN", `✔ مرحباً ${chalk.bold.cyan(botName)} — UID: ${chalk.bold.green(uid)}`);

      console.log();
      console.log(chalk.hex("#00b4d8")("  ┌──────────────────────────────────────────┐"));
      console.log(`  │  ${chalk.yellow("Bot:")}      ${chalk.white(botName.padEnd(35))}│`);
      console.log(`  │  ${chalk.yellow("UID:")}      ${chalk.white(uid.padEnd(35))}│`);
      console.log(`  │  ${chalk.yellow("Prefix:")}   ${chalk.white((config.prefix||"/").padEnd(35))}│`);
      console.log(`  │  ${chalk.yellow("Commands:")} ${chalk.white(String(global.GoatBot.commands.size).padEnd(35))}│`);
      console.log(`  │  ${chalk.yellow("Engine:")}   ${chalk.white("AZRIEL v2".padEnd(35))}│`);
      console.log(`  │  ${chalk.yellow("Port:")}     ${chalk.white(String(PORT).padEnd(35))}│`);
      console.log(`  │  ${chalk.yellow("By:")}       ${chalk.white("DOSK".padEnd(35))}│`);
      console.log(chalk.hex("#00b4d8")("  └──────────────────────────────────────────┘"));
      console.log();

      _loginLock = false;
      startProtection(api);
      await new Promise(r => setTimeout(r, 1500));

      if (io) io.emit("bot-status", {
        status: "online", uid, botName,
        prefix: config.prefix || "/",
        commands: global.GoatBot.commands.size,
      });

      log.info("LISTEN", `تهيئة الاستماع للمستخدم ${uid} (listenMqtt=${typeof api.listenMqtt})`);
      if (typeof api.listenMqtt === "function") startMqtt(api);
      else startPolling(api);
    });
  }

  tryLogin();
}

// ─── مراقبة account.txt ──────────────────────────────────────────────────────────
function watchAccount() {
  let debounce = null;
  fs.watch(ACCOUNT_PATH, () => {
    if (global._selfWrite) return;
    clearTimeout(debounce);
    debounce = setTimeout(() => {
      log.info("WATCH", "account.txt تغيَّر — إعادة تسجيل الدخول…");
      startBot();
    }, 3000);
  });
}

// ─── Graceful shutdown ─────────────────────────────────────────────────────────
function shutdown(signal) {
  try { (global.log?.info || console.log)("MAIN", `${signal} — إيقاف نظيف…`); } catch (_) {}
  try { global.sessionGuard?.finalBackup?.(); } catch (_) {}
  try { stopListening(); } catch (_) {}
  try { stopProtection(); } catch (_) {}
  try { _instanceLock?.release?.(); } catch (_) {}
  process.exit(0);
}
process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT",  () => shutdown("SIGINT"));

// The E2EE adapter reports a dead/blocked session instead of reconnecting
// through it. That must become a persisted hold, never a retry loop.
process.on("zao:session_dead", (payload) => {
  try {
    sessionHold.beginHold({
      holdPath: HOLD_PATH,
      reason: payload?.error?.message || "session_dead",
      detail: String(payload?.source || "e2ee"),
    });
  } catch (_) {}
  try { stopListening(); } catch (_) {}
});

// ─── MAIN ──────────────────────────────────────────────────────────────────────
(async () => {
  try {
    printBanner();
    fs.ensureDirSync(path.join(ROOT, "data"));
    fs.ensureDirSync(path.join(ROOT, "database/data"));

    // 0. Single-instance lock - two processes on one session is a checkpoint risk.
    if (config.protection?.instanceLock?.enabled !== false) {
      try {
        _instanceLock = acquireInstanceLock(path.join(ROOT, "data", "bot.lock"), {
          staleMs: config.protection?.instanceLock?.staleMs,
        });
        log.ok("LOCK", "instance lock acquired ✔");
      } catch (e) {
        log.error("LOCK", e.message);
        process.exit(1);
      }
    }

    // Network state probe (silent, non-blocking unless a previous run left state).
    try { await require("./src/protection/netIntegrity").start(); } catch (_) {}

    // 1. Dashboard أولاً — يجب أن يستجيب PORT قبل أي شيء آخر
    await startDashboard(PORT);

    // 2. قاعدة البيانات
    try { await initDB(); log.ok("DB", "قاعدة البيانات جاهزة ✔"); }
    catch (e) { log.error("DB", `فشل تهيئة DB (غير حرج): ${e.message}`); }

    // 3. الأوامر
    global.GoatBot.commands = loadCommands(CMDS_DIR);
    global.commands          = global.GoatBot.commands;

    // 4. تعريض startBot للوحة التحكم
    global.startBot          = startBot;
    global.GoatBot.reLoginBot = startBot;

    // 5. تسجيل الدخول
    await startBot();

    // 6. مراقبة account.txt لإعادة التسجيل تلقائياً
    watchAccount();

  } catch (err) {
    console.error("[MAIN] خطأ فادح:", err?.message || err);
    process.exit(1);
  }
})();

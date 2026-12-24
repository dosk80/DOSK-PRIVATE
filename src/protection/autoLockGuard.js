"use strict";
/**
 * autoLockGuard - raid / auto-lock guard. Ported from Zao 2.5
 * (ZAO-ENGINE/auto_lock_guard.js) as a factory with injected config,
 * lock accessors and state path, so it is testable and reusable.
 *
 * 15 non-admin commands in 30s locks the bot for 10 min (progressive 20/40,
 * cap 60). Per-sender rate is tracked separately. Lock state is persisted.
 */

const fs = require("fs");
const path = require("path");

const DEFAULT_STATE_FILE = path.join(__dirname, "..", "..", "data", "auto-lock-state.json");
const SAVE_DEBOUNCE_MS = 3000;
const SENDER_GC_INTERVAL_MS = 15 * 60 * 1000;

function defaultConfig() {
  const c = global.settings?.protection?.autoLock || global.config?.autoLock || {};
  return {
    enable: c.enable !== false,
    maxCommands: Number.isFinite(Number(c.maxCommands)) ? Math.max(1, Number(c.maxCommands)) : 15,
    windowSeconds: Number.isFinite(Number(c.windowSeconds)) ? Math.max(1, Number(c.windowSeconds)) : 30,
    unlockAfterMinutes: Number.isFinite(Number(c.unlockAfterMinutes)) ? Math.max(0, Number(c.unlockAfterMinutes)) : 10,
    notifyAdmins: c.notifyAdmins !== false,
    senderMaxCmds: Number.isFinite(Number(c.senderMaxCmds)) ? Math.max(1, Number(c.senderMaxCmds)) : 10,
    senderWindowSeconds: Number.isFinite(Number(c.senderWindowSeconds))
      ? Math.max(1, Number(c.senderWindowSeconds))
      : 20,
  };
}

function defaultLog(message, color = "yellow") {
  try {
    const logger = global.log;
    const level = color === "red" ? "error" : color === "green" ? "success" : "warn";
    if (logger && typeof logger[level] === "function") logger[level](`[AUTO-LOCK] ${message}`);
    else console.log(`[AUTO-LOCK] ${message}`);
  } catch (_) {
    /* logging must never throw */
  }
}

function defaultNotify(message) {
  try {
    const api = global._botApi || global.bot?.api || global.bot?.handler?.api || global.api;
    const admins = Array.isArray(global.config?.superAdminBot)
      ? global.config.superAdminBot
      : Array.isArray(global.config?.adminBot)
        ? global.config.adminBot
        : [];
    if (!api || typeof api.sendMessage !== "function") return;
    for (const adminID of admins) {
      const id = String(adminID || "").trim();
      if (!id) continue;
      setTimeout(() => Promise.resolve(api.sendMessage(message, id)).catch(() => {}), 800 + Math.floor(Math.random() * 1200)).unref?.();
    }
  } catch (_) {
    /* best effort */
  }
}

function createAutoLockGuard(options = {}) {
  const stateFile = options.stateFile || DEFAULT_STATE_FILE;
  const now = typeof options.now === "function" ? options.now : Date.now;
  const log = typeof options.log === "function" ? options.log : defaultLog;
  const getConfig = typeof options.getConfig === "function" ? options.getConfig : defaultConfig;
  const getLocked = typeof options.getLocked === "function" ? options.getLocked : () => global.lockBot === true;
  const setLocked =
    typeof options.setLocked === "function"
      ? options.setLocked
      : (value) => {
          global.lockBot = value;
          try {
            if (global.bot?.handler?.botState) global.bot.handler.botState.locked = value;
          } catch (_) {
            /* best effort */
          }
        };
  const notify = typeof options.notify === "function" ? options.notify : defaultNotify;

  const attempts = []; // { ts, sender }
  let lockedAt = 0;
  let unlockTimer = null;
  let lockCount = 0;
  let saveTimer = null;
  const senderHistory = new Map(); // sender -> [timestamps]
  const senderWarned = new Set();

  function saveState(unlockDurationMs) {
    if (saveTimer) {
      clearTimeout(saveTimer);
      saveTimer = null;
    }
    try {
      fs.mkdirSync(path.dirname(stateFile), { recursive: true });
      const payload = {
        savedAt: now(),
        lockCount,
        lockedAt: lockedAt || null,
        unlockDurationMs: Number.isFinite(unlockDurationMs) ? unlockDurationMs : null,
      };
      const tmp = stateFile + ".tmp";
      fs.writeFileSync(tmp, JSON.stringify(payload, null, 2), "utf8");
      fs.renameSync(tmp, stateFile);
    } catch (_) {
      try {
        fs.writeFileSync(stateFile, JSON.stringify({ lockCount, lockedAt: lockedAt || null }, null, 2), "utf8");
      } catch (_) {
        /* best effort */
      }
    }
  }

  function markDirty() {
    if (saveTimer) return;
    saveTimer = setTimeout(() => {
      saveTimer = null;
      saveState();
    }, SAVE_DEBOUNCE_MS);
    saveTimer.unref?.();
  }

  function scheduleUnlockMs(ms) {
    if (unlockTimer) {
      try {
        clearTimeout(unlockTimer);
      } catch (_) {
        /* best effort */
      }
      unlockTimer = null;
    }
    if (!ms || ms <= 0) return;
    unlockTimer = setTimeout(() => {
      if (getLocked() && lockedAt > 0) {
        setLocked(false);
        lockedAt = 0;
        attempts.length = 0;
        senderWarned.clear();
        log("Auto-unlocked — bot is open again.", "green");
        saveState();
      }
      unlockTimer = null;
    }, ms);
    unlockTimer.unref?.();
  }

  function loadState() {
    try {
      if (!fs.existsSync(stateFile)) return;
      const raw = fs.readFileSync(stateFile, "utf8").trim();
      if (!raw) return;
      const s = JSON.parse(raw);
      if (Number.isFinite(s.lockCount) && s.lockCount > 0) lockCount = s.lockCount;
      if (s.lockedAt && s.unlockDurationMs) {
        const elapsed = now() - Number(s.lockedAt);
        const remaining = Number(s.unlockDurationMs) - elapsed;
        if (remaining > 0) {
          setLocked(true);
          lockedAt = Number(s.lockedAt);
          scheduleUnlockMs(remaining);
          log(`Restored active auto-lock (${Math.ceil(remaining / 60000)}m remaining).`, "yellow");
        }
      }
    } catch (_) {
      /* corrupt state file is ignored */
    }
  }

  function prune(timestamp, windowMs) {
    while (attempts.length && timestamp - attempts[0].ts > windowMs) attempts.shift();
  }

  function pruneSender(arr, windowMs) {
    const cut = now() - windowMs;
    while (arr.length && arr[0] < cut) arr.shift();
  }

  function progressiveDuration(cfg) {
    const base = cfg.unlockAfterMinutes;
    if (lockCount <= 1) return base;
    if (lockCount === 2) return Math.min(base * 2, 60);
    return Math.min(base * 4, 60);
  }

  function trigger(cfg, count) {
    if (getLocked() && lockedAt === 0) {
      log(`Threshold (${count}) reached but bot is manually locked — skipping auto-lock.`, "yellow");
      attempts.length = 0;
      return;
    }
    if (getLocked()) return;

    lockCount += 1;
    setLocked(true);
    lockedAt = now();

    const durMin = progressiveDuration(cfg);
    const durMs = durMin > 0 ? durMin * 60 * 1000 : 0;
    attempts.length = 0;

    const hotSenders = [...senderHistory.entries()]
      .map(([s, arr]) => ({ s, c: arr.filter((t) => now() - t < cfg.windowSeconds * 1000).length }))
      .filter((x) => x.c > 0)
      .sort((a, b) => b.c - a.c)
      .slice(0, 5)
      .map((x) => `${x.s}(${x.c})`);

    const tail = durMin > 0 ? `auto-unlock in ${durMin} min` : "manual unlock required";
    log(
      `LOCKED #${lockCount} — ${count} non-admin cmds in ${cfg.windowSeconds}s — ${tail}${hotSenders.length ? ` — senders: ${hotSenders.join(", ")}` : ""}`,
      "red"
    );
    saveState(durMs);

    if (cfg.notifyAdmins) {
      notify(
        `🔒 AUTO-LOCK / RAID GUARD #${lockCount}\n` +
          `${count} non-admin commands in ${cfg.windowSeconds}s\n` +
          `${durMin > 0 ? `Unlock in ${durMin} min` : "Manual unlock needed"}\n` +
          (hotSenders.length ? `Senders: ${hotSenders.join(", ")}` : "")
      );
    }

    scheduleUnlockMs(durMs);
  }

  function checkSenderRate(senderID, cfg) {
    const windowMs = cfg.senderWindowSeconds * 1000;
    const arr = senderHistory.get(senderID) || [];
    pruneSender(arr, windowMs);
    arr.push(now());
    senderHistory.set(senderID, arr);
    if (arr.length >= cfg.senderMaxCmds && !senderWarned.has(senderID)) {
      senderWarned.add(senderID);
      log(`Single-sender rate: ${senderID} sent ${arr.length} cmds in ${cfg.senderWindowSeconds}s.`, "yellow");
    }
    return arr.length >= cfg.senderMaxCmds;
  }

  function record(senderID) {
    const cfg = getConfig();
    if (!cfg.enable) return { ok: true, ignored: "disabled" };
    if (cfg.maxCommands <= 0 || cfg.windowSeconds <= 0) return { ok: true, ignored: "invalid-config" };

    const timestamp = now();
    const windowMs = cfg.windowSeconds * 1000;
    const sid = String(senderID || "?");

    checkSenderRate(sid, cfg);
    prune(timestamp, windowMs);
    attempts.push({ ts: timestamp, sender: sid });

    if (attempts.length >= cfg.maxCommands) trigger(cfg, attempts.length);
    return { ok: true, recent: attempts.length };
  }

  function setLock(value, reason) {
    const v = value === true;
    setLocked(v);
    if (unlockTimer) {
      try {
        clearTimeout(unlockTimer);
      } catch (_) {
        /* best effort */
      }
      unlockTimer = null;
    }

    if (!v) {
      attempts.length = 0;
      lockedAt = 0;
      lockCount = 0;
      senderWarned.clear();
      log(`Manual UNLOCK${reason ? ` (${reason})` : ""} — bot open. Lock count reset.`, "green");
      saveState();
    } else {
      lockedAt = 0;
      log(`Manual LOCK${reason ? ` (${reason})` : ""}.`, "yellow");
      markDirty();
    }
    return status();
  }

  function status() {
    const cfg = getConfig();
    const timestamp = now();
    prune(timestamp, cfg.windowSeconds * 1000);
    const hotSenders = [...senderHistory.entries()]
      .map(([sender, arr]) => ({
        sender,
        count: arr.filter((t) => timestamp - t < cfg.senderWindowSeconds * 1000).length,
      }))
      .filter((x) => x.count > 0)
      .sort((a, b) => b.count - a.count)
      .slice(0, 5);

    return {
      enabled: cfg.enable,
      locked: getLocked(),
      autoLocked: lockedAt > 0,
      lockedAt: lockedAt || null,
      lockCount,
      recentAttempts: attempts.length,
      maxCommands: cfg.maxCommands,
      windowSeconds: cfg.windowSeconds,
      unlockAfterMinutes: cfg.unlockAfterMinutes,
      notifyAdmins: cfg.notifyAdmins,
      senderMaxCmds: cfg.senderMaxCmds,
      senderWindowSeconds: cfg.senderWindowSeconds,
      hotSenders,
    };
  }

  const gcTimer = setInterval(() => {
    try {
      const cfg = getConfig();
      const windowMs = cfg.senderWindowSeconds * 1000;
      const timestamp = now();
      for (const [sid, arr] of senderHistory.entries()) {
        const fresh = arr.filter((t) => timestamp - t < windowMs);
        if (!fresh.length) {
          senderHistory.delete(sid);
          senderWarned.delete(sid);
        } else senderHistory.set(sid, fresh);
      }
    } catch (_) {
      /* GC is best effort */
    }
  }, SENDER_GC_INTERVAL_MS);
  gcTimer.unref?.();

  loadState();

  function stop() {
    if (unlockTimer) clearTimeout(unlockTimer);
    if (saveTimer) clearTimeout(saveTimer);
    clearInterval(gcTimer);
    unlockTimer = null;
    saveTimer = null;
  }

  return { record, setLock, status, stop };
}

const defaultGuard = createAutoLockGuard();

module.exports = {
  createAutoLockGuard,
  record: (...args) => defaultGuard.record(...args),
  setLock: (...args) => defaultGuard.setLock(...args),
  status: () => defaultGuard.status(),
  _cfg: defaultConfig,
};

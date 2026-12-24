"use strict";
/**
 * configNormalize - one source of truth for the protection settings.
 *
 * Precedence: new `protection.<key>` > legacy top-level key > default.
 * The legacy keys (stealth, rateLimit, keepAlive, mqttHealthCheck) keep
 * working for the dashboard and hot reload.
 */

const PROTECTION_DEFAULTS = Object.freeze({
  logFilter: { enabled: true, patterns: [] },
  instanceLock: { enabled: true, staleMs: 24 * 60 * 60 * 1000 },
  sessionGuard: { enabled: true, saveIntervalMs: 5 * 60 * 1000, renewalMinMinutes: 30, renewalMaxMinutes: 100 },
  sessionHold: { enabled: true },
  watchdog: { enabled: true },
  autoLock: { enable: true, maxCommands: 15, windowSeconds: 30, unlockAfterMinutes: 10, notifyAdmins: true },
  presence: {
    enabled: false,
    minIntervalMinutes: 20,
    maxIntervalMinutes: 60,
    onlineDurationMinMinutes: 3,
    onlineDurationMaxMinutes: 8,
  },
  userAgentRotation: { enabled: true },
  sleepHours: { enabled: false, start: 1, end: 7, timezone: "Africa/Cairo" },
  e2ee: { enabled: true },
});

const clone = (value) => JSON.parse(JSON.stringify(value));

function normalizeProtectionConfig(config) {
  const out = { ...(config || {}) };
  const provided = out.protection && typeof out.protection === "object" ? out.protection : {};
  const protection = {};

  for (const [key, defaults] of Object.entries(PROTECTION_DEFAULTS)) {
    protection[key] = { ...clone(defaults), ...(provided[key] || {}) };
  }

  // Legacy stealth -> sleepHours. Only keys the legacy object actually has.
  const stealth = out.stealth && typeof out.stealth === "object" ? out.stealth : null;
  if (stealth) {
    const legacy = {};
    if (typeof stealth.enable === "boolean") legacy.enabled = stealth.enable;
    if (Number.isFinite(Number(stealth.sleepHourStart))) legacy.start = Number(stealth.sleepHourStart);
    if (Number.isFinite(Number(stealth.sleepHourEnd))) legacy.end = Number(stealth.sleepHourEnd);
    protection.sleepHours = { ...protection.sleepHours, ...legacy, ...(provided.sleepHours || {}) };
  }

  // Any other protection keys the owner added by hand survive untouched.
  for (const [key, value] of Object.entries(provided)) {
    if (!(key in protection)) protection[key] = value;
  }

  out.protection = protection;
  return out;
}

module.exports = { PROTECTION_DEFAULTS, normalizeProtectionConfig };

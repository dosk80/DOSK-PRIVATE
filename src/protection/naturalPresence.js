"use strict";
/**
 * naturalPresence - optional online/offline presence pulse, extracted from
 * Zao 2.5's main.js. Fully opt-in and suspended during session holds, sleep
 * hours and protection cooldowns.
 */

function decidePresence({ isHeld, shuttingDown, isSleepHour, inProtectionCooldown } = {}) {
  if (isHeld || shuttingDown) return "none";
  if (isSleepHour) return "off";
  if (inProtectionCooldown) return "off";
  return "on";
}

async function applyPresence(api, online) {
  if (!api) return false;
  const value = Boolean(online);
  if (typeof api.setPresenceOnline === "function") await api.setPresenceOnline(value);
  else if (typeof api.setOptions === "function") api.setOptions({ online: value });
  else return false;
  return true;
}

function startPresencePulse(options = {}) {
  const {
    api,
    settings,
    isHeld = () => false,
    isSleepHour = () => false,
    inProtectionCooldown = () => false,
    shuttingDown = () => false,
    setTimer = setTimeout,
    clearTimer = clearTimeout,
  } = options;
  const cfg = settings?.protection?.presence || {};
  let timer = null;

  const stop = () => {
    if (!timer) return;
    try {
      clearTimer(timer);
    } catch (_) {
      /* best effort */
    }
    timer = null;
  };

  const scheduleNext = () => {
    if (cfg.enabled !== true || isHeld() || shuttingDown()) return;
    const min = Math.max(5, Number(cfg.minIntervalMinutes) || 20);
    const max = Math.max(min, Number(cfg.maxIntervalMinutes) || 60);
    const intervalMs = (min + Math.floor(Math.random() * (max - min + 1))) * 60 * 1000;
    timer = setTimer(async () => {
      const decision = decidePresence({
        isHeld: isHeld(),
        shuttingDown: shuttingDown(),
        isSleepHour: isSleepHour(),
        inProtectionCooldown: inProtectionCooldown(),
      });
      if (decision === "none") {
        scheduleNext();
        return;
      }
      await applyPresence(api, decision === "on").catch(() => {});
      const onMin = Math.max(1, Number(cfg.onlineDurationMinMinutes ?? cfg.onlineDurationMinutes) || 3);
      const offMs = onMin * 60 * 1000;
      timer = setTimer(() => {
        applyPresence(api, false).catch(() => {});
        scheduleNext();
      }, offMs);
      timer?.unref?.();
    }, intervalMs);
    timer?.unref?.();
  };

  scheduleNext();

  return {
    stop() {
      stop();
    },
  };
}

module.exports = { decidePresence, applyPresence, startPresencePulse };

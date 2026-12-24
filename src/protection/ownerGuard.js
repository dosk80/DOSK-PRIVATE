'use strict';

/**
 * Owner guard — keep the configured owner as a group admin.
 *
 * Ported/adapted from David-Upgraded ownerGuard. Non-destructive: it only
 * promotes the owner when the bot is an admin and the owner is a member. It
 * never demotes or removes anyone.
 */

function normalizeID(value) {
  const id = String(value || '').trim();
  return id || null;
}

function resolveOwnerID(settings = {}) {
  return normalizeID(
    settings.ownerID ||
    settings.owner ||
    process.env.OWNER_ID ||
    ''
  );
}

function callApi(api, method, ...args) {
  const timeoutMs = 15000;
  return new Promise((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(new Error(`API_TIMEOUT:${String(method)}:${timeoutMs}ms`));
    }, timeoutMs);
    timer.unref?.();
    const done = (err, data) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      err ? reject(err) : resolve(data);
    };
    try {
      const fn = api?.[method];
      if (typeof fn !== 'function') return done(new Error(`API_METHOD_MISSING:${String(method)}`));
      const result = fn(...args, done);
      if (result && typeof result.then === 'function') result.then(v => done(null, v)).catch(done);
    } catch (e) { done(e); }
  });
}

/**
 * Ensure the owner is a group admin in threadID.
 * Returns { ok, reason?, changed?, already? }.
 */
async function ensureOwnerAdmin(api, threadID, ownerID) {
  const owner = normalizeID(ownerID);
  if (!owner || !threadID || !api) return { ok: false, reason: 'owner-not-configured' };

  try {
    const info = await callApi(api, 'getThreadInfo', String(threadID));
    const admins = new Set((info?.adminIDs || []).map(a => String(a?.id || a)));
    const members = new Set((info?.participantIDs || info?.participantIds || []).map(String));

    if (admins.has(owner)) return { ok: true, already: true };
    if (members.size && !members.has(owner)) return { ok: false, reason: 'owner-not-member' };

    const botID = String(api.getCurrentUserID?.() || '');
    if (botID && !admins.has(botID)) return { ok: false, reason: 'bot-not-admin' };

    await callApi(api, 'changeAdminStatus', String(threadID), owner, true);
    return { ok: true, changed: true };
  } catch (error) {
    return { ok: false, reason: error?.message || 'admin-change-failed' };
  }
}

module.exports = { resolveOwnerID, ensureOwnerAdmin };

/**
 * AZRIEL V1 — Unified Event Handler
 * Copyright © 2025 DOSK
 */
"use strict";

const rateLimit = require("../protection/rateLimit");
const { createDedupState } = require("../protection/dedup");
const autoLockGuard = require("../protection/autoLockGuard");

const _dedup = createDedupState({ ttlMs: 60 * 1000 });

function isDuplicate(msgID) {
  return _dedup.isDuplicate(msgID);
}

function getRole(senderID) {
  const cfg = global.GoatBot?.config || {};
  const sid = String(senderID);

  const supers = [
    ...(cfg.superAdminBot || []),
    cfg.ownerID
  ].filter(Boolean).map(String);

  const admins = (cfg.adminBot || []).map(String);

  if (supers.includes(sid)) return 3;
  if (admins.includes(sid)) return 2;

  return 0;
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function buildMessage(api, event) {
  return {
    reply: async (msg, cb) =>
      api.sendMessage(msg, event.threadID, cb),

    unsend: (mid, cb) => {
      try {
        api.unsendMessage(mid || event.messageID, cb);
      } catch (_) {}
    },

    react: (emoji, mid, cb) => {
      try {
        api.setMessageReaction(
          emoji,
          mid || event.messageID,
          () => {},
          true
        );
      } catch (_) {}
    },

    send: (msg, tid, cb) =>
      api.sendMessage(msg, tid || event.threadID, cb)
  };
}

function checkFlood(tid, sid) {
  const cfg = global.GoatBot?.config?.rateLimit || {};
  const key = `flood:${tid}:${sid}`;

  const result = rateLimit.check(
    key,
    cfg.maxMessagesPerWindow || 8,
    cfg.windowMs || 6000
  );

  return result.exceeded;
}

function checkSpam(sid) {
  return rateLimit.check(
    `spam:${sid}`,
    20,
    30000
  ).exceeded;
}

async function handleReply(api, event) {
  const replyMap = global.GoatBot?.onReply;

  if (!replyMap?.size) return false;

  const replyMsgID = event.messageReply?.messageID;
  if (!replyMsgID) return false;

  for (const [key, handler] of replyMap) {
    if (
      handler.messageID === replyMsgID &&
      (!handler.author ||
        String(handler.author) === String(event.senderID))
    ) {
      replyMap.delete(key);

      try {
        await handler.callback({
          api,
          event,
          message: buildMessage(api, event),
          args: (event.body || "").trim().split(/\s+/).filter(Boolean)
        });
      } catch (e) {
        global.log?.error?.("REPLY_CB", e.message);
      }

      return true;
    }
  }

  return false;
}

async function onEventCmds(api, event, commands) {
  if (!event || !api) return;

  global.lastMqttActivity = Date.now();

  const {
    type,
    senderID,
    threadID,
    body = "",
    messageID
  } = event;

  const isMessageEvent =
    type === "message" || type === "message_reply";

  if (!threadID || (isMessageEvent && !senderID)) return;

  if (
    senderID &&
    String(senderID) === String(global.GoatBot?.botID)
  ) return;

  if (messageID && isDuplicate(messageID)) return;

  if (isMessageEvent && threadID) {
    if (!global._msgListeners) global._msgListeners = [];

    for (const fn of global._msgListeners) {
      try {
        fn({
          threadID,
          senderID,
          messageID,
          body,
          ts: Date.now()
        });
      } catch (_) {}
    }
  }

  try {
    if (typeof global._bufferMsg === "function") {
      global._bufferMsg({ ...event, ts: Date.now() });
    }

    if (typeof global._trackMsg === "function") {
      global._trackMsg(threadID, senderID, body);
    }
  } catch (_) {}

  if (!isMessageEvent) {
    const allCmds = commands || global.GoatBot?.commands;

    if (allCmds) {
      for (const [, cmd] of allCmds) {
        if (typeof cmd.onEvent === "function") {
          try {
            await cmd.onEvent({
              api,
              event,
              message: buildMessage(api, event)
            });
          } catch (_) {}
        }
      }
    }

    return;
  }

  if (type === "message_reply" || event.messageReply) {
    if (await handleReply(api, event)) return;
  }

  if (!body.trim()) return;

  if (global.GoatBot?.dmLocked && !event.isGroup) return;

  // المطوّر والأدمن فقط
  const role = getRole(senderID);

  if (role < 2) {
    // Raid guard: count command attempts only, not ordinary conversation.
    try {
      const px = String(global.GoatBot?.config?.prefix || "/");
      if (body.trimStart().startsWith(px)) autoLockGuard.record(senderID);
    } catch (_) {}
    return;
  }

  // A locked bot ignores everyone but the owner.
  if (global.lockBot === true && role < 3) return;

  if (checkFlood(threadID, senderID)) return;
  if (checkSpam(senderID)) return;

  const rawPrefix = global.GoatBot?.config?.prefix;
  const prefix =
    typeof rawPrefix === "string" ? rawPrefix.trim() : "/";

  const hasPrefix =
    body.trimStart()
      .slice(0, prefix.length)
      .toLowerCase() === prefix.toLowerCase();

  let parts;

  if (hasPrefix) {
    parts = body.trimStart()
      .slice(prefix.length)
      .trim()
      .split(/\s+/);
  } else {
    const word = body.trim().toLowerCase();

    const candidate =
      (commands || global.GoatBot?.commands)?.get(word);

    if (!event.messageReply ||
        !candidate?.config?.noPrefixOnReply) return;

    if (
      String(event.messageReply.senderID) !==
      String(global.GoatBot?.botID)
    ) return;

    parts = [word];
  }

  const cmdName = (parts[0] || "").toLowerCase();
  const args = parts.slice(1);

  if (!cmdName) return;

  const allCmds = commands || global.GoatBot?.commands;
  const cmd = allCmds?.get(cmdName);

  if (!cmd) return;

  try {
    const ctrl = require("../utils/cmdControl");

    if (!ctrl.isEnabled(
      threadID,
      cmd.config?.name || cmdName
    )) return;
  } catch (_) {}

  const required = cmd.config?.role ?? 2;

  if (role < required) {
    try {
      await api.sendMessage(
        "⛔ هذا الأمر للمالك فقط.",
        threadID
      );
    } catch (_) {}

    return;
  }

  const ctx = {
    api,
    event,
    args,
    commandName: cmdName,
    message: buildMessage(api, event),
    prefix,
    role,
    senderID,
    threadID
  };

  try {
    // مؤشر الكتابة قبل تنفيذ الأمر
    try {
      const typingMs = 1400 +
        Math.floor(Math.random() * 700);

      if (typeof global.utils?.simulateTyping === "function") {
        await global.utils.simulateTyping(
          api,
          threadID,
          typingMs
        );
      } else {
        await sleep(typingMs);
      }
    } catch (typingError) {
      global.log?.warn?.(
        "TYPING",
        typingError.message
      );
    }

    if (typeof cmd.onStart === "function") {
      await cmd.onStart(ctx);
    } else if (typeof cmd.run === "function") {
      await cmd.run(ctx);
    }

  } catch (e) {
    global.log?.error?.(
      "CMD",
      `خطأ في /${cmdName}: ${e.message}`
    );

    try {
      await api.sendMessage(
        `❌ خطأ في الأمر: ${e.message}`,
        threadID
      );
    } catch (_) {}
  }
}

module.exports = onEventCmds;

/**
 * AZRIEL V1 — /delete — حذف رسائل البوت بالرد عليها
 * Copyright © 2025 DOSK
 */
"use strict";

// يدعم النسختين: التي تستعمل callback والتي ترجع Promise
function unsend(api, messageID) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("انتهت مهلة الحذف")), 15000);
    const done  = err => { clearTimeout(timer); err ? reject(err) : resolve(); };
    try {
      const result = api.unsendMessage(messageID, done);
      if (result && typeof result.then === "function") result.then(() => done(), done);
    } catch (e) { done(e); }
  });
}

module.exports = {
  config: {
    name: "delete", aliases: ["del", "حذف", "مسح"], version: "1.0", author: "DOSK",
    countDown: 2, role: 2, category: "management",
    noPrefixOnReply: true,
    description: "حذف رسالة البوت بالرد عليها",
    guide: { en: "رد على رسالة البوت واكتب: delete" }
  },

  onStart: async function({ api, event, message }) {
    const target = event.messageReply;
    if (!target?.messageID)
      return message.reply("↩️ رد على رسالة البوت التي تريد حذفها، واكتب: delete");

    const botID = String(global.GoatBot?.botID || api.getCurrentUserID?.() || "");
    if (String(target.senderID) !== botID)
      return message.reply("❌ أستطيع حذف رسائلي أنا فقط.");

    try {
      await unsend(api, target.messageID);
    } catch (e) {
      const why = e?.message || e?.error || String(e);
      global.log?.error?.("DELETE", why);
      return message.reply(`❌ تعذر حذف الرسالة: ${why}`);
    }
  }
};

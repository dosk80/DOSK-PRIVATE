"use strict";
/**
 * shim - recreates the fork-era `api.ctx` / `api.defaultFuncs` surface on top
 * of vanilla fca-unofficial. Ported from Zao 2.5 (ZAO-ENGINE/fca_shim.js).
 *  - jar argument is accepted and ignored (vanilla manages its own jar)
 *  - fb_dtsg/jazoest are refreshed (cached 5 min) when the caller did not
 *    supply them; undefined form fields are stripped
 *  - string bodies ("for (;;);{...}") are parsed like the fork's post()
 *  - postFormData handles plain form fields; file uploads throw a clear error
 */

const { deriveJazoest } = require("./tokens");

const TOKEN_CACHE_MS = 5 * 60 * 1000;

function parseBody(text) {
  if (typeof text !== "string") return text;
  const cleaned = text.replace(/^for \(;;\);/, "").trim();
  try {
    return JSON.parse(cleaned);
  } catch (_) {
    return { body: text };
  }
}

function isFileLike(value) {
  if (Buffer.isBuffer(value)) return true;
  if (value && typeof value === "object") {
    if (typeof value.pipe === "function") return true; // readable stream
    if (typeof value[Symbol.asyncIterator] === "function") return true;
  }
  return false;
}

function createDefaultFuncsShim(api) {
  if (!api || typeof api !== "object") throw new TypeError("createDefaultFuncsShim requires an FCA api object");
  let cachedToken = null;
  let cachedAt = 0;

  async function freshToken() {
    const now = Date.now();
    if (cachedToken && now - cachedAt < TOKEN_CACHE_MS) return cachedToken;
    let token = typeof api.fb_dtsg === "string" && api.fb_dtsg ? api.fb_dtsg : "";
    let jazoest = api.jazoest || "";
    if (typeof api.refreshFb_dtsg === "function") {
      try {
        const res = await api.refreshFb_dtsg();
        const d = (res && res.data) || res || {};
        if (d.fb_dtsg) {
          token = String(d.fb_dtsg);
          jazoest = String(d.jazoest || deriveJazoest(token));
          api.fb_dtsg = token;
          api.jazoest = jazoest;
        }
      } catch (_) {
        /* fall back to the last known token */
      }
    }
    if (token && !jazoest) jazoest = deriveJazoest(token);
    cachedToken = { fb_dtsg: token, jazoest };
    cachedAt = now;
    return cachedToken;
  }

  async function prepareForm(form) {
    const out = {};
    for (const [k, v] of Object.entries(form || {})) {
      if (v === undefined) continue;
      out[k] = v;
    }
    if (!out.fb_dtsg) {
      const t = await freshToken();
      if (t.fb_dtsg) {
        out.fb_dtsg = t.fb_dtsg;
        if (!out.jazoest) out.jazoest = t.jazoest;
      }
    } else if (!out.jazoest) {
      out.jazoest = deriveJazoest(String(out.fb_dtsg));
    }
    if (!out.lsd) delete out.lsd;
    return out;
  }

  async function post(url, _jar, form) {
    if (typeof api.httpPost !== "function") throw new Error("FCA httpPost is unavailable");
    const text = await api.httpPost(url, await prepareForm(form));
    return parseBody(typeof text === "string" ? text : (text && text.body) || text);
  }

  async function get(url, _jar, form) {
    if (typeof api.httpGet !== "function") throw new Error("FCA httpGet is unavailable");
    const result = await api.httpGet(url, form || {});
    return { body: typeof result === "string" ? result : String((result && result.body) || "") };
  }

  async function postFormData(url, _jar, form, customForm) {
    const merged = { ...(form || {}), ...(customForm || {}) };
    for (const value of Object.values(merged)) {
      if (isFileLike(value)) {
        throw new Error(
          "postFormData file uploads are not supported by the FCA shim (vanilla fca-unofficial has no multipart helper); send the attachment separately"
        );
      }
    }
    return post(url, _jar, merged);
  }

  return { post, get, postFormData };
}

function createCtxShim(api) {
  if (!api || typeof api !== "object") throw new TypeError("createCtxShim requires an FCA api object");
  let userID = "";
  try {
    userID = String(api.getCurrentUserID?.() || "");
  } catch (_) {
    /* best effort */
  }
  return {
    userID,
    i_userID: userID,
    jar: null, // vanilla manages its jar internally; the shim ignores this
    globalOptions: {},
    get fb_dtsg() {
      return typeof api.fb_dtsg === "string" ? api.fb_dtsg : "";
    },
    get jazoest() {
      return typeof api.jazoest === "string" ? api.jazoest : "";
    },
    lsd: "",
  };
}

module.exports = { createDefaultFuncsShim, createCtxShim, parseBody };

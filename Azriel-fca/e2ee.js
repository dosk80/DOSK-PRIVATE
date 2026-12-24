'use strict';

/**
 * fca_e2ee_adapter.js — ZAO 2.5 E2EE bridge (owned code, no bundle patches).
 *
 * Wires a logged-in `@vangbanlanhat/fca-unofficial` api to `fb-messenger-e2ee`
 * (FME) and re-exposes the surface ZAO already codes against:
 *   api.connectE2EE(devicePath) / api.disconnectE2EE()
 *   api.listenE2EE(callback) -> emitter   (MQTT + E2EE merged, FCA event shape)
 *   api.e2ee.isConnected() / api.e2ee.disconnect() / api.e2ee.onMessage(cb)
 *   api.sendMessage / setMessageReaction / unsendMessage  (routed, wrapped)
 *
 * Key facts this adapter exists to handle:
 *  - FME >=0.1.10 bundles no FCA: we pass the borrowed logged-in api via
 *    `fcaApi` and `listenFca:false` (ZAO runs the account's only MQTT
 *    listener itself; two listeners starve each other).
 *  - FME's CAT fetch reads `api.fb_dtsg`; fca-unofficial keeps the token in
 *    its internal ctx only. We resolve it (refreshFb_dtsg return value, else
 *    page scrape) and set `api.fb_dtsg`/`api.jazoest` before connectE2EE.
 *  - Noise socket drops are recovered by a serialized exponential-backoff
 *    supervisor; a dead session stops retries and emits 'zao:session_dead'.
 *
 * Intentional deviations from the old EryXenX bridge (documented in
 * MD/ZAO-2.5-MIGRATION.md): incoming E2EE media is not decoded in 2.5.0
 * (raw `e2ee.media` is carried on the event), and stopping the combined
 * listener does not disconnect E2EE (disconnectE2EE is explicit).
 */

const fs = require('fs');
const path = require('path');
const { Readable } = require('stream');
const { EventEmitter } = require('events');
const { createFastAdder } = require('./fastAdd');
const { deriveJazoest } = require('./tokens');

const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024;
const MAP_BOUND = 500;

const SESSION_DEAD_RE = /1357001|1357004|not logged in|log in to continue|please log in|session expired|checkpoint|login approval|account.*locked|retrieving userid|suspended/i;

function isSessionDeadError(err) {
  if (!err) return false;
  if (err.locked || err.suspended) return true; // vanilla fca-unofficial throw shapes
  if (err.zaoKind === 'session' || err.error === 'Not logged in' || err.error === 'not_logged_in') return true;
  if (typeof err.error === 'string' && SESSION_DEAD_RE.test(err.error)) return true;
  return SESSION_DEAD_RE.test(err.message ? err.message : String(err));
}

function extractFbDtsg(html) {
  if (!html || typeof html !== 'string') return '';
  const patterns = [
    /"DTSGInitData",\[\],\{"token":"([^"]+)"/,
    /"DTSGInitialData",\[\],\{"token":"([^"]+)"/,
    /"DTSGInitialData".*?"token":"([^"]+)"/,
    /"dtsg":\{"token":"([^"]+)"/,
    /"fb_dtsg":"([^"]+)"/,
    /name="fb_dtsg"\s+value="([^"]+)"/,
  ];
  for (const re of patterns) {
    const m = html.match(re);
    if (m) return m[1];
  }
  return '';
}

function boundedSet(map, key, value, max = MAP_BOUND) {
  if (map.size >= max && !map.has(key)) map.delete(map.keys().next().value);
  map.set(key, value);
}

function normalizeThreadId(id) {
  if (typeof id !== 'string') return id;
  const at = id.indexOf('@');
  return at === -1 ? id : id.slice(0, at);
}

function unwrapPayload(msg) {
  if (!msg || typeof msg !== 'object') return msg;
  // Catch-all listeners get {type, data}; typed listeners get data directly.
  if (msg.data && typeof msg.data === 'object' && msg.threadId === undefined && msg.senderJid === undefined) {
    return msg.data;
  }
  return msg;
}

function normalizeE2EEEvent(rawMsg, selfID) {
  const msg = unwrapPayload(rawMsg);
  if (!msg || typeof msg !== 'object') return null;

  const senderID = String(
    msg.senderId ||
    (typeof msg.senderJid === 'string' ? msg.senderJid.split('.')[0].split('@')[0] : '') ||
    ''
  );
  if (selfID && senderID && senderID === String(selfID)) return null;

  const threadID = normalizeThreadId(String(msg.threadId || msg.threadID || ''));
  const timestamp = msg.timestampMs || msg.timestamp || Date.now();

  if (msg.kind === 'reaction' || (msg.reaction && (msg.targetId || msg.messageId))) {
    return {
      type: 'message_reaction',
      threadID,
      messageID: msg.targetId || msg.messageId || msg.id || '',
      reaction: msg.reaction || '',
      senderID,
      userID: senderID,
      isE2EE: true,
      timestamp,
    };
  }

  const mentions = {};
  if (Array.isArray(msg.mentions)) {
    for (const m of msg.mentions) if (m && m.id) mentions[m.id] = m.text || '@' + m.id;
  } else if (msg.mentions && typeof msg.mentions === 'object') {
    Object.assign(mentions, msg.mentions);
  }

  const text = msg.text || msg.body || '';
  return {
    type: msg.replyTo && msg.replyTo.messageId ? 'message_reply' : 'message',
    senderID,
    threadID,
    body: String(text),
    isE2EE: true,
    isGroup: !!msg.isGroup,
    timestamp,
    messageID: msg.id || msg.messageId || '',
    attachments: [],
    mentions,
    args: String(text).trim().split(/\s+/).filter(Boolean),
    e2ee: {
      kind: msg.kind || 'text',
      media: msg.media || null,
      senderJid: msg.senderJid || null,
      chatJid: msg.chatJid || null,
    },
  };
}

async function streamToBuffer(stream, maxBytes = MAX_ATTACHMENT_BYTES) {
  if (Buffer.isBuffer(stream)) return stream;
  if (typeof stream === 'string') return fs.promises.readFile(stream);
  if (stream && typeof stream[Symbol.asyncIterator] === 'function') {
    const chunks = [];
    let total = 0;
    for await (const chunk of stream) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += buf.length;
      if (total > maxBytes) throw new Error('E2EE attachment exceeds ' + Math.round(maxBytes / (1024 * 1024)) + 'MB limit');
      chunks.push(buf);
    }
    return Buffer.concat(chunks);
  }
  throw new Error('E2EE attachment source is not a readable stream');
}

function guessMedia(buffer, fileName) {
  const name = fileName ? String(fileName) : '';
  const ext = path.extname(name).toLowerCase();
  const sniff = (mimeType, mediaType) => ({ mimeType, mediaType });

  if (buffer && buffer.length >= 4) {
    if (buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47) return sniff('image/png', 'image');
    if (buffer[0] === 0xff && buffer[1] === 0xd8) return sniff('image/jpeg', 'image');
    if (buffer.toString('ascii', 0, 3) === 'GIF') return sniff('image/gif', 'image');
    if (buffer.toString('ascii', 4, 8) === 'ftyp') return sniff('video/mp4', 'video');
    if (buffer.toString('ascii', 0, 3) === 'ID3' || (buffer[0] === 0xff && (buffer[1] & 0xe0) === 0xe0)) return sniff('audio/mpeg', 'audio');
    if (buffer.toString('ascii', 0, 4) === '%PDF') return sniff('application/pdf', 'document');
  }

  const byExt = {
    '.jpg': sniff('image/jpeg', 'image'), '.jpeg': sniff('image/jpeg', 'image'),
    '.png': sniff('image/png', 'image'), '.gif': sniff('image/gif', 'image'),
    '.webp': sniff('image/webp', 'image'), '.bmp': sniff('image/bmp', 'image'),
    '.mp4': sniff('video/mp4', 'video'), '.mov': sniff('video/quicktime', 'video'),
    '.webm': sniff('video/webm', 'video'), '.mp3': sniff('audio/mpeg', 'audio'),
    '.ogg': sniff('audio/ogg', 'audio'), '.wav': sniff('audio/wav', 'audio'), '.m4a': sniff('audio/mp4', 'audio'),
    '.pdf': sniff('application/pdf', 'document'), '.txt': sniff('text/plain', 'document'),
  };
  return byExt[ext] || sniff('application/octet-stream', 'document');
}

function createAdapter(api, options = {}) {
  if (!api || typeof api !== 'object') throw new TypeError('createAdapter requires an FCA api object');
  const log = Object.assign({ info() {}, warn() {}, error() {}, success() {} }, options.log || {});
  let FBClientClass = options.FBClientClass || null;
  const loadFBClient = () => {
    if (!FBClientClass) FBClientClass = require('fb-messenger-e2ee').FBClient;
    return FBClientClass;
  };

  const state = {
    client: null,
    connected: false,
    intentional: true,
    connecting: null,
    devicePath: null,
    userId: null,
    subscribers: new Set(),
    knownThreads: new Set(),
    knownGroups: new Set(),
    knownPlainThreads: new Set(),
    msgThread: new Map(),
    msgSenderJid: new Map(),
    seenIds: [],
    seenSet: new Set(),
    reconnectTimer: null,
    reconnectAttempt: 0,
    reconnectInFlight: false,
    reconnectGeneration: 0,
    nextDelay: null,
  };

  const selfID = () => {
    try { return String(api.getCurrentUserID?.() || ''); } catch (_) { return ''; }
  };

  function rememberSeen(key) {
    if (state.seenSet.has(key)) return false;
    state.seenSet.add(key);
    state.seenIds.push(key);
    if (state.seenIds.length > MAP_BOUND) state.seenSet.delete(state.seenIds.shift());
    return true;
  }

  function emitEvent(err, event) {
    if (!err && event && event.messageID) {
      if (!rememberSeen(String(event.threadID) + ':' + String(event.messageID))) return;
    }
    for (const cb of [...state.subscribers]) {
      try { cb(err, event); } catch (e) { log.error('E2EE subscriber failed: ' + (e && e.message)); }
    }
  }

  function trackIncoming(rawMsg) {
    const msg = unwrapPayload(rawMsg);
    if (!msg || typeof msg !== 'object') return;
    const threadID = normalizeThreadId(String(msg.threadId || msg.threadID || ''));
    if (threadID) {
      state.knownThreads.add(threadID);
      if (msg.isGroup) state.knownGroups.add(threadID);
    }
    const id = msg.id || msg.messageId;
    if (id && threadID) {
      boundedSet(state.msgThread, String(id), threadID);
      if (msg.senderJid) boundedSet(state.msgSenderJid, String(id), String(msg.senderJid));
    }
    if (msg.replyTo && msg.replyTo.messageId && threadID) {
      boundedSet(state.msgThread, String(msg.replyTo.messageId), threadID);
      if (msg.replyTo.senderJid) boundedSet(state.msgSenderJid, String(msg.replyTo.messageId), String(msg.replyTo.senderJid));
    }
  }

  function handleIncoming(rawMsg) {
    trackIncoming(rawMsg);
    const event = normalizeE2EEEvent(rawMsg, selfID());
    if (event) emitEvent(null, event);
  }

  // ---- fb_dtsg resolution (the CAT bootstrap fix, as owned code) ----
  async function resolveDtsg() {
    if (typeof api.fb_dtsg === 'string' && api.fb_dtsg.length > 0) return api.fb_dtsg;

    if (typeof api.refreshFb_dtsg === 'function') {
      try {
        const res = await api.refreshFb_dtsg();
        const token = res && res.data && res.data.fb_dtsg ? res.data.fb_dtsg : (res && res.fb_dtsg) || '';
        if (token) {
          api.fb_dtsg = token;
          api.jazoest = (res.data && res.data.jazoest) || deriveJazoest(token);
          return token;
        }
      } catch (_) { /* fall through to the page scrape */ }
    }

    if (typeof api.httpGet === 'function') {
      try {
        const page = await api.httpGet('https://www.facebook.com/');
        const html = typeof page === 'string' ? page : String((page && page.body) || '');
        const token = extractFbDtsg(html);
        if (token) {
          api.fb_dtsg = token;
          api.jazoest = deriveJazoest(token);
          return token;
        }
      } catch (_) { /* reported by caller */ }
    }
    return '';
  }

  function appStateHasEssentials(list) {
    if (!Array.isArray(list)) return false;
    const keys = new Set(list.map((c) => String((c && (c.key || c.name)) || '').toLowerCase()).filter(Boolean));
    return (keys.has('c_user') || keys.has('i_user')) && keys.has('xs');
  }

  function warnIfLiveAppStateDegraded() {
    try {
      if (appStateHasEssentials(api.getAppState?.())) return;
      const p = options.appStatePath || path.join(process.cwd(), 'appstate.json');
      const disk = JSON.parse(fs.readFileSync(p, 'utf8'));
      if (appStateHasEssentials(disk)) {
        log.warn('E2EE live getAppState() lacks c_user/xs; the borrowed session may still bootstrap, but check appstate.json freshness.');
      }
    } catch (_) { /* best-effort diagnostic only */ }
  }

  // ---- reconnect supervisor (serialized, generation-guarded) ----
  function scheduleReconnect(delay) {
    if (state.intentional || state.reconnectTimer || state.reconnectInFlight) return;
    state.reconnectTimer = setTimeout(async () => {
      state.reconnectTimer = null;
      if (state.intentional || state.reconnectInFlight || !state.client) return;
      state.reconnectInFlight = true;
      const generation = state.reconnectGeneration;
      try {
        await resolveDtsg();
        await state.client.connectE2EE(state.devicePath, state.userId);
        if (generation !== state.reconnectGeneration || state.intentional) {
          try { await state.client.disconnect(); } catch (_) {}
          return;
        }
        state.connected = true;
        state.reconnectAttempt = 0;
        log.success('E2EE Noise WebSocket reconnected.');
      } catch (err) {
        if (isSessionDeadError(err)) {
          state.connected = false;
          log.error('E2EE reconnect stopped: session is no longer valid (' + (err && err.message) + ')');
          try { process.emit('zao:session_dead', { source: 'e2ee_reconnect', error: err, message: err && err.message }); } catch (_) {}
        } else {
          state.reconnectAttempt += 1;
          const exponent = Math.min(state.reconnectAttempt - 1, 8);
          const base = Math.min(5 * 60 * 1000, 5000 * (2 ** exponent));
          state.nextDelay = Math.round(base * (0.9 + Math.random() * 0.2));
          log.error('E2EE reconnect attempt ' + state.reconnectAttempt + ' failed: ' + (err && err.message) + '; retrying in ' + Math.round(state.nextDelay / 1000) + 's');
        }
      } finally {
        state.reconnectInFlight = false;
        if (state.nextDelay && !state.intentional) {
          const next = state.nextDelay;
          state.nextDelay = null;
          scheduleReconnect(next);
        }
      }
    }, Math.max(250, delay));
    if (state.reconnectTimer.unref) state.reconnectTimer.unref();
  }

  function attachClientListeners(client) {
    client.onEvent('e2ee_message', handleIncoming);
    client.onEvent('e2ee_reaction', handleIncoming);
    client.onEvent('disconnected', () => {
      if (state.intentional || !state.connected) return;
      state.connected = false;
      log.warn('E2EE Noise WebSocket disconnected; scheduling automatic recovery.');
      scheduleReconnect(5000);
    });
    client.onEvent('error', (err) => {
      const e = unwrapPayload(err);
      log.error('E2EE client error: ' + ((e && (e.message || e.data?.message)) || String(err)));
      if (!state.intentional && state.connected && isSessionDeadError(e)) {
        state.connected = false;
        try { process.emit('zao:session_dead', { source: 'e2ee_error', error: e }); } catch (_) {}
      }
    });
  }

  // Boundary instrumentation for ICDC registration (diagnosed live
  // 2026-12-12: "HTTP error 404" during fresh-device registration on a
  // Railway host). Log each ICDC step + cookie/dtsg/device context so
  // the failing step (fb_icdc_fetch vs fb_register_v2) is identifiable
  // from the deploy log alone. Values are never logged — lengths/names only.
  function instrumentICDC(client) {
    try {
      const svc = client && client.controller && client.controller.icdcService;
      if (!svc || typeof svc.post !== 'function' || svc.__zaoIcdcLogged) return;
      const origPost = svc.post.bind(svc);
      svc.post = async (endpoint, body) => {
        svc.__zaoLastIcdcEndpoint = endpoint;
        log.info('ICDC step starting: POST ' + endpoint);
        try {
          const res = await origPost(endpoint, body);
          let detail = '';
          try {
            if (endpoint.includes('icdc_fetch') && res && typeof res === 'object') {
              detail = ' innerStatus=' + res.status + ' existingDevices=' + ((res.device_identities || []).length) + ' icdc_seq=' + (res.icdc_seq !== undefined ? res.icdc_seq : 'n/a');
            } else if (endpoint.includes('fb_register') && res && typeof res === 'object') {
              detail = ' innerStatus=' + res.status + ' wa_device_id=' + (res.wa_device_id !== undefined ? res.wa_device_id : 'n/a');
            }
          } catch (_) {}
          log.info('ICDC step OK: POST ' + endpoint + detail);
          return res;
        } catch (e) {
          log.error('ICDC step FAILED: POST ' + endpoint + ' -> ' + (e && e.message ? e.message : String(e)));
          throw e;
        }
      };
      svc.__zaoIcdcLogged = true;
      // fb_icdc_fetch returns HTTP 404 live (verified 2026-12-12 on two
      // accounts, local + Railway) under the stock 0.1.12 flow. Default:
      // try stock register, and if its fetch step 404s, fall back to the
      // bare register POST in the same attempt. ZAO_E2EE_ICDC_SIMPLE=1
      // skips the fetch entirely; =0 disables the fallback (stock only).
      if (process.env.ZAO_E2EE_ICDC_SIMPLE === '1') {
        applySimpleICDCRegister(svc);
        log.warn('ICDC simple-register override ENABLED (ZAO_E2EE_ICDC_SIMPLE=1): skipping fb_icdc_fetch + identity list');
      } else if (process.env.ZAO_E2EE_ICDC_SIMPLE !== '0') {
        applyICDCFetchFallback(svc, log);
      }
    } catch (_) { /* instrumentation must never break connect */ }
  }

  function logConnectContext(deviceStorePath, token) {
    try {
      let cookieNames = [];
      try {
        const list = api.getAppState?.() || [];
        cookieNames = list.map((c) => String((c && (c.key || c.name)) || '?'));
      } catch (_) {}
      let hasStore = false;
      let hasJidDevice = false;
      try {
        const j = JSON.parse(fs.readFileSync(deviceStorePath, 'utf8'));
        hasStore = true;
        hasJidDevice = !!(j.jid_device || j.jidDevice);
      } catch (_) {}
      log.info('E2EE connect context: cookies=' + cookieNames.length + ' [' + cookieNames.join(',') + '] fb_dtsgLen=' + String(token || '').length + ' deviceStore=' + (hasStore ? (hasJidDevice ? 'registered' : 'fresh/unregistered') : 'none'));
    } catch (_) { /* diagnostic only */ }
  }

  async function doConnect(deviceStorePath) {
    warnIfLiveAppStateDegraded();
    const FBClient = loadFBClient();
    const client = new FBClient({ fcaApi: api, listenFca: false, platform: 'facebook' });
    state.client = client;
    attachClientListeners(client);
    instrumentICDC(client);

    const connectResult = await client.connect();
    const userId = (connectResult && connectResult.userId) || selfID();

    const token = await resolveDtsg();
    if (!token) {
      const err = new Error('Failed to extract CAT token: Facebook session is not logged in (1357001)');
      err.zaoKind = 'session';
      throw err;
    }
    logConnectContext(deviceStorePath, token);

    await client.connectE2EE(deviceStorePath, userId);
    state.connected = true;
    state.intentional = false;
    state.devicePath = deviceStorePath;
    state.userId = userId;
    state.reconnectAttempt = 0;
    return { userId };
  }

  function connectE2EE(deviceStorePath) {
    if (state.connecting) return state.connecting;
    if (state.connected) return Promise.resolve({ userId: state.userId });
    state.intentional = false;
    const p = doConnect(deviceStorePath || path.join(process.cwd(), '.nexca', 'e2ee_device.json'))
      .catch((err) => { state.connected = false; throw err; })
      .finally(() => { if (state.connecting === p) state.connecting = null; });
    state.connecting = p;
    return p;
  }

  async function disconnectE2EE() {
    state.intentional = true;
    state.connected = false;
    state.reconnectGeneration += 1;
    if (state.reconnectTimer) { clearTimeout(state.reconnectTimer); state.reconnectTimer = null; }
    const client = state.client;
    state.client = null;
    if (client) {
      try { await client.disconnect(); } catch (_) { /* best-effort */ }
    }
  }

  // ---- combined listener (MQTT plaintext + E2EE, one callback) ----
  function listenE2EE(callback) {
    const emitter = new EventEmitter();
    let stopped = false;
    let mqttHandle = null;

    const deliver = (err, event, fromE2EE) => {
      if (stopped) return;
      // Learn plaintext transport per thread from MQTT events (vanilla
      // sets isGroup on message deltas). Plaintext evidence overrides any
      // earlier E2EE heuristic for that thread; E2EE arrivals re-add it
      // via trackIncoming. This is what keeps group/DM replies on the
      // transport the thread actually uses.
      if (!fromE2EE && event && event.threadID && typeof event.isGroup === 'boolean') {
        const tid = String(event.threadID);
        if (event.isGroup) state.knownGroups.add(tid);
        state.knownPlainThreads.add(tid);
        state.knownThreads.delete(tid);
      }
      if (err) {
        if (typeof callback === 'function') return callback(err, null);
        return emitter.emit('error', err);
      }
      // E2EE-sourced events were already de-duped in emitEvent; MQTT events
      // arriving here directly still need the check.
      if (!fromE2EE && event && event.messageID) {
        if (!rememberSeen(String(event.threadID) + ':' + String(event.messageID))) return;
      }
      if (typeof callback === 'function') return callback(null, event);
      emitter.emit('message', event);
    };

    const subscriber = (err, event) => deliver(err, event, true);
    state.subscribers.add(subscriber);
    state.mqttDeliver = deliver;

    try {
      if (typeof api.listenMqtt === 'function') mqttHandle = api.listenMqtt(deliver);
    } catch (err) {
      deliver(err, null);
    }
    state.mqttHandle = mqttHandle;
    if (!state.connected) log.warn('listenE2EE attached before E2EE connect; encrypted DMs will arrive once connectE2EE completes.');

    const stop = () => {
      if (stopped) return;
      stopped = true;
      state.subscribers.delete(subscriber);
      if (state.mqttDeliver === deliver) {
        state.mqttDeliver = null;
        state.mqttHandle = null;
      }
      try {
        if (mqttHandle && typeof mqttHandle.stopListening === 'function') mqttHandle.stopListening(() => {});
        else if (typeof api.stopListening === 'function') api.stopListening(() => {});
      } catch (_) { /* best-effort */ }
    };
    emitter.stopListening = (cb) => { stop(); if (typeof cb === 'function') cb([]); };
    emitter.stopListeningAsync = async () => { stop(); };
    emitter.stop = async () => { stop(); };
    emitter.close = async () => { stop(); };
    return emitter;
  }

  function onMessage(cb) {
    state.subscribers.add(cb);
    return () => state.subscribers.delete(cb);
  }

  /**
   * Online-presence toggle. Vanilla fca-unofficial publishes
   * /foreground_state {foreground: globalOptions.online} only when its
   * MQTT client (re)connects, and its api exposes no mqttClient — so the
   * fork-era trick (publish via api.ctx.mqttClient after setOptions)
   * cannot work. Owned-code equivalent: store the option, then restart
   * the MQTT transport this adapter owns so the new connect republishes
   * presence. E2EE (Noise socket) is unaffected. Returns true when a
   * restart happened, false when the option was only stored.
   */
  async function setPresenceOnline(online) {
    const isOnline = Boolean(online);
    try { api.setOptions?.({ online: isOnline }); } catch (_) { /* stored best-effort */ }
    if (!state.mqttDeliver || typeof api.listenMqtt !== 'function') return false;
    try {
      const old = state.mqttHandle;
      if (old && typeof old.stopListening === 'function') {
        try { old.stopListening(() => {}); } catch (_) { /* best-effort */ }
      }
      state.mqttHandle = api.listenMqtt(state.mqttDeliver);
      log.info('Presence ' + (isOnline ? 'online' : 'offline') + ' republished via MQTT reconnect.');
      return true;
    } catch (e) {
      log.error('Presence republish failed: ' + (e && e.message ? e.message : String(e)));
      return false;
    }
  }

  // ---- send routing ----
  const originalSend = typeof api.sendMessage === 'function' ? api.sendMessage.bind(api) : null;

  function shouldRouteE2EE(threadID) {
    if (!state.connected || !state.client) return false;
    const tid = String(threadID);
    if (!tid || tid === selfID()) return false;
    // Transport evidence wins: threads seen arriving over plaintext MQTT
    // (groups AND DMs) reply over plaintext — routing them via the Noise
    // socket makes replies invisible to plaintext threads (seen live:
    // group commands stopped responding once E2EE connected).
    if (state.knownPlainThreads.has(tid)) return false;
    if (state.knownThreads.has(tid)) return true;
    if (state.knownGroups.has(tid)) return false;
    // Unknown thread: a bare numeric id is DM-like. E2EE-first with
    // plaintext fallback for text covers first-contact DMs.
    return /^\d+$/.test(tid);
  }

  async function sendViaE2EE(message, threadID, replyToMessageId) {
    const client = state.client;
    const text = typeof message === 'string' ? message : (message && message.body != null ? String(message.body) : '');
    const attachment = message && typeof message === 'object' ? message.attachment || null : null;
    const tid = String(threadID);
    const replyToSenderJid = replyToMessageId ? (state.msgSenderJid.get(String(replyToMessageId)) || undefined) : undefined;

    if (!attachment) {
      const result = await client.sendMessage({ threadId: tid, text, replyToMessageId, replyToSenderJid });
      if (result && result.messageId) boundedSet(state.msgThread, String(result.messageId), tid);
      state.knownThreads.add(tid);
      return result;
    }

    const list = Array.isArray(attachment) ? attachment : [attachment];
    const results = [];
    for (const item of list) {
      const data = await streamToBuffer(item);
      let fileName = item && item.path ? path.basename(String(item.path)) : '';
      const guessed = guessMedia(data, fileName);
      if (!fileName) fileName = 'file.' + (guessed.mimeType.split('/')[1] || 'bin');
      const input = { threadId: tid, data, fileName, mimeType: guessed.mimeType, caption: text || undefined, replyToMessageId, replyToSenderJid };
      let result;
      if (typeof client.sendImage === 'function' && guessed.mediaType === 'image') result = await client.sendImage(input);
      else if (typeof client.sendVideo === 'function' && guessed.mediaType === 'video') result = await client.sendVideo(input);
      else if (typeof client.sendAudio === 'function' && guessed.mediaType === 'audio') result = await client.sendAudio(input);
      else result = await client.sendFile(input);
      if (result && result.messageId) boundedSet(state.msgThread, String(result.messageId), tid);
      results.push(result);
    }
    state.knownThreads.add(tid);
    return results.length === 1 ? results[0] : results;
  }

  async function routedSend(message, threadID, replyToMessageId) {
    if (!originalSend) throw new Error('FCA sendMessage is unavailable');
    // Vanilla signature: sendMessage(msg, threadID, callback, replyToMessage).
    // Passing replyTo as the 3rd arg triggers vanilla's string-callback
    // shift (noop callback -> promise never settles -> handler 20s timeout).
    if (!shouldRouteE2EE(threadID)) return originalSend(message, threadID, undefined, replyToMessageId);

    const hasAttachment = message && typeof message === 'object' && !!message.attachment;
    try {
      return await sendViaE2EE(message, threadID, replyToMessageId);
    } catch (err) {
      // Attachments must never silently fall back to plaintext (the server
      // strips attachment_fbids from the E2EE envelope and drops them).
      if (hasAttachment) throw err;
      log.warn('E2EE send failed for thread ' + threadID + ' (' + (err && err.message) + '); falling back to plaintext send.');
      return originalSend(message, threadID, undefined, replyToMessageId);
    }
  }

  function sendMessage(message, threadID, callback, replyToMessageID) {
    let cb = callback;
    let replyTo = replyToMessageID;
    if (typeof cb === 'string') { replyTo = cb; cb = undefined; }
    const promise = routedSend(message, threadID, replyTo);
    if (typeof cb === 'function') {
      promise.then((r) => cb(null, r)).catch((e) => cb(e));
      return undefined;
    }
    return promise;
  }

  // ---- reaction / unsend routing ----
  const originalReact = typeof api.setMessageReaction === 'function' ? api.setMessageReaction.bind(api) : null;
  function setMessageReaction(reaction, messageID, callback, fourthArg) {
    const threadId = state.msgThread.get(String(messageID)) || (typeof fourthArg === 'string' ? fourthArg : null);
    if (state.connected && state.client && typeof state.client.sendReaction === 'function' && threadId && reaction) {
      const promise = state.client.sendReaction({
        messageId: String(messageID),
        reaction: String(reaction),
        threadId: String(threadId),
        senderJid: state.msgSenderJid.get(String(messageID)) || undefined,
      });
      if (typeof callback === 'function') {
        promise.then(() => callback(null)).catch((e) => callback(e));
        return undefined;
      }
      return promise;
    }
    if (!originalReact) throw new Error('FCA setMessageReaction is unavailable');
    return originalReact(reaction, messageID, callback, fourthArg);
  }

  const originalUnsend = typeof api.unsendMessage === 'function' ? api.unsendMessage.bind(api) : null;
  function unsendMessage(messageID, threadID, callback) {
    const tid = String(threadID || state.msgThread.get(String(messageID)) || '');
    if (state.connected && state.client && typeof state.client.unsendMessage === 'function' && tid && state.knownThreads.has(tid)) {
      const promise = state.client.unsendMessage({ messageId: String(messageID), threadId: tid });
      if (typeof callback === 'function') {
        promise.then(() => callback(null)).catch((e) => callback(e));
        return undefined;
      }
      return promise;
    }
    if (!originalUnsend) throw new Error('FCA unsendMessage is unavailable');
    return originalUnsend(messageID, threadID, callback);
  }

  // Vanilla stopListenMqtt() returns a REJECTED promise when no MQTT
  // client exists (even with a callback). FME's disconnect calls it
  // floating (gateway.stop), producing an unhandled rejection on every
  // failed E2EE attempt (seen live 2026-12-12). Sink the rejection while
  // preserving callback delivery exactly as the original behaves.
  function sinkStopListenMqtt() {
    if (api.__zaoStopListenSink || typeof api.stopListenMqtt !== 'function') return;
    const original = api.stopListenMqtt;
    api.stopListenMqtt = function sinkWrapper(callback) {
      let result;
      try {
        result = original.call(api, callback);
      } catch (_) {
        return Promise.resolve();
      }
      return Promise.resolve(result).catch(() => {});
    };
    api.__zaoStopListenSink = true;
  }

  // Vanilla sendTypingIndicator signature is (sendTyping, threadID, cb,
  // isGroup) — boolean FIRST. ZAO/fork callers use (threadID, isTyping).
  // Passing fork-order to vanilla publishes typing for thread "true" and
  // throws "requires threadID" on clear (false as threadID). Normalize
  // here, sniffing arg types so vanilla-order callers pass through, and
  // route known E2EE threads to FME's sendTyping.
  const originalTyping = typeof api.sendTypingIndicator === 'function'
    ? api.sendTypingIndicator.bind(api)
    : null;
  function wrapSendTypingIndicator() {
    if (!originalTyping || api.__zaoTypingWrapped) return;
    api.sendTypingIndicator = function sendTypingIndicator(a, b, callback, isGroup) {
      if (typeof a === 'boolean') {
        // Already vanilla order: (sendTyping, threadID, callback, isGroup)
        return originalTyping(a, b, callback, isGroup);
      }
      const threadID = a;
      const isTyping = Boolean(b);
      const tid = String(threadID || '');
      if (state.connected && state.client && typeof state.client.sendTyping === 'function' &&
          tid && shouldRouteE2EE(tid)) {
        const promise = state.client.sendTyping({ threadId: tid, isTyping });
        if (typeof callback === 'function') {
          promise.then((r) => callback(null, r)).catch((e) => callback(e));
          return undefined;
        }
        return promise;
      }
      return originalTyping(isTyping, threadID, callback, isGroup);
    };
    api.__zaoTypingWrapped = true;
  }

  function attach() {
    sinkStopListenMqtt();
    api.connectE2EE = connectE2EE;
    api.disconnectE2EE = disconnectE2EE;
    api.listenE2EE = listenE2EE;
    api.setPresenceOnline = setPresenceOnline;
    api.e2ee = {
      isConnected: () => state.connected,
      disconnect: disconnectE2EE,
      onMessage,
    };
    if (originalSend) api.sendMessage = sendMessage;
    if (originalReact) api.setMessageReaction = setMessageReaction;
    if (originalUnsend) api.unsendMessage = unsendMessage;
    wrapSendTypingIndicator();
    // Fast MQTT addUserToGroup (AddLock hot path): port of @yassinsan/fca's
    // Lightspeed add (see fast_add.js). The vanilla HTTP method is captured
    // first and injected as the fallback, then api.addUserToGroup is
    // REPLACED by the fast version so every caller benefits. Listeners
    // wanting the raw HTTP method can use api.addUserToGroupHttp.
    try {
      const originalAdd = typeof api.addUserToGroup === 'function' ? api.addUserToGroup.bind(api) : null;
      const fastAdder = createFastAdder(api, {
        log,
        fallbackAdd: originalAdd,
        // Optimistic by default (resolve on broker ack, verify in the
        // background); ZAO_FASTADD_OPTIMISTIC=0 restores awaiting /ls_resp.
        optimistic: process.env.ZAO_FASTADD_OPTIMISTIC !== '0',
        onVerify: (verdict) => {
          if (!verdict.ok) {
            log.warn('fast_add: server rejected add of ' + verdict.uids.join(',') + ' to ' + verdict.threadID + ' after optimistic ack');
          }
          try { process.emit('zao:fastadd_verify', verdict); } catch (_) {}
        },
      });
      fastAdder.installMqttCapture(require('mqtt'));
      if (originalAdd) {
        api.addUserToGroupHttp = originalAdd;
        api.addUserToGroup = function addUserToGroupFast(userID, threadID, callback) {
          const promise = fastAdder.addMany(userID, threadID);
          if (typeof callback === 'function') {
            promise.then((r) => callback(null, r), (e) => callback(e));
            return undefined;
          }
          return promise;
        };
      }
      api.fastAddUserToGroup = (uid, threadID) => fastAdder.add(uid, threadID);
      adapterApi._fastAdder = fastAdder;
    } catch (e) {
      log.warn('fastAddUserToGroup unavailable: ' + (e && e.message ? e.message : String(e)));
    }
    api.__zaoE2EEAdapter = adapterApi;
    return adapterApi;
  }

  const adapterApi = {
    attach,
    connectE2EE,
    disconnectE2EE,
    listenE2EE,
    setPresenceOnline,
    isConnected: () => state.connected,
    _state: state,
  };
  return adapterApi;
}

/**
 * Replace an ICDCService's register() with the bare-POST variant (no
 * fb_icdc_fetch, no signed identity list), matching upstream's newer
 * unreleased icdc.service.ts. Exists because fb_icdc_fetch 404s live
 * (2026-12-12, local + Railway) under the stock 0.1.12 flow. Uses the
 * service's own post() so adapter step-logging still applies.
 * Returns true if applied.
 */
async function simpleRegister(svc, fbid, fbCat, appId, deviceStore) {
  const form = new URLSearchParams();
  form.set('fbid', fbid);
  form.set('fb_cat', fbCat);
  form.set('app_id', appId);
  form.set('device_id', deviceStore.facebookUUID);

  const regIdBuf = Buffer.alloc(4);
  regIdBuf.writeUInt32BE(deviceStore.registrationId);
  form.set('e_regid', regIdBuf.toString('base64'));
  form.set('e_keytype', Buffer.from([0x05]).toString('base64')); // DJB_TYPE
  form.set('e_ident', deviceStore.getIdentityPublicKey().toString('base64'));

  const skeyIdBuf = Buffer.alloc(4);
  skeyIdBuf.writeUInt32BE(deviceStore.signedPreKeyId);
  form.set('e_skey_id', skeyIdBuf.subarray(1).toString('base64'));
  form.set('e_skey_val', deviceStore.getSignedPreKeyPublicKey().toString('base64'));
  form.set('e_skey_sig', deviceStore.signedPreKeySig.toString('base64'));

  const resp = await svc.post('fb_register_v2', form);
  if (!resp || resp.status !== 200) {
    throw new Error('ICDC register failed with status ' + (resp && resp.status));
  }
  return resp.wa_device_id;
}

function applySimpleICDCRegister(svc) {
  if (!svc || typeof svc.post !== 'function') return false;
  svc.register = (fbid, fbCat, appId, deviceStore) => simpleRegister(svc, fbid, fbCat, appId, deviceStore);
  return true;
}

/**
 * Wrap stock register(): if it fails at the fb_icdc_fetch step (the
 * endpoint 404s live), retry registration with the bare POST in the same
 * attempt. Other failures propagate unchanged. Tracking relies on the
 * adapter's post() wrapper recording svc.__zaoLastIcdcEndpoint; the
 * error-message check covers callers that throw fetch errors directly.
 * Returns true if applied.
 */
function applyICDCFetchFallback(svc, log = {}) {
  if (!svc || typeof svc.post !== 'function' || typeof svc.register !== 'function' || svc.__zaoIcdcFallback) return false;
  const originalRegister = svc.register.bind(svc);
  svc.register = async (...args) => {
    try {
      return await originalRegister(...args);
    } catch (e) {
      const msg = e && e.message ? e.message : String(e);
      const fromFetch = /fb_icdc_fetch/.test(msg) ||
        (svc.__zaoLastIcdcEndpoint === 'fb_icdc_fetch' && /HTTP error 404/.test(msg));
      if (!fromFetch) throw e;
      try { log.warn && log.warn('ICDC fb_icdc_fetch unavailable (' + msg + '); falling back to bare fb_register_v2'); } catch (_) {}
      return simpleRegister(svc, ...args);
    }
  };
  svc.__zaoIcdcFallback = true;
  return true;
}

function install(api, options = {}) {
  if (api && api.__zaoE2EEAdapter) return api.__zaoE2EEAdapter;
  const adapterApi = createAdapter(api, options);
  adapterApi.attach();
  return adapterApi;
}

module.exports = {
  createAdapter,
  install,
  normalizeE2EEEvent,
  extractFbDtsg,
  deriveJazoest,
  isSessionDeadError,
  streamToBuffer,
  guessMedia,
  applySimpleICDCRegister,
  applyICDCFetchFallback,
  // exported for tests / advanced wiring
  _normalizeThreadId: normalizeThreadId,
};

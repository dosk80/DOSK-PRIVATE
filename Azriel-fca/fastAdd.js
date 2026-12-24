'use strict';

/**
 * fast_add.js — ported + improved addUserToGroup for ZAO 2.5.
 *
 * Source: @yassinsan/fca src/api/messaging/addUserToGroup.js (the MQTT
 * Lightspeed implementation): publish /ls_req (label 23 add-participant)
 * over the already-open chat socket and resolve on the matching /ls_resp.
 * Vanilla fca-unofficial only has the slow HTTP /messaging/send/ version.
 *
 * Improvements over the fork original:
 *  - timeout: the fork leaks its `message` listener forever when
 *    /ls_resp never arrives; here every path clears the listener + timer
 *  - checks mqttClient.connected, not just existence
 *  - batches several uids into ONE task (contact_ids array)
 *  - detects error payloads in /ls_resp instead of resolving blindly
 *  - reports { via, ms } for real latency numbers in logs
 *  - optimistic mode: resolve right after the socket write (no PUBACK /
 *    /ls_resp wait), keep listening in the background to log the server's
 *    verdict and report it through options.onVerify (adapter defaults
 *    this ON; disable with ZAO_FASTADD_OPTIMISTIC=0 to await the /ls_resp
 *    round-trip)
 *  - automatic HTTP fallback (injected original), so no failure mode is
 *    worse than the vanilla call it replaces
 */

const LS_VERSION_ID = '24502707779384158';
const LS_APP_ID = '772021112871879';
const DEFAULT_TIMEOUT_MS = 800;
const DEFAULT_VERIFY_MS = 8000;
const FALLBACK_TIMEOUT_MS = 2500;
const CAPTURE_TOPICS = new Set(['/messenger_sync_create_queue', '/messenger_sync_get_diffs', '/foreground_state']);

// Same construction as vanilla utils.generateOfflineThreadingID:
// binary concat of Date.now() with a 22-bit random suffix.
function generateOfflineThreadingID() {
  const rand = Math.floor(Math.random() * 4294967295) & 0x3fffff;
  return ((BigInt(Date.now()) << 22n) | BigInt(rand)).toString();
}

function buildLsAddRequest({ uid, uids, threadID, requestId, taskId, otid }) {
  const contacts = (Array.isArray(uids) ? uids : [uids !== undefined ? uids : uid])
    .map(String)
    .filter(Boolean);
  const payload = {
    epoch_id: String(otid),
    tasks: [
      {
        failure_count: null,
        label: '23',
        payload: JSON.stringify({
          thread_key: String(threadID),
          contact_ids: contacts,
          sync_group: 1,
        }),
        queue_name: String(threadID),
        task_id: taskId,
      },
    ],
    version_id: LS_VERSION_ID,
  };
  const form = JSON.stringify({
    app_id: LS_APP_ID,
    payload: JSON.stringify(payload),
    request_id: requestId,
    type: 3,
  });
  return { form, requestId, contacts };
}

function parseLsResp(message, requestId) {
  try {
    const text = Buffer.isBuffer(message) ? message.toString() : String(message || '');
    const jsonMsg = JSON.parse(text);
    if (!jsonMsg || jsonMsg.request_id !== requestId) return null;
    try { return JSON.parse(jsonMsg.payload); } catch (_) { return jsonMsg.payload; }
  } catch (_) {
    return null;
  }
}

/** Best-effort error detection for the Lightspeed response payload. */
function hasLsError(payload) {
  if (!payload || typeof payload !== 'object') return false;
  if (payload.error || payload.error_code || payload.failed) return true;
  const task = Array.isArray(payload.tasks) ? payload.tasks[0] : null;
  return Boolean(task && (task.error_code || task.error || task.failed));
}

function shortJson(value, max = 200) {
  try { return JSON.stringify(value).slice(0, max); } catch (_) { return String(value).slice(0, max); }
}

function createFastAdder(api, options = {}) {
  const log = Object.assign({ info() {}, warn() {}, error() {} }, options.log || {});
  const timeoutMs = Math.max(50, Number(options.timeoutMs) || DEFAULT_TIMEOUT_MS);
  const verifyMs = Math.max(timeoutMs, Number(options.verifyMs) || DEFAULT_VERIFY_MS);
  const fallbackTimeoutMs = Math.max(200, Number(options.fallbackTimeoutMs) || FALLBACK_TIMEOUT_MS);
  const optimistic = Boolean(options.optimistic);
  const fallbackAdd = typeof options.fallbackAdd === 'function' ? options.fallbackAdd : null;
  let mqttClient = null;
  let reqCounter = Math.floor(Math.random() * 100000) + 1;
  let taskCounter = Math.floor(Math.random() * 100000) + 1;
  let captureInstalled = false;

  function captureMqttClient(client) {
    if (!client || typeof client.publish !== 'function') return;
    mqttClient = client;
    // One listener per in-flight add shares this client; bound once here
    // instead of on every add (ported from the newer fca-unofficial).
    try { if (typeof client.setMaxListeners === 'function') client.setMaxListeners(0); } catch (_) {}
  }

  function getMqttClient() {
    return mqttClient;
  }

  function installMqttCapture(mqttModule) {
    if (captureInstalled) return false;
    try {
      const Client = mqttModule && mqttModule.Client;
      if (!Client || !Client.prototype || typeof Client.prototype.publish !== 'function') return false;
      const original = Client.prototype.publish;
      Client.prototype.publish = function zaoCapturePublish(topic, ...rest) {
        if (CAPTURE_TOPICS.has(topic)) captureMqttClient(this);
        return original.call(this, topic, ...rest);
      };
      captureInstalled = true;
      return true;
    } catch (e) {
      log.warn('fast_add: MQTT capture install failed: ' + (e && e.message));
      return false;
    }
  }

  function vanillaAdd(uids, threadID) {
    return new Promise((resolve, reject) => {
      const fn = fallbackAdd || (api && api.addUserToGroup);
      if (typeof fn !== 'function') return reject(new Error('addUserToGroup غير مدعوم'));
      let finished = false;
      const timer = setTimeout(() => {
        if (finished) return;
        finished = true;
        const err = new Error('addUserToGroup timeout');
        err.code = 'ADD_TIMEOUT';
        reject(err);
      }, fallbackTimeoutMs);
      const done = (error) => {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        if (error) reject(error);
        else resolve({ via: 'http-fallback' });
      };
      try {
        const ret = fn.call(api, uids.map(String), String(threadID), done);
        if (ret && typeof ret.then === 'function') ret.then(() => done(), done);
      } catch (e) {
        done(e);
      }
    });
  }

  function mqttAddMany(uids, threadID) {
    const t0 = Date.now();
    return new Promise((resolve, reject) => {
      const client = mqttClient;
      if (!client || typeof client.publish !== 'function' || typeof client.on !== 'function') {
        return reject(new Error('MQTT client not captured'));
      }
      if (client.connected === false) {
        return reject(new Error('MQTT client is not connected'));
      }
      const requestId = ++reqCounter;
      const taskId = ++taskCounter;
      const { form } = buildLsAddRequest({
        uids, threadID, requestId, taskId, otid: generateOfflineThreadingID(),
      });

      let settled = false;
      let listening = true;
      const stopListening = () => {
        if (!listening) return;
        listening = false;
        clearTimeout(timer);
        try { client.removeListener('message', handler); } catch (_) {}
      };
      const settle = (fn, value) => {
        if (settled) return;
        settled = true;
        fn(value);
      };
      const handler = (topic, message) => {
        if (topic !== '/ls_resp') return;
        const payload = parseLsResp(message, requestId);
        if (payload === null) return;
        const failed = hasLsError(payload);
        if (settled) {
          // Optimistic background-verification phase.
          if (failed) log.warn('fast_add: optimistic add rejected by server: ' + shortJson(payload));
          else log.info('fast_add: optimistic add confirmed by server');
          try {
            if (typeof options.onVerify === 'function') {
              options.onVerify({ ok: !failed, uids: uids.map(String), threadID: String(threadID), payload });
            }
          } catch (_) { /* verification hook must never throw */ }
          stopListening();
          return;
        }
        if (failed) {
          settle(reject, Object.assign(new Error('LS add rejected: ' + shortJson(payload)), { payload }));
          stopListening();
          return;
        }
        settle(resolve, { via: 'mqtt', response: payload });
        stopListening();
      };
      const timer = setTimeout(() => {
        if (settled) {
          log.warn('fast_add: optimistic add unverified (no /ls_resp within ' + verifyMs + 'ms)');
          try {
            if (typeof options.onVerify === 'function') {
              options.onVerify({ ok: false, timeout: true, uids: uids.map(String), threadID: String(threadID) });
            }
          } catch (_) { /* hook must never throw */ }
          stopListening();
          return;
        }
        settle(reject, new Error('fast addUserToGroup LS timeout after ' + timeoutMs + 'ms'));
        stopListening();
      }, optimistic ? verifyMs : timeoutMs);

      try {
        client.on('message', handler);
        // QoS 0 in optimistic mode: no outgoing-store entry and no PUBACK to
        // track, so publish() is just encode + socket write. The /ls_resp
        // verdict (or its verify timeout) still catches lost frames.
        const publishAck = new Promise((res, rej) => {
          client.publish('/ls_req', form, { qos: optimistic ? 0 : 1, retain: false }, (err) => (err ? rej(err) : res()));
        });
        if (optimistic) {
          // Resolve immediately after the socket write: the PUBACK from the
          // broker is a full network round-trip (~200ms) and adds nothing we
          // act on synchronously. Ack errors and the /ls_resp verdict are
          // handled in the background. ms is measured HERE so the reported
          // number excludes the caller's await resumption.
          settle(resolve, { via: 'mqtt-optimistic', ms: Date.now() - t0 });
          publishAck.catch((err) => {
            log.warn('fast_add: optimistic publish ack failed: ' + (err && err.message ? err.message : String(err)));
            try {
              if (typeof options.onVerify === 'function') {
                options.onVerify({ ok: false, uids: uids.map(String), threadID: String(threadID), error: err });
              }
            } catch (_) { /* hook must never throw */ }
            stopListening();
          });
        } else {
          publishAck.catch((err) => {
            settle(reject, err);
            stopListening();
          });
        }
      } catch (e) {
        settle(reject, e);
        stopListening();
      }
    });
  }

  async function addMany(uids, threadID) {
    const list = (Array.isArray(uids) ? uids : [uids]).map(String).filter(Boolean);
    if (!list.length) throw new Error('fast_add: at least one uid is required');
    const startedAt = Date.now();
    try {
      const res = await mqttAddMany(list, threadID);
      // Prefer the latency measured at the resolve point inside mqttAddMany;
      // the delta here would also include this await's microtask resumption
      // (event-loop scheduling), which is not part of the add.
      const out = { ...res, ms: res && res.ms !== undefined ? res.ms : Date.now() - startedAt };
      log.info('fast_add: added ' + list.join(',') + ' in ' + out.ms + 'ms via ' + out.via);
      return out;
    } catch (e) {
      log.warn('fast_add: MQTT path failed (' + (e && e.message ? e.message : String(e)) + '); falling back to vanilla HTTP add');
      const res = await vanillaAdd(list, threadID);
      const out = { ...res, ms: Date.now() - startedAt };
      log.info('fast_add: added ' + list.join(',') + ' in ' + out.ms + 'ms via ' + out.via);
      return out;
    }
  }

  function add(uid, threadID) {
    return addMany([uid], threadID);
  }

  return { add, addMany, captureMqttClient, getMqttClient, installMqttCapture };
}

module.exports = {
  createFastAdder,
  buildLsAddRequest,
  parseLsResp,
  hasLsError,
  generateOfflineThreadingID,
};

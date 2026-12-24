"use strict";
/**
 * instanceLock - single-instance lock. Ported from Zao 2.5
 * (ZAO-ENGINE/instance_lock.js).
 *
 * Two bot processes sharing one Facebook session is one of the fastest ways
 * to trigger a logout/checkpoint: both hold the same E2EE device, both
 * reconnect the same MQTT session, and Facebook sees two live clients.
 * The lock is created atomically with O_EXCL and records the PID so a stale
 * lock from a crashed process can be reclaimed safely.
 */

const fs = require("fs");
const os = require("os");
const path = require("path");
const { hardenFile } = require("./security");

class InstanceLockError extends Error {
  constructor(message, info) {
    super(message);
    this.name = "InstanceLockError";
    this.code = "ELOCKED";
    this.info = info || null;
  }
}

function isProcessAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM means the process exists but belongs to another user.
    return error && error.code === "EPERM";
  }
}

function readLock(lockPath) {
  try {
    return JSON.parse(fs.readFileSync(lockPath, "utf8"));
  } catch (_) {
    return null;
  }
}

/**
 * @param {string} lockPath
 * @param {{staleMs?:number}} [options]
 * @returns {{acquired:boolean, disabled?:boolean, info?:object, release:Function}}
 */
function acquire(lockPath, options = {}) {
  if (process.env.ZAO_ALLOW_MULTI_INSTANCE === "1") {
    return { acquired: false, disabled: true, info: null, release() {} };
  }

  const staleMs = Number.isFinite(options.staleMs) ? options.staleMs : 24 * 60 * 60 * 1000;
  const payload = {
    version: 1,
    pid: process.pid,
    hostname: os.hostname(),
    startedAt: Date.now(),
  };

  fs.mkdirSync(path.dirname(lockPath), { recursive: true });

  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const fd = fs.openSync(lockPath, "wx");
      try {
        fs.writeFileSync(fd, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
      } finally {
        fs.closeSync(fd);
      }
      hardenFile(lockPath);

      let released = false;
      return {
        acquired: true,
        info: payload,
        release() {
          if (released) return;
          released = true;
          const current = readLock(lockPath);
          const ours =
            current &&
            Number(current.pid) === process.pid &&
            (!current.hostname || current.hostname === os.hostname());
          if (ours || !current) {
            try {
              fs.unlinkSync(lockPath);
            } catch (_) {
              /* best-effort */
            }
          }
        },
      };
    } catch (error) {
      if (error.code !== "EEXIST") throw error;

      const existing = readLock(lockPath);
      const startedAt = existing ? Number(existing.startedAt) || 0 : 0;
      const age = startedAt ? Date.now() - startedAt : Infinity;
      // A PID is only meaningful on the same host. On a shared volume a lock
      // written by another container must be aged out, never PID-probed.
      const sameHost = Boolean(existing && (!existing.hostname || existing.hostname === os.hostname()));
      const alive = existing && sameHost ? isProcessAlive(Number(existing.pid)) : false;
      const stale = existing ? (sameHost ? !alive : age > staleMs) : age > staleMs;

      if (stale) {
        try {
          fs.unlinkSync(lockPath);
        } catch (_) {
          /* best-effort */
        }
        continue;
      }

      throw new InstanceLockError(
        `Another bot instance is already running (pid ${existing.pid}, started ${new Date(startedAt).toISOString()})`,
        existing
      );
    }
  }

  throw new InstanceLockError("Could not acquire the instance lock", readLock(lockPath));
}

module.exports = {
  InstanceLockError,
  acquire,
  readLock,
  isProcessAlive,
};

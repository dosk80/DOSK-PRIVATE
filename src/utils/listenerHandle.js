"use strict";
/**
 * listenerHandle - normalizes whatever an FCA listener call returns into a
 * single stop function. Older forks returned a function; vanilla
 * @vangbanlanhat/fca-unofficial returns a MessageEmitter with
 * stopListening(cb). Both must be stoppable, or every retry leaves a live
 * MQTT client behind.
 */
function toStopFn(handle) {
  if (typeof handle === "function") return handle;
  if (handle && typeof handle.stopListening === "function") {
    return (cb) => {
      try {
        return handle.stopListening(typeof cb === "function" ? cb : () => {});
      } catch (_) {
        return undefined;
      }
    };
  }
  if (handle && typeof handle.stop === "function") {
    return () => {
      try {
        handle.stop();
      } catch (_) {
        /* best effort */
      }
    };
  }
  return null;
}

module.exports = { toStopFn };

export const PROTOCOL_VERSION = 1;
export const WAB_VERSION = "0.3.0";
export const NATIVE_HOST_NAME = "com.wab.bridge";
export const EXTENSION_ID = "gnmaddkocapmlbbkaaighpaaonkdilig";
export const EXTENSION_MANIFEST_KEY =
  "MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAkvnBHDyD+dgQT5S29G76bVUFvMK8s/IqcOZ0GvJlnkTzpt6rnumBnSZzZ+IsOA6d5duSAlKlWEjeEynUO/0cFH+9YK1/xegIt+wh9TRNvPHVzsxl/s2OBK/FAILfYxLGkM7Cc7wNjw4SsLUTP1eps2qqXgPA3xaP7QOF+E0sqBCVdoJVsse8Iz2+4qwBi6qrbbm56CZttF7SyS1WRchGcJx4spKNrB5XKDo+adGK4+wA4wPeeqdAHLDIv6jiI0XdAy8EetzHTBDGpC9zEIKT54SvhoErjCB4OknTrPtbnOfnSIDWYsjVz6GOLW0v+3YNaJq+5a02O6iObnhCjhzLkQIDAQAB";

export const BUILTIN_SITE_KINDS = Object.freeze({
  flow: ["image"],
  flowmusic: ["music", "sfx"]
});

export const BUILTIN_SITES = Object.freeze(Object.keys(BUILTIN_SITE_KINDS));

export const IDLE_KEEPALIVE_MIN_MINUTES = 55;
export const IDLE_KEEPALIVE_MAX_MINUTES = 65;
export const FLOW_KEEPALIVE_MESSAGE = "hi";

export function computeNextIdleKeepaliveMs(
  minMinutes = IDLE_KEEPALIVE_MIN_MINUTES,
  maxMinutes = IDLE_KEEPALIVE_MAX_MINUTES,
  random = Math.random
) {
  const safeMin = Math.max(1, Number.isFinite(minMinutes) ? minMinutes : IDLE_KEEPALIVE_MIN_MINUTES);
  const safeMax = Math.max(safeMin, Number.isFinite(maxMinutes) ? maxMinutes : IDLE_KEEPALIVE_MAX_MINUTES);
  const r = Math.min(1, Math.max(0, Number(random()) || 0));
  return Math.round((safeMin + r * (safeMax - safeMin)) * 60_000);
}

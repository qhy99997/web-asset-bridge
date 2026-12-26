import { PROTOCOL_VERSION } from "./constants.mjs";
import { isWabErrorPayload } from "./errors.mjs";

export const DAEMON_MESSAGE_TYPES = new Set([
  "daemon:welcome",
  "daemon:ping",
  "daemon:pong",
  "daemon:request_status",
  "daemon:repair",
  "daemon:dispatch_job",
  "daemon:cancel_job",
  "daemon:set_capture_mode"
]);

export const EXT_MESSAGE_TYPES = new Set([
  "ext:hello",
  "ext:ping",
  "ext:pong",
  "ext:status",
  "ext:job_progress",
  "ext:job_complete",
  "ext:job_failed",
  "ext:capture_event"
]);

export function isSiteStatusArray(value) {
  if (!Array.isArray(value)) return false;
  return value.every(
    (item) =>
      typeof item === "object" &&
      item !== null &&
      typeof item.site === "string" &&
      item.site.trim().length > 0 &&
      Array.isArray(item.supportedKinds)
  );
}

export function isDaemonMessage(value) {
  if (typeof value !== "object" || value === null) return false;
  return (
    value.protocolVersion === PROTOCOL_VERSION &&
    typeof value.type === "string" &&
    DAEMON_MESSAGE_TYPES.has(value.type)
  );
}

export function isExtensionMessage(value) {
  if (typeof value !== "object" || value === null) return false;
  if (value.protocolVersion !== PROTOCOL_VERSION || typeof value.type !== "string") {
    return false;
  }
  if (!EXT_MESSAGE_TYPES.has(value.type)) {
    return false;
  }
  switch (value.type) {
    case "ext:hello":
      return (
        typeof value.extensionId === "string" &&
        typeof value.extensionVersion === "string" &&
        typeof value.captureMode === "boolean" &&
        isSiteStatusArray(value.sites)
      );
    case "ext:ping":
    case "ext:pong":
      return typeof value.ts === "number" && Number.isFinite(value.ts);
    case "ext:status":
      return typeof value.captureMode === "boolean" && isSiteStatusArray(value.sites);
    case "ext:job_progress":
      return typeof value.jobId === "string" && typeof value.stage === "string";
    case "ext:job_complete":
      return (
        typeof value.jobId === "string" &&
        typeof value.artifactCount === "number" &&
        Number.isFinite(value.artifactCount)
      );
    case "ext:job_failed":
      return typeof value.jobId === "string" && isWabErrorPayload(value.error);
    case "ext:capture_event": {
      const ev = value.event;
      return (
        typeof ev === "object" &&
        ev !== null &&
        typeof ev.url === "string" &&
        typeof ev.method === "string"
      );
    }
    default:
      return false;
  }
}

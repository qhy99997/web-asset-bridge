export const ErrorCode = Object.freeze({
  EXTENSION_OFFLINE: "EXTENSION_OFFLINE",
  SITE_NOT_SUPPORTED: "SITE_NOT_SUPPORTED",
  TAB_NOT_READY: "TAB_NOT_READY",
  FLOW_TAB_NOT_READY: "FLOW_TAB_NOT_READY",
  AUTH_REQUIRED: "AUTH_REQUIRED",
  CAPTCHA_REQUIRED: "CAPTCHA_REQUIRED",
  QUOTA_EXCEEDED: "QUOTA_EXCEEDED",
  RATE_LIMITED: "RATE_LIMITED",
  PROTOCOL_CHANGED: "PROTOCOL_CHANGED",
  INVALID_ARGS: "INVALID_ARGS",
  TIMEOUT: "TIMEOUT",
  INTERNAL_ERROR: "INTERNAL_ERROR"
});

export const NON_RETRYABLE_ERROR_CODES = new Set([
  ErrorCode.AUTH_REQUIRED,
  ErrorCode.CAPTCHA_REQUIRED,
  ErrorCode.QUOTA_EXCEEDED,
  ErrorCode.PROTOCOL_CHANGED,
  ErrorCode.TAB_NOT_READY,
  ErrorCode.FLOW_TAB_NOT_READY,
  ErrorCode.SITE_NOT_SUPPORTED,
  ErrorCode.INVALID_ARGS
]);

export function isNonRetryableErrorCode(code) {
  return NON_RETRYABLE_ERROR_CODES.has(code);
}

export function createErrorPayload(code, message, options) {
  const retryable =
    options?.retryable !== undefined
      ? Boolean(options.retryable)
      : !NON_RETRYABLE_ERROR_CODES.has(code);
  const payload = {
    code,
    message,
    retryable
  };
  if (options?.userAction !== undefined) {
    payload.userAction = options.userAction;
  }
  if (options?.details !== undefined) {
    payload.details = options.details;
  }
  return payload;
}

export function isWabErrorPayload(value) {
  if (typeof value !== "object" || value === null) return false;
  return (
    typeof value.code === "string" &&
    Object.values(ErrorCode).includes(value.code) &&
    typeof value.message === "string" &&
    typeof value.retryable === "boolean"
  );
}

export class WabError extends Error {
  constructor(payload) {
    super(payload.message);
    this.name = "WabError";
    this.code = payload.code;
    this.userAction = payload.userAction;
    this.retryable = payload.retryable;
    this.details = payload.details;
  }

  toPayload() {
    return createErrorPayload(this.code, this.message, {
      userAction: this.userAction,
      retryable: this.retryable,
      details: this.details
    });
  }

  static fromUnknown(err, fallbackCode = ErrorCode.INTERNAL_ERROR) {
    if (err instanceof WabError) {
      return err;
    }
    if (isWabErrorPayload(err)) {
      return new WabError(err);
    }
    const message = err instanceof Error ? err.message : String(err);
    return new WabError(createErrorPayload(fallbackCode, message));
  }
}

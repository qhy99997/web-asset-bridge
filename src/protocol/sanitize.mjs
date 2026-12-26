import { splitFramedChunks } from "./flow.mjs";

const SENSITIVE_HEADER_PATTERN =
  /^(authorization|proxy-authorization|cookie|set-cookie|x-api-key|x-auth-token|x-csrf-token|x-xsrf-token|x-goog-api-key|x-goog-authuser|x-client-data|x-browser-validation|x-server-token|sapisidhash)$/i;
const STRICT_SENSITIVE_KEY_PATTERN =
  /(^|[_-])(authorization|cookie|set-cookie|recaptcha|recaptchatoken|captcha_?token|access_?token|id_?token|refresh_?token|session_?token|csrf_?token|xsrf_?token|api_?key|secret|password|passwd|private_?key|bearer)$/i;
const EXACT_SENSITIVE_KEYS = new Set(["at", "xsrf", "xsrftoken"]);
const GENERIC_TOKEN_KEY_PATTERN = /(token|signature|sig|auth|credential|session)$/i;
const SENSITIVE_QUERY_PARAM_PATTERN =
  /^(token|key|api_?key|auth|sig|signature|x-goog-signature|x-goog-credential|x-goog-api-key|x-goog-security-token|x-amz-signature|x-amz-credential|x-amz-security-token|policy|key-pair-id|googleaccessid|cookie|recaptcha|recaptcha_?token|access_?token|id_?token|session|sapisid|sid|gsessionid|at)$/i;
const FORBIDDEN_ERROR_DETAIL_KEYS = new Set([
  "pagesend",
  "pagecreate",
  "createresponseheaders",
  "sendresponseheaders",
  "sendurl",
  "batchexecuteurltemplate",
  "httpheaders"
]);
const PREVIEW_KEY_RE = /preview$/i;
const URL_KEY_RE = /(?:^|[_-])url$/i;
const DATA_URI_BASE64_RE = /^(data:[a-z0-9.+-]+\/[a-z0-9.+-]+;base64,)([A-Za-z0-9+/=_-]{64,})$/i;
const RAW_BASE64_RE = /^[A-Za-z0-9+/=_-]{180,}$/;
const RECAPTCHA_TOKEN_RE = /^0[3c]A[A-Za-z0-9._~+/=-]{80,}$/;
const JWT_RE = /^[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}$/;
const BEARER_RE = /^Bearer\s+.+$/i;
const MAX_DEPTH = 20;
const MAX_NESTED_JSON_PARSE_DEPTH = 6;
const MAX_ARRAY_ITEMS = 64;
const MAX_OBJECT_KEYS = 100;
const MAX_STRING_PREVIEW = 512;
const MAX_JSON_PARSE_CHARS = 25 * 1024 * 1024;
const MAX_PLAIN_TEXT_CAPTURE_CHARS = 32768;
const REDACTED_MARKER_RE = /^\[REDACTED[^\]]*\]$/;
const REDACTED_BEARER_RE = /^Bearer\s+\[REDACTED[^\]]*\]$/i;

function truncatePreview(text, maxChars = MAX_STRING_PREVIEW) {
  if (text.length <= maxChars) return text;
  const marker = `\u2026[TRUNCATED:totalLen=${text.length}]\u2026`;
  if (maxChars <= marker.length) return marker;
  const available = maxChars - marker.length;
  const head = Math.ceil(available * 0.6);
  const tail = Math.max(0, available - head);
  return `${text.slice(0, head)}${marker}${tail > 0 ? text.slice(text.length - tail) : ""}`;
}

function isExactSensitiveKey(keyHint) {
  return Boolean(keyHint && EXACT_SENSITIVE_KEYS.has(keyHint.toLowerCase()));
}

function sanitizeHttpHeadersParam(rawValue) {
  const sanitizedLines = [];
  for (const rawLine of rawValue.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const colonIdx = line.indexOf(":");
    if (colonIdx <= 0) {
      sanitizedLines.push(sanitizeString(line));
      continue;
    }
    const headerName = line.slice(0, colonIdx).trim();
    const headerValue = line.slice(colonIdx + 1).trim();
    if (REDACTED_MARKER_RE.test(headerValue)) {
      sanitizedLines.push(`${headerName}: ${headerValue}`);
    } else if (SENSITIVE_HEADER_PATTERN.test(headerName)) {
      sanitizedLines.push(`${headerName}: [REDACTED:len=${headerValue.length}]`);
    } else {
      sanitizedLines.push(`${headerName}: ${sanitizeString(headerValue, headerName)}`);
    }
  }
  return sanitizedLines.join("\r\n");
}

export function sanitizeUrl(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    const sanitizedParams = new URLSearchParams();
    for (const [key, value] of parsed.searchParams.entries()) {
      if (REDACTED_MARKER_RE.test(value)) {
        sanitizedParams.append(key, value);
      } else if (key.toLowerCase() === "$httpheaders") {
        sanitizedParams.append(key, sanitizeHttpHeadersParam(value));
      } else if (
        SENSITIVE_QUERY_PARAM_PATTERN.test(key) ||
        value.length >= 64 ||
        JWT_RE.test(value) ||
        RECAPTCHA_TOKEN_RE.test(value) ||
        RAW_BASE64_RE.test(value)
      ) {
        sanitizedParams.append(key, `[REDACTED:len=${value.length}]`);
      } else {
        sanitizedParams.append(key, redactEmbeddedSecrets(value));
      }
    }
    const qs = sanitizedParams.toString();
    return { url: `${parsed.origin}${parsed.pathname}${qs ? `?${qs}` : ""}`, path: parsed.pathname };
  } catch {
    return { url: sanitizeString(rawUrl), path: rawUrl.split("?")[0] ?? rawUrl };
  }
}

export function sanitizeHeaders(headers) {
  if (!headers) return { headerNames: [], sanitizedHeaders: {} };
  const headerNames = [];
  const sanitizedHeaders = {};
  for (const [rawKey, rawValue] of Object.entries(headers)) {
    const key = rawKey.trim();
    if (!key) continue;
    headerNames.push(key);
    const strVal = String(rawValue);
    if (REDACTED_MARKER_RE.test(strVal.trim()) || REDACTED_BEARER_RE.test(strVal.trim())) {
      sanitizedHeaders[key] = strVal.trim();
    } else if (SENSITIVE_HEADER_PATTERN.test(key)) {
      sanitizedHeaders[key] = `[REDACTED_HEADER:len=${strVal.length}]`;
    } else {
      sanitizedHeaders[key] = sanitizeString(strVal, key);
    }
  }
  return { headerNames, sanitizedHeaders };
}

function redactWholeSecretString(value) {
  const trimmed = value.trim();
  if (REDACTED_MARKER_RE.test(trimmed) || REDACTED_BEARER_RE.test(trimmed)) return trimmed;
  if (BEARER_RE.test(trimmed)) return `Bearer [REDACTED:len=${trimmed.length - 7}]`;
  const dataUriMatch = DATA_URI_BASE64_RE.exec(trimmed);
  if (dataUriMatch) return `${dataUriMatch[1]}[REDACTED_BASE64:len=${dataUriMatch[2].length}]`;
  if (JWT_RE.test(trimmed)) return `[REDACTED_JWT:len=${trimmed.length}]`;
  if (RECAPTCHA_TOKEN_RE.test(trimmed)) return `[REDACTED_RECAPTCHA:len=${trimmed.length}]`;
  if (RAW_BASE64_RE.test(trimmed) && !/\s/.test(trimmed)) {
    return `[REDACTED_BASE64:len=${trimmed.length}]`;
  }
  return null;
}

function isDecodedRedactedMarker(val) {
  let decoded = val;
  try {
    decoded = decodeURIComponent(val);
  } catch {
  }
  return REDACTED_MARKER_RE.test(decoded);
}

export function redactEmbeddedSecrets(value) {
  let cleaned = value.replace(
    /Bearer\s+(?!\[REDACTED[^\]]*\])[A-Za-z0-9._~+/=-]{16,}/gi,
    "Bearer [REDACTED]"
  );
  cleaned = cleaned.replace(/SAPISID(?:1P|3P)?HASH\s+[^\s"',;&]+/gi, "[REDACTED_AUTH_HASH]");
  cleaned = cleaned.replace(/X-Server-Token\s*[:=]\s*["']?[^\s"',;&]+/gi, "[REDACTED_SERVER_TOKEN]");
  cleaned = cleaned.replace(/(?:03A|0cA)[A-Za-z0-9_-]{30,}/g, "[REDACTED_RECAPTCHA]");
  cleaned = cleaned.replace(
    /((?:^|[?&]|\\u0026|%26|%3f)(?:x-goog-signature|x-goog-credential|x-goog-api-key|x-goog-security-token|x-amz-signature|x-amz-credential|x-amz-security-token|policy|key-pair-id|googleaccessid|access_token|id_token|sig|token|key)=)((?:(?!\\u0026|%26)[^&\s"'])+)/gi,
    (m, prefix, val) => (isDecodedRedactedMarker(val) ? m : `${prefix}[REDACTED:len=${val.length}]`)
  );
  cleaned = cleaned.replace(
    /(?<![A-Za-z0-9_-])Signature=((?:(?!\\u0026|%26)[^&\s"'])+)/gi,
    (m, val) => (isDecodedRedactedMarker(val) ? m : "[REDACTED_SIGNATURE]")
  );
  cleaned = cleaned.replace(
    /gsessionid=((?:(?!\\u0026|%26)[^&\s"'])+)/gi,
    (m, val) => (isDecodedRedactedMarker(val) ? m : "[REDACTED_SESSION_ID]")
  );
  cleaned = cleaned.replace(
    /((?:^|[?&]|\\u0026|%26|%3f))(?:sid|at|\$httpHeaders|%24httpHeaders)=((?:(?!\\u0026|%26)[^&\s"'])+)/gi,
    (m, sep, val) => (isDecodedRedactedMarker(val) ? m : `${sep}[REDACTED_PARAM]`)
  );
  cleaned = cleaned.replace(
    /((?:authorization|cookie|set-cookie|recaptchaToken|x-goog-api-key|x-browser-validation|access_token|id_token|token)\s*[:=]\s*["']?)((?!\[REDACTED[^\]]*\])[^"'\s;,&]{12,})/gi,
    (_m, prefix, secret) => `${prefix}[REDACTED:len=${secret.length}]`
  );
  return cleaned;
}

export function sanitizeString(value, keyHint) {
  const preTrimmed = value.trim();
  if (REDACTED_MARKER_RE.test(preTrimmed) || REDACTED_BEARER_RE.test(preTrimmed)) {
    return preTrimmed;
  }
  if (keyHint) {
    if (isExactSensitiveKey(keyHint) || STRICT_SENSITIVE_KEY_PATTERN.test(keyHint)) {
      return `[REDACTED:${keyHint}:len=${value.length}]`;
    }
    if (GENERIC_TOKEN_KEY_PATTERN.test(keyHint) && value.length >= 24) {
      return `[REDACTED:${keyHint}:len=${value.length}]`;
    }
  }
  const wholeRedacted = redactWholeSecretString(value);
  if (wholeRedacted !== null) return wholeRedacted;
  const cleaned = redactEmbeddedSecrets(value);
  return cleaned.length > MAX_STRING_PREVIEW ? truncatePreview(cleaned) : cleaned;
}

export function sanitizeErrorText(text) {
  const wholeRedacted = redactWholeSecretString(text);
  if (wholeRedacted !== null) return wholeRedacted;
  const withSanitizedUrls = text.replace(/https?:\/\/[^\s"'<>]+/gi, (rawMatch) => {
    const trailingMatch = /[.,);]+$/.exec(rawMatch);
    const trailing = trailingMatch ? trailingMatch[0] : "";
    const urlPart = trailing ? rawMatch.slice(0, rawMatch.length - trailing.length) : rawMatch;
    return `${sanitizeUrl(urlPart).url}${trailing}`;
  });
  return redactEmbeddedSecrets(withSanitizedUrls);
}

function isForbiddenErrorDetailKey(key) {
  return PREVIEW_KEY_RE.test(key) || FORBIDDEN_ERROR_DETAIL_KEYS.has(key.toLowerCase());
}

function sanitizeErrorDetailsValue(value, depth, keyHint) {
  if (value === null || value === undefined || typeof value === "boolean" || typeof value === "number") {
    return value;
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (REDACTED_MARKER_RE.test(trimmed) || REDACTED_BEARER_RE.test(trimmed)) return trimmed;
    if (
      keyHint &&
      (isExactSensitiveKey(keyHint) ||
        STRICT_SENSITIVE_KEY_PATTERN.test(keyHint) ||
        SENSITIVE_HEADER_PATTERN.test(keyHint))
    ) {
      return `[REDACTED:${keyHint}:len=${value.length}]`;
    }
    if ((keyHint && URL_KEY_RE.test(keyHint)) || /^https?:\/\/\S+$/i.test(trimmed)) {
      return sanitizeUrl(trimmed).url;
    }
    return sanitizeString(redactEmbeddedSecrets(value), keyHint);
  }
  if (depth >= MAX_DEPTH) return "[MAX_DEPTH]";
  if (Array.isArray(value)) {
    const sliced = value.slice(0, MAX_ARRAY_ITEMS).map((item) => sanitizeErrorDetailsValue(item, depth + 1));
    if (value.length > MAX_ARRAY_ITEMS) sliced.push(`[TRUNCATED_ARRAY:total=${value.length}]`);
    return sliced;
  }
  if (typeof value === "object") {
    const entries = Object.entries(value);
    const result = {};
    const limit = Math.min(entries.length, MAX_OBJECT_KEYS);
    for (let i = 0; i < limit; i++) {
      const [k, v] = entries[i];
      if (isForbiddenErrorDetailKey(k)) continue;
      result[k] = sanitizeErrorDetailsValue(v, depth + 1, k);
    }
    if (entries.length > MAX_OBJECT_KEYS) result.__truncatedKeys = entries.length - MAX_OBJECT_KEYS;
    return result;
  }
  return redactEmbeddedSecrets(String(value));
}

export function sanitizeErrorDetails(details) {
  if (details === undefined || details === null) return details;
  return sanitizeErrorDetailsValue(details, 0);
}

function tryParseJsonString(str) {
  const trimmed = str.trim();
  if (
    trimmed.length >= 2 &&
    trimmed.length <= MAX_JSON_PARSE_CHARS &&
    ((trimmed.startsWith("{") && trimmed.endsWith("}")) ||
      (trimmed.startsWith("[") && trimmed.endsWith("]")))
  ) {
    try {
      return { ok: true, value: JSON.parse(trimmed) };
    } catch {
      return { ok: false };
    }
  }
  return { ok: false };
}

function expandBoqTuple(arr, depth) {
  if (depth >= MAX_DEPTH - 2) return null;
  if (arr.length >= 3 && arr[0] === "wrb.fr" && typeof arr[1] === "string" && typeof arr[2] === "string") {
    const parsedPayload = tryParseJsonString(arr[2]);
    if (parsedPayload.ok) {
      const copy = arr.slice(0, MAX_ARRAY_ITEMS);
      copy[2] = sanitizeJsonValue(parsedPayload.value, depth + 1);
      for (let i = 0; i < copy.length; i++) {
        if (i !== 2) copy[i] = sanitizeJsonValue(copy[i], depth + 1);
      }
      if (arr.length > MAX_ARRAY_ITEMS) copy.push(`[TRUNCATED_ARRAY:total=${arr.length}]`);
      return copy;
    }
  }
  if (
    arr.length >= 2 &&
    arr.length <= 6 &&
    typeof arr[0] === "string" &&
    /^[A-Za-z0-9_-]{3,32}$/.test(arr[0]) &&
    arr[0] !== "wrb.fr" &&
    typeof arr[1] === "string"
  ) {
    const parsedPayload = tryParseJsonString(arr[1]);
    if (parsedPayload.ok) {
      const copy = arr.slice(0, MAX_ARRAY_ITEMS);
      copy[1] = sanitizeJsonValue(parsedPayload.value, depth + 1);
      for (let i = 0; i < copy.length; i++) {
        if (i !== 1) copy[i] = sanitizeJsonValue(copy[i], depth + 1);
      }
      return copy;
    }
  }
  return null;
}

function tryParseBatchExecuteForm(rawText) {
  if (rawText.length === 0 || rawText.length > MAX_JSON_PARSE_CHARS) return null;
  const isBatchExecute = /(^|&)f\.req=/.test(rawText);
  const isWebChannelForm = /(^|&)req\d+___data__=/.test(rawText);
  if (!isBatchExecute && !isWebChannelForm) return null;
  try {
    const params = new URLSearchParams(rawText);
    if (isBatchExecute && !params.has("f.req")) return null;
    const result = {};
    for (const [key, value] of params.entries()) {
      if (isExactSensitiveKey(key) || STRICT_SENSITIVE_KEY_PATTERN.test(key)) {
        result[key] = `[REDACTED:${key}:len=${value.length}]`;
      } else {
        const parsed = tryParseJsonString(value);
        result[key] = parsed.ok ? sanitizeJsonValue(parsed.value, 1, key) : sanitizeString(value, key);
      }
    }
    return result;
  } catch {
    return null;
  }
}

function tryParseBatchExecuteResponse(rawText) {
  if (rawText.length === 0 || rawText.length > MAX_JSON_PARSE_CHARS) return null;
  const stripped = rawText.replace(/^\)\]\}'\s*\n?/, "").trim();
  if (!/^\d+\r?\n/.test(stripped)) return null;
  const { chunks, rest } = splitFramedChunks(stripped, false);
  const out = chunks.map((chunk) => sanitizeJsonValue(chunk.value, 1));
  const trailing = rest.trim();
  if (trailing.length > 0) out.push({ __partialFrame: sanitizeString(trailing) });
  return out.length > 0 ? out : null;
}

export function parseAndSanitizeBodyText(rawText, maxPlainTextChars = MAX_PLAIN_TEXT_CAPTURE_CHARS) {
  if (rawText.length <= MAX_JSON_PARSE_CHARS) {
    const formBody = tryParseBatchExecuteForm(rawText);
    if (formBody !== null) return formBody;
    const chunkedResp = tryParseBatchExecuteResponse(rawText);
    if (chunkedResp !== null) return chunkedResp;
    const stripped = rawText.replace(/^\)\]\}'\s*\n?/, "").trim();
    const parsedJson = tryParseJsonString(stripped);
    if (parsedJson.ok) return sanitizeJsonValue(parsedJson.value, 0);
  }
  const wholeRedacted = redactWholeSecretString(rawText);
  if (wholeRedacted !== null) return wholeRedacted;
  const preRedacted = redactEmbeddedSecrets(rawText);
  return preRedacted.length > maxPlainTextChars
    ? truncatePreview(preRedacted, maxPlainTextChars)
    : preRedacted;
}

export function sanitizeJsonValue(value, depth = 0, keyHint) {
  if (value === null || value === undefined || typeof value === "boolean" || typeof value === "number") {
    return value;
  }
  if (typeof value === "string") {
    if (keyHint && (isExactSensitiveKey(keyHint) || STRICT_SENSITIVE_KEY_PATTERN.test(keyHint))) {
      return `[REDACTED:${keyHint}:len=${value.length}]`;
    }
    if (depth === 0) {
      const formBody = tryParseBatchExecuteForm(value);
      if (formBody !== null) return formBody;
      const chunkedResp = tryParseBatchExecuteResponse(value);
      if (chunkedResp !== null) return chunkedResp;
    }
    if (depth <= MAX_NESTED_JSON_PARSE_DEPTH || keyHint === "f.req") {
      const stripped = depth === 0 ? value.replace(/^\)\]\}'\s*\n?/, "").trim() : value;
      const parsed = tryParseJsonString(stripped);
      if (parsed.ok) return sanitizeJsonValue(parsed.value, depth + 1, keyHint);
    }
    return sanitizeString(value, keyHint);
  }
  if (depth >= MAX_DEPTH) return "[MAX_DEPTH]";
  if (Array.isArray(value)) {
    const expanded = expandBoqTuple(value, depth);
    if (expanded !== null) return expanded;
    const sliced = value
      .slice(0, MAX_ARRAY_ITEMS)
      .map((item) => sanitizeJsonValue(item, depth + 1, keyHint === "f.req" ? "f.req" : undefined));
    if (value.length > MAX_ARRAY_ITEMS) sliced.push(`[TRUNCATED_ARRAY:total=${value.length}]`);
    return sliced;
  }
  if (typeof value === "object") {
    const entries = Object.entries(value);
    const result = {};
    const limit = Math.min(entries.length, MAX_OBJECT_KEYS);
    for (let i = 0; i < limit; i++) {
      const [k, v] = entries[i];
      result[k] = sanitizeJsonValue(v, depth + 1, k);
    }
    if (entries.length > MAX_OBJECT_KEYS) result.__truncatedKeys = entries.length - MAX_OBJECT_KEYS;
    return result;
  }
  return String(value);
}

export function sanitizeCaptureEvent(event) {
  const { url, path } = sanitizeUrl(event.url);
  const reqHeaders = sanitizeHeaders(event.requestHeaders);
  const resHeaders = sanitizeHeaders(event.responseHeaders);
  const requestHeaderNames = Array.from(
    new Set([...(event.requestHeaderNames ?? []), ...reqHeaders.headerNames])
  );
  const responseHeaderNames = Array.from(
    new Set([...(event.responseHeaderNames ?? []), ...resHeaders.headerNames])
  );
  return {
    ...(event.id ? { id: event.id } : {}),
    recordedAt: event.recordedAt || new Date().toISOString(),
    site: event.site || "flow",
    source: event.source,
    method: (event.method || "GET").toUpperCase(),
    url,
    path: event.path || path,
    ...(event.status !== undefined ? { status: event.status } : {}),
    ...(event.durationMs !== undefined ? { durationMs: event.durationMs } : {}),
    ...(requestHeaderNames.length > 0 ? { requestHeaderNames } : {}),
    ...(responseHeaderNames.length > 0 ? { responseHeaderNames } : {}),
    ...(Object.keys(reqHeaders.sanitizedHeaders).length > 0
      ? { requestHeaders: reqHeaders.sanitizedHeaders }
      : {}),
    ...(Object.keys(resHeaders.sanitizedHeaders).length > 0
      ? { responseHeaders: resHeaders.sanitizedHeaders }
      : {}),
    ...(event.requestBody !== undefined ? { requestBody: sanitizeJsonValue(event.requestBody, 0) } : {}),
    ...(event.responseBody !== undefined ? { responseBody: sanitizeJsonValue(event.responseBody, 0) } : {}),
    ...(event.pageUrl ? { pageUrl: sanitizeUrl(event.pageUrl).url } : {}),
    ...(event.note ? { note: sanitizeString(event.note) } : {})
  };
}

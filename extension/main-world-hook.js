"use strict";
(() => {
  // ../protocol/dist/errors.js
  var ErrorCode;
  (function(ErrorCode2) {
    ErrorCode2["EXTENSION_OFFLINE"] = "EXTENSION_OFFLINE";
    ErrorCode2["SITE_NOT_SUPPORTED"] = "SITE_NOT_SUPPORTED";
    ErrorCode2["TAB_NOT_READY"] = "TAB_NOT_READY";
    ErrorCode2["FLOW_TAB_NOT_READY"] = "FLOW_TAB_NOT_READY";
    ErrorCode2["AUTH_REQUIRED"] = "AUTH_REQUIRED";
    ErrorCode2["CAPTCHA_REQUIRED"] = "CAPTCHA_REQUIRED";
    ErrorCode2["QUOTA_EXCEEDED"] = "QUOTA_EXCEEDED";
    ErrorCode2["RATE_LIMITED"] = "RATE_LIMITED";
    ErrorCode2["PROTOCOL_CHANGED"] = "PROTOCOL_CHANGED";
    ErrorCode2["INVALID_ARGS"] = "INVALID_ARGS";
    ErrorCode2["TIMEOUT"] = "TIMEOUT";
    ErrorCode2["INTERNAL_ERROR"] = "INTERNAL_ERROR";
  })(ErrorCode || (ErrorCode = {}));
  var NON_RETRYABLE_ERROR_CODES = /* @__PURE__ */ new Set([
    ErrorCode.AUTH_REQUIRED,
    ErrorCode.CAPTCHA_REQUIRED,
    ErrorCode.QUOTA_EXCEEDED,
    ErrorCode.PROTOCOL_CHANGED,
    ErrorCode.TAB_NOT_READY,
    ErrorCode.FLOW_TAB_NOT_READY,
    ErrorCode.SITE_NOT_SUPPORTED,
    ErrorCode.INVALID_ARGS
  ]);

  // ../protocol/dist/flow.js
  var FLOW_WEBCHANNEL_ORIGIN = "https://aisandbox-pa-webchannel.clients6.google.com";
  var FLOW_WEBCHANNEL_PATH = "/v1/flowCreationAgent/streamCreationAgentChat/channel";
  var FLOW_WEBCHANNEL_URL = `${FLOW_WEBCHANNEL_ORIGIN}${FLOW_WEBCHANNEL_PATH}`;
  function tryParseJson(text) {
    const trimmed = text.trim();
    if (trimmed.length < 2)
      return { ok: false };
    const first = trimmed[0];
    const last = trimmed[trimmed.length - 1];
    if (!(first === "[" && last === "]" || first === "{" && last === "}")) {
      return { ok: false };
    }
    try {
      return { ok: true, value: JSON.parse(trimmed) };
    } catch {
      return { ok: false };
    }
  }
  function scanJsonValueEnd(text, start) {
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let i = start; i < text.length; i++) {
      const ch = text[i];
      if (inString) {
        if (escaped) {
          escaped = false;
        } else if (ch === "\\") {
          escaped = true;
        } else if (ch === '"') {
          inString = false;
        }
        continue;
      }
      if (ch === '"') {
        inString = true;
      } else if (ch === "[" || ch === "{") {
        depth++;
      } else if (ch === "]" || ch === "}") {
        depth--;
        if (depth === 0)
          return i + 1;
        if (depth < 0)
          return -1;
      }
    }
    return -1;
  }
  function splitFramedChunks(raw, isFirstChunk = false) {
    const text = isFirstChunk ? raw.replace(/^\)\]\}'\s*\n?/, "") : raw;
    const chunks = [];
    const lengthRe = /\d+\r?\n/y;
    let cursor = 0;
    while (cursor < text.length) {
      let probe = cursor;
      while (probe < text.length && /\s/.test(text[probe]))
        probe++;
      if (probe >= text.length) {
        cursor = probe;
        break;
      }
      lengthRe.lastIndex = probe;
      const lengthMatch = lengthRe.exec(text);
      if (!lengthMatch) {
        cursor = probe;
        break;
      }
      const declaredLength = Number(lengthMatch[0].replace(/\D/g, ""));
      const payloadStart = probe + lengthMatch[0].length;
      let end = -1;
      let value = { ok: false };
      if (declaredLength > 0 && payloadStart + declaredLength <= text.length) {
        const candidate = text.slice(payloadStart, payloadStart + declaredLength);
        const parsed = tryParseJson(candidate);
        if (parsed.ok) {
          end = payloadStart + declaredLength;
          value = parsed;
        }
      }
      if (end < 0) {
        const scannedEnd = declaredLength > 0 ? scanJsonValueEnd(text, payloadStart) : -1;
        if (scannedEnd < 0) {
          cursor = probe;
          break;
        }
        const candidate = text.slice(payloadStart, scannedEnd);
        const parsed = tryParseJson(candidate);
        if (!parsed.ok) {
          cursor = probe;
          break;
        }
        end = scannedEnd;
        value = parsed;
      }
      chunks.push({
        value: value.value,
        declaredLength,
        text: text.slice(payloadStart, end)
      });
      cursor = end;
    }
    return { chunks, rest: text.slice(cursor) };
  }

  // ../protocol/dist/sanitize.js
  var SENSITIVE_HEADER_PATTERN = /^(authorization|proxy-authorization|cookie|set-cookie|x-api-key|x-auth-token|x-csrf-token|x-xsrf-token|x-goog-api-key|x-goog-authuser|x-client-data|x-browser-validation|x-server-token|sapisidhash)$/i;
  var STRICT_SENSITIVE_KEY_PATTERN = /(^|[_-])(authorization|cookie|set-cookie|recaptcha|recaptchatoken|captcha_?token|access_?token|id_?token|refresh_?token|session_?token|csrf_?token|xsrf_?token|api_?key|secret|password|passwd|private_?key|bearer)$/i;
  var EXACT_SENSITIVE_KEYS = /* @__PURE__ */ new Set(["at", "xsrf", "xsrftoken"]);
  var GENERIC_TOKEN_KEY_PATTERN = /(token|signature|sig|auth|credential|session)$/i;
  var SENSITIVE_QUERY_PARAM_PATTERN = /^(token|key|api_?key|auth|sig|signature|x-goog-signature|x-goog-credential|x-goog-api-key|x-goog-security-token|x-amz-signature|x-amz-credential|x-amz-security-token|policy|key-pair-id|googleaccessid|cookie|recaptcha|recaptcha_?token|access_?token|id_?token|session|sapisid|sid|gsessionid|at)$/i;
  var DATA_URI_BASE64_RE = /^(data:[a-z0-9.+-]+\/[a-z0-9.+-]+;base64,)([A-Za-z0-9+/=_-]{64,})$/i;
  var RAW_BASE64_RE = /^[A-Za-z0-9+/=_-]{180,}$/;
  var RECAPTCHA_TOKEN_RE = /^0[3c]A[A-Za-z0-9._~+/=-]{80,}$/;
  var JWT_RE = /^[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}$/;
  var BEARER_RE = /^Bearer\s+.+$/i;
  var MAX_DEPTH = 20;
  var MAX_NESTED_JSON_PARSE_DEPTH = 6;
  var MAX_ARRAY_ITEMS = 64;
  var MAX_OBJECT_KEYS = 100;
  var MAX_STRING_PREVIEW = 512;
  var MAX_JSON_PARSE_CHARS = 25 * 1024 * 1024;
  var MAX_PLAIN_TEXT_CAPTURE_CHARS = 32768;
  var REDACTED_MARKER_RE = /^\[REDACTED[^\]]*\]$/;
  var REDACTED_BEARER_RE = /^Bearer\s+\[REDACTED[^\]]*\]$/i;
  function truncatePreview(text, maxChars = MAX_STRING_PREVIEW) {
    if (text.length <= maxChars)
      return text;
    const marker = `\u2026[TRUNCATED:totalLen=${text.length}]\u2026`;
    if (maxChars <= marker.length) {
      return marker;
    }
    const available = maxChars - marker.length;
    const head = Math.ceil(available * 0.6);
    const tail = Math.max(0, available - head);
    return `${text.slice(0, head)}${marker}${tail > 0 ? text.slice(text.length - tail) : ""}`;
  }
  function isExactSensitiveKey(keyHint) {
    if (!keyHint)
      return false;
    return EXACT_SENSITIVE_KEYS.has(keyHint.toLowerCase());
  }
  function sanitizeHttpHeadersParam(rawValue) {
    const lines = rawValue.split(/\r?\n/);
    const sanitizedLines = [];
    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line)
        continue;
      const colonIdx = line.indexOf(":");
      if (colonIdx <= 0) {
        sanitizedLines.push(sanitizeString(line));
        continue;
      }
      const headerName = line.slice(0, colonIdx).trim();
      const headerValue = line.slice(colonIdx + 1).trim();
      if (REDACTED_MARKER_RE.test(headerValue) || SENSITIVE_HEADER_PATTERN.test(headerName)) {
        if (REDACTED_MARKER_RE.test(headerValue)) {
          sanitizedLines.push(`${headerName}: ${headerValue}`);
        } else {
          sanitizedLines.push(`${headerName}: [REDACTED:len=${headerValue.length}]`);
        }
      } else {
        sanitizedLines.push(`${headerName}: ${sanitizeString(headerValue, headerName)}`);
      }
    }
    return sanitizedLines.join("\r\n");
  }
  function sanitizeUrl(rawUrl) {
    try {
      const parsed = new URL(rawUrl);
      const sanitizedParams = new URLSearchParams();
      for (const [key, value] of parsed.searchParams.entries()) {
        if (REDACTED_MARKER_RE.test(value)) {
          sanitizedParams.append(key, value);
        } else if (key.toLowerCase() === "$httpheaders") {
          sanitizedParams.append(key, sanitizeHttpHeadersParam(value));
        } else if (SENSITIVE_QUERY_PARAM_PATTERN.test(key) || value.length >= 64 || JWT_RE.test(value) || RECAPTCHA_TOKEN_RE.test(value) || RAW_BASE64_RE.test(value)) {
          sanitizedParams.append(key, `[REDACTED:len=${value.length}]`);
        } else {
          sanitizedParams.append(key, redactEmbeddedSecrets(value));
        }
      }
      const qs = sanitizedParams.toString();
      const url = `${parsed.origin}${parsed.pathname}${qs ? `?${qs}` : ""}`;
      return { url, path: parsed.pathname };
    } catch {
      return {
        url: sanitizeString(rawUrl),
        path: rawUrl.split("?")[0] ?? rawUrl
      };
    }
  }
  function sanitizeHeaders(headers) {
    if (!headers) {
      return { headerNames: [], sanitizedHeaders: {} };
    }
    const headerNames = [];
    const sanitizedHeaders = {};
    for (const [rawKey, rawValue] of Object.entries(headers)) {
      const key = rawKey.trim();
      if (!key)
        continue;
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
    if (REDACTED_MARKER_RE.test(trimmed) || REDACTED_BEARER_RE.test(trimmed)) {
      return trimmed;
    }
    if (BEARER_RE.test(trimmed)) {
      return `Bearer [REDACTED:len=${trimmed.length - 7}]`;
    }
    const dataUriMatch = DATA_URI_BASE64_RE.exec(trimmed);
    if (dataUriMatch) {
      return `${dataUriMatch[1]}[REDACTED_BASE64:len=${dataUriMatch[2].length}]`;
    }
    if (JWT_RE.test(trimmed)) {
      return `[REDACTED_JWT:len=${trimmed.length}]`;
    }
    if (RECAPTCHA_TOKEN_RE.test(trimmed)) {
      return `[REDACTED_RECAPTCHA:len=${trimmed.length}]`;
    }
    if (RAW_BASE64_RE.test(trimmed) && !/\s/.test(trimmed)) {
      return `[REDACTED_BASE64:len=${trimmed.length}]`;
    }
    return null;
  }
  function sanitizeString(value, keyHint) {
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
    if (wholeRedacted !== null) {
      return wholeRedacted;
    }
    const cleaned = redactEmbeddedSecrets(value);
    if (cleaned.length > MAX_STRING_PREVIEW) {
      return truncatePreview(cleaned);
    }
    return cleaned;
  }
  function isDecodedRedactedMarker(val) {
    let decoded = val;
    try {
      decoded = decodeURIComponent(val);
    } catch {
    }
    return REDACTED_MARKER_RE.test(decoded);
  }
  function redactEmbeddedSecrets(value) {
    let cleaned = value.replace(/Bearer\s+(?!\[REDACTED[^\]]*\])[A-Za-z0-9._~+/=-]{16,}/gi, "Bearer [REDACTED]");
    cleaned = cleaned.replace(/SAPISID(?:1P|3P)?HASH\s+[^\s"',;&]+/gi, "[REDACTED_AUTH_HASH]");
    cleaned = cleaned.replace(/X-Server-Token\s*[:=]\s*["']?[^\s"',;&]+/gi, "[REDACTED_SERVER_TOKEN]");
    cleaned = cleaned.replace(/(?:03A|0cA)[A-Za-z0-9_-]{30,}/g, "[REDACTED_RECAPTCHA]");
    cleaned = cleaned.replace(/((?:^|[?&]|\\u0026|%26|%3f)(?:x-goog-signature|x-goog-credential|x-goog-api-key|x-goog-security-token|x-amz-signature|x-amz-credential|x-amz-security-token|policy|key-pair-id|googleaccessid|access_token|id_token|sig|token|key)=)((?:(?!\\u0026|%26)[^&\s"'])+)/gi, (m, prefix, val) => {
      if (isDecodedRedactedMarker(val))
        return m;
      return `${prefix}[REDACTED:len=${val.length}]`;
    });
    cleaned = cleaned.replace(/(?<![A-Za-z0-9_-])Signature=((?:(?!\\u0026|%26)[^&\s"'])+)/gi, (m, val) => {
      if (isDecodedRedactedMarker(val))
        return m;
      return "[REDACTED_SIGNATURE]";
    });
    cleaned = cleaned.replace(/gsessionid=((?:(?!\\u0026|%26)[^&\s"'])+)/gi, (m, val) => {
      if (isDecodedRedactedMarker(val))
        return m;
      return "[REDACTED_SESSION_ID]";
    });
    cleaned = cleaned.replace(/((?:^|[?&]|\\u0026|%26|%3f))(?:sid|at|\$httpHeaders|%24httpHeaders)=((?:(?!\\u0026|%26)[^&\s"'])+)/gi, (m, sep, val) => {
      if (isDecodedRedactedMarker(val))
        return m;
      return `${sep}[REDACTED_PARAM]`;
    });
    cleaned = cleaned.replace(/((?:authorization|cookie|set-cookie|recaptchaToken|x-goog-api-key|x-browser-validation|access_token|id_token|token)\s*[:=]\s*["']?)((?!\[REDACTED[^\]]*\])[^"'\s;,&]{12,})/gi, (_m, prefix, secret) => `${prefix}[REDACTED:len=${secret.length}]`);
    return cleaned;
  }
  function tryParseJsonString(str) {
    const trimmed = str.trim();
    if (trimmed.length >= 2 && trimmed.length <= MAX_JSON_PARSE_CHARS && (trimmed.startsWith("{") && trimmed.endsWith("}") || trimmed.startsWith("[") && trimmed.endsWith("]"))) {
      try {
        return { ok: true, value: JSON.parse(trimmed) };
      } catch {
        return { ok: false };
      }
    }
    return { ok: false };
  }
  function expandBoqTuple(arr, depth) {
    if (depth >= MAX_DEPTH - 2)
      return null;
    if (arr.length >= 3 && arr[0] === "wrb.fr" && typeof arr[1] === "string" && typeof arr[2] === "string") {
      const parsedPayload = tryParseJsonString(arr[2]);
      if (parsedPayload.ok) {
        const copy = arr.slice(0, MAX_ARRAY_ITEMS);
        copy[2] = sanitizeJsonValue(parsedPayload.value, depth + 1);
        for (let i = 0; i < copy.length; i++) {
          if (i === 2)
            continue;
          copy[i] = sanitizeJsonValue(copy[i], depth + 1);
        }
        if (arr.length > MAX_ARRAY_ITEMS) {
          copy.push(`[TRUNCATED_ARRAY:total=${arr.length}]`);
        }
        return copy;
      }
    }
    if (arr.length >= 2 && arr.length <= 6 && typeof arr[0] === "string" && /^[A-Za-z0-9_-]{3,32}$/.test(arr[0]) && arr[0] !== "wrb.fr" && typeof arr[1] === "string") {
      const parsedPayload = tryParseJsonString(arr[1]);
      if (parsedPayload.ok) {
        const copy = arr.slice(0, MAX_ARRAY_ITEMS);
        copy[1] = sanitizeJsonValue(parsedPayload.value, depth + 1);
        for (let i = 0; i < copy.length; i++) {
          if (i === 1)
            continue;
          copy[i] = sanitizeJsonValue(copy[i], depth + 1);
        }
        return copy;
      }
    }
    return null;
  }
  function tryParseBatchExecuteForm(rawText) {
    if (rawText.length === 0 || rawText.length > MAX_JSON_PARSE_CHARS)
      return null;
    const isBatchExecute = /(^|&)f\.req=/.test(rawText);
    const isWebChannelForm = /(^|&)req\d+___data__=/.test(rawText);
    if (!isBatchExecute && !isWebChannelForm)
      return null;
    try {
      const params = new URLSearchParams(rawText);
      if (isBatchExecute && !params.has("f.req"))
        return null;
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
  function parseLengthDelimitedChunks(text) {
    const { chunks, rest } = splitFramedChunks(text, false);
    const out = [];
    for (const chunk of chunks) {
      out.push(sanitizeJsonValue(chunk.value, 1));
    }
    const trailing = rest.trim();
    if (trailing.length > 0) {
      out.push({ __partialFrame: sanitizeString(trailing) });
    }
    return out.length > 0 ? out : null;
  }
  function tryParseBatchExecuteResponse(rawText) {
    if (rawText.length === 0 || rawText.length > MAX_JSON_PARSE_CHARS)
      return null;
    const stripped = rawText.replace(/^\)\]\}'\s*\n?/, "").trim();
    if (!/^\d+\r?\n/.test(stripped))
      return null;
    return parseLengthDelimitedChunks(stripped);
  }
  function parseAndSanitizeBodyText(rawText, maxPlainTextChars = MAX_PLAIN_TEXT_CAPTURE_CHARS) {
    if (rawText.length <= MAX_JSON_PARSE_CHARS) {
      const formBody = tryParseBatchExecuteForm(rawText);
      if (formBody !== null) {
        return formBody;
      }
      const chunkedResp = tryParseBatchExecuteResponse(rawText);
      if (chunkedResp !== null) {
        return chunkedResp;
      }
      const stripped = rawText.replace(/^\)\]\}'\s*\n?/, "").trim();
      const parsedJson = tryParseJsonString(stripped);
      if (parsedJson.ok) {
        return sanitizeJsonValue(parsedJson.value, 0);
      }
    }
    const wholeRedacted = redactWholeSecretString(rawText);
    if (wholeRedacted !== null) {
      return wholeRedacted;
    }
    const preRedacted = redactEmbeddedSecrets(rawText);
    return preRedacted.length > maxPlainTextChars ? truncatePreview(preRedacted, maxPlainTextChars) : preRedacted;
  }
  function sanitizeJsonValue(value, depth = 0, keyHint) {
    if (value === null || value === void 0)
      return value;
    if (typeof value === "boolean" || typeof value === "number")
      return value;
    if (typeof value === "string") {
      if (keyHint && (isExactSensitiveKey(keyHint) || STRICT_SENSITIVE_KEY_PATTERN.test(keyHint))) {
        return `[REDACTED:${keyHint}:len=${value.length}]`;
      }
      if (depth === 0) {
        const formBody = tryParseBatchExecuteForm(value);
        if (formBody !== null)
          return formBody;
        const chunkedResp = tryParseBatchExecuteResponse(value);
        if (chunkedResp !== null)
          return chunkedResp;
      }
      if (depth <= MAX_NESTED_JSON_PARSE_DEPTH || keyHint === "f.req") {
        const stripped = depth === 0 ? value.replace(/^\)\]\}'\s*\n?/, "").trim() : value;
        const parsed = tryParseJsonString(stripped);
        if (parsed.ok) {
          return sanitizeJsonValue(parsed.value, depth + 1, keyHint);
        }
      }
      return sanitizeString(value, keyHint);
    }
    if (depth >= MAX_DEPTH) {
      return "[MAX_DEPTH]";
    }
    if (Array.isArray(value)) {
      const expanded = expandBoqTuple(value, depth);
      if (expanded !== null) {
        return expanded;
      }
      const sliced = value.slice(0, MAX_ARRAY_ITEMS).map((item) => sanitizeJsonValue(item, depth + 1, keyHint === "f.req" ? "f.req" : void 0));
      if (value.length > MAX_ARRAY_ITEMS) {
        sliced.push(`[TRUNCATED_ARRAY:total=${value.length}]`);
      }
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
      if (entries.length > MAX_OBJECT_KEYS) {
        result.__truncatedKeys = entries.length - MAX_OBJECT_KEYS;
      }
      return result;
    }
    return String(value);
  }
  function sanitizeCaptureEvent(event) {
    const { url, path } = sanitizeUrl(event.url);
    const reqHeaders = sanitizeHeaders(event.requestHeaders);
    const resHeaders = sanitizeHeaders(event.responseHeaders);
    const requestHeaderNames = Array.from(/* @__PURE__ */ new Set([...event.requestHeaderNames ?? [], ...reqHeaders.headerNames]));
    const responseHeaderNames = Array.from(/* @__PURE__ */ new Set([...event.responseHeaderNames ?? [], ...resHeaders.headerNames]));
    const sanitized = {
      ...event.id ? { id: event.id } : {},
      recordedAt: event.recordedAt || (/* @__PURE__ */ new Date()).toISOString(),
      site: event.site || "flow",
      source: event.source,
      method: (event.method || "GET").toUpperCase(),
      url,
      path: event.path || path,
      ...event.status !== void 0 ? { status: event.status } : {},
      ...event.durationMs !== void 0 ? { durationMs: event.durationMs } : {},
      ...requestHeaderNames.length > 0 ? { requestHeaderNames } : {},
      ...responseHeaderNames.length > 0 ? { responseHeaderNames } : {},
      ...Object.keys(reqHeaders.sanitizedHeaders).length > 0 ? { requestHeaders: reqHeaders.sanitizedHeaders } : {},
      ...Object.keys(resHeaders.sanitizedHeaders).length > 0 ? { responseHeaders: resHeaders.sanitizedHeaders } : {},
      ...event.requestBody !== void 0 ? { requestBody: sanitizeJsonValue(event.requestBody, 0) } : {},
      ...event.responseBody !== void 0 ? { responseBody: sanitizeJsonValue(event.responseBody, 0) } : {},
      ...event.pageUrl ? { pageUrl: sanitizeUrl(event.pageUrl).url } : {},
      ...event.note ? { note: sanitizeString(event.note) } : {}
    };
    return sanitized;
  }

  // src/main-world-hook.ts
  var BRIDGE_CHANNEL = "__wab_bridge__";
  var EXACT_CAPTURE_HOSTS = /* @__PURE__ */ new Set([
    "flow.google.com",
    "labs.google",
    "flowmusic.app",
    "storage.googleapis.com"
  ]);
  var EXCLUDED_NOISE_HOSTS = /* @__PURE__ */ new Set([
    "fonts.googleapis.com",
    "firebaselogging-pa.googleapis.com",
    "firebaselogging.googleapis.com",
    "clientservices.googleapis.com",
    "optimizationguide-pa.googleapis.com",
    "play.googleapis.com",
    "update.googleapis.com",
    "safebrowsing.googleapis.com",
    "content-autofill.googleapis.com",
    "firebaseinstallations.googleapis.com",
    "ogads-pa.clients6.google.com",
    "waa-pa.clients6.google.com",
    "signaler-pa.clients6.google.com"
  ]);
  var AUDIO_EXT_RE = /\.(?:wav|mp3|m4a|ogg|flac)(?:$|\?)/i;
  var FRONTEND_STATIC_EXT_RE = /\.(?:js|mjs|cjs|css|map|svg|png|jpe?g|webp|gif|avif|ico|woff2?|ttf|otf|eot)(?:$|\?)/i;
  var MAX_RESPONSE_STREAM_BYTES = 2 * 1024 * 1024;
  var MAX_FETCH_SSE_STREAM_BYTES = 256 * 1024;
  var RESPONSE_STREAM_TIMEOUT_MS = 6e4;
  var FETCH_STREAM_SNAPSHOT_DEBOUNCE_MS = 1500;
  var XHR_STREAM_SNAPSHOT_DEBOUNCE_MS = 1500;
  var MAGIC_PEEK_BYTES = 16;
  var MAGIC_PEEK_TIMEOUT_MS = 5e3;
  var MAX_SSE_CAPTURE_EVENTS = 40;
  var MAX_SSE_TOTAL_BYTES = 128 * 1024;
  var MAX_SSE_FRAME_PREVIEW_CHARS = 4096;
  var MAX_WS_TEXT_FRAMES = 40;
  var MAX_WS_BINARY_EVENTS = 15;
  var MAX_WS_TOTAL_BYTES = 128 * 1024;
  var MAX_WS_FRAME_PREVIEW_CHARS = 4096;
  var WS_BINARY_THROTTLE_MS = 1e3;
  var MAX_TEXT_REQUEST_BODY_BYTES = 256 * 1024;
  var DOWNLOAD_CLICK_DEDUPE_MS = 300;
  var requestTextDecoder = new TextDecoder("utf-8", { fatal: true });
  var captureEnabled = false;
  var trackedWebSockets = 0;
  var trackedEventSources = 0;
  function isTopFrame() {
    try {
      return window === window.top;
    } catch {
      return false;
    }
  }
  function isLoopbackHost(hostname) {
    const host = hostname.toLowerCase();
    return host === "localhost" || host.endsWith(".localhost") || host === "127.0.0.1" || host === "::1" || host === "[::1]";
  }
  function detectCaptureSite(hostname = window.location.hostname) {
    const host = hostname.toLowerCase();
    if (host === "flowmusic.app" || host.endsWith(".flowmusic.app")) {
      return "flowmusic";
    }
    return "flow";
  }
  function isSkippedStaticAsset(pathname) {
    if (AUDIO_EXT_RE.test(pathname)) return false;
    if (pathname.startsWith("/_next/static/")) return true;
    if (FRONTEND_STATIC_EXT_RE.test(pathname)) return true;
    return false;
  }
  function isExcludedGoogleNoiseHost(host) {
    if (EXCLUDED_NOISE_HOSTS.has(host)) return true;
    if (host.startsWith("firebaselogging") && host.endsWith(".googleapis.com")) return true;
    return false;
  }
  function isAllowedCaptureHost(hostname, pathname = "") {
    const host = hostname.toLowerCase();
    if (isExcludedGoogleNoiseHost(host)) return false;
    if (host === "flowmusic.app" || host.endsWith(".flowmusic.app")) {
      return !isSkippedStaticAsset(pathname);
    }
    if (EXACT_CAPTURE_HOSTS.has(host)) {
      return !pathname.startsWith("/_next/static/");
    }
    if (host.endsWith(".labs.google")) return true;
    if (host.endsWith(".storage.googleapis.com")) return true;
    if (host === "googleusercontent.com" || host.endsWith(".googleusercontent.com")) {
      if (detectCaptureSite() === "flowmusic") {
        return !isSkippedStaticAsset(pathname);
      }
      return true;
    }
    if (host === "clients6.google.com" || host.endsWith(".clients6.google.com")) {
      return true;
    }
    if (host.endsWith(".googleapis.com")) {
      return true;
    }
    if (host.endsWith(".google") && host !== "google") {
      return true;
    }
    return false;
  }
  function isTargetUrl(rawUrl) {
    try {
      const parsed = new URL(rawUrl, window.location.href);
      const allowed = isAllowedCaptureHost(parsed.hostname, parsed.pathname);
      return { allowed, absUrl: parsed.href, pathname: parsed.pathname };
    } catch {
      return { allowed: false, absUrl: rawUrl, pathname: "" };
    }
  }
  function isRealtimeTargetUrl(rawUrl) {
    if (detectCaptureSite() !== "flowmusic") {
      return isTargetUrl(rawUrl);
    }
    try {
      const parsed = new URL(rawUrl, window.location.href);
      const host = parsed.hostname.toLowerCase();
      if (isLoopbackHost(host) || isExcludedGoogleNoiseHost(host)) {
        return { allowed: false, absUrl: parsed.href, pathname: parsed.pathname };
      }
      const allowed = host === "flowmusic.app" || host.endsWith(".flowmusic.app") || host.endsWith(".googleapis.com") || host === "clients6.google.com" || host.endsWith(".clients6.google.com") || host === "googleusercontent.com" || host.endsWith(".googleusercontent.com") || host.endsWith(".google") && host !== "google";
      return { allowed, absUrl: parsed.href, pathname: parsed.pathname };
    } catch {
      return { allowed: false, absUrl: rawUrl, pathname: "" };
    }
  }
  function bytesToHex(bytes) {
    let out = "";
    for (let i = 0; i < bytes.byteLength; i++) {
      out += bytes[i].toString(16).padStart(2, "0");
    }
    return out;
  }
  function parseContentLength(raw) {
    if (!raw) return void 0;
    const num = Number(raw);
    return Number.isFinite(num) && num >= 0 ? Math.floor(num) : void 0;
  }
  var HOOK_SENSITIVE_HEADER_RE = /^(authorization|cookie|set-cookie|x-server-token|x-goog-api-key|x-browser-validation|proxy-authorization)$/i;
  var HOOK_REDACTED_MARKER_RE = /^\[REDACTED[^\]]*\]$/;
  function redactHookHeaderValue(key, value) {
    if (HOOK_SENSITIVE_HEADER_RE.test(key.trim())) {
      const trimmed = value.trim();
      if (HOOK_REDACTED_MARKER_RE.test(trimmed)) return trimmed;
      return `[REDACTED_HEADER:len=${value.length}]`;
    }
    return value;
  }
  function normalizeHeaders(headersInit) {
    const out = {};
    if (!headersInit) return out;
    try {
      if (headersInit instanceof Headers) {
        headersInit.forEach((value, key) => {
          out[key] = redactHookHeaderValue(key, value);
        });
      } else if (Array.isArray(headersInit)) {
        for (const pair of headersInit) {
          if (pair && pair.length >= 2) {
            const k = String(pair[0]);
            out[k] = redactHookHeaderValue(k, String(pair[1]));
          }
        }
      } else if (typeof headersInit === "object") {
        for (const [key, value] of Object.entries(headersInit)) {
          out[key] = redactHookHeaderValue(key, String(value));
        }
      }
    } catch {
    }
    return out;
  }
  function isTextLikeBlobType(rawType) {
    const lower = rawType.toLowerCase();
    return !lower || lower.includes("json") || lower.includes("text") || lower.includes("form");
  }
  function formatBinaryBlobPlaceholder(blob) {
    return `[BINARY_REQUEST_BLOB:type=${blob.type || "unknown"}:size=${blob.size}]`;
  }
  function decodeRequestBytesIfText(bytes) {
    try {
      const text = requestTextDecoder.decode(bytes);
      return { decoded: true, value: parseAndSanitizeBodyText(text) };
    } catch {
      return { decoded: false };
    }
  }
  function tryDecodeRequestBlob(body) {
    if (!(body instanceof Blob)) return null;
    if (body.size > MAX_TEXT_REQUEST_BODY_BYTES || !isTextLikeBlobType(body.type)) return null;
    const fallback = formatBinaryBlobPlaceholder(body);
    return body.arrayBuffer().then((buf) => {
      const res = decodeRequestBytesIfText(new Uint8Array(buf));
      return res.decoded ? res.value : fallback;
    }).catch(() => fallback);
  }
  function summarizeRequestBody(body) {
    if (body === null || body === void 0) return void 0;
    if (typeof body === "string") {
      return parseAndSanitizeBodyText(body);
    }
    if (body instanceof URLSearchParams) {
      return parseAndSanitizeBodyText(body.toString());
    }
    if (body instanceof FormData) {
      const summary = {};
      body.forEach((value, key) => {
        if (typeof value === "string") {
          summary[key] = parseAndSanitizeBodyText(value);
        } else {
          summary[key] = {
            __type: "File",
            name: value.name,
            type: value.type,
            size: value.size
          };
        }
      });
      return summary;
    }
    if (body instanceof Blob) {
      return formatBinaryBlobPlaceholder(body);
    }
    if (body instanceof ArrayBuffer || ArrayBuffer.isView(body)) {
      if (body.byteLength <= MAX_TEXT_REQUEST_BODY_BYTES) {
        const view = body instanceof ArrayBuffer ? new Uint8Array(body) : new Uint8Array(body.buffer, body.byteOffset, body.byteLength);
        const res = decodeRequestBytesIfText(view);
        if (res.decoded) {
          return res.value;
        }
      }
      return `[BINARY_REQUEST_BUFFER:bytes=${body.byteLength}]`;
    }
    return "[UNSERIALIZABLE_BODY]";
  }
  function parseResponseHeadersString(raw) {
    const out = {};
    for (const line of raw.split(/\r?\n/)) {
      const idx = line.indexOf(":");
      if (idx <= 0) continue;
      const key = line.slice(0, idx).trim();
      const val = line.slice(idx + 1).trim();
      if (key) out[key] = redactHookHeaderValue(key, val);
    }
    return out;
  }
  function postCapture(event) {
    try {
      const sanitized = sanitizeCaptureEvent(event);
      window.postMessage(
        {
          channel: BRIDGE_CHANNEL,
          type: "capture_event",
          event: sanitized
        },
        window.location.origin
      );
    } catch {
    }
  }
  function isTextOrJsonContentType(contentType) {
    const lower = contentType.toLowerCase();
    return lower.includes("application/json") || lower.includes("text/") || lower.includes("application/javascript") || lower.includes("+json") || lower.includes("application/x-www-form-urlencoded") || lower.includes("text/event-stream") || lower.includes("ndjson");
  }
  function isStreamingTextResponse(contentType, absUrl) {
    const lower = contentType.toLowerCase();
    if (lower.includes("text/event-stream") || lower.includes("application/x-ndjson") || lower.includes("application/ndjson") || lower.includes("application/stream+json")) {
      return true;
    }
    if (lower.includes("application/json") || lower.startsWith("text/") || !lower) {
      if (/(?:[?&]alt=sse(?:&|$)|[?&]stream=true(?:&|$)|\/stream\b|\/sse\b)/i.test(absUrl)) {
        return true;
      }
    }
    return false;
  }
  function isExplicitBinaryContentType(contentType) {
    const lower = contentType.toLowerCase();
    return lower.startsWith("image/") || lower.startsWith("video/") || lower.startsWith("audio/") || lower.startsWith("font/") || lower.includes("application/octet-stream") || lower.includes("application/zip") || lower.includes("application/x-zip") || lower.includes("application/wasm");
  }
  function isAudioOrBinaryMetaTarget(contentType, absUrl, pathname) {
    const lower = contentType.toLowerCase();
    if (lower.startsWith("audio/") || lower.startsWith("video/") || lower.includes("application/octet-stream") || lower.includes("application/zip") || lower.includes("application/x-zip")) {
      return true;
    }
    return AUDIO_EXT_RE.test(pathname) || AUDIO_EXT_RE.test(absUrl);
  }
  function shouldReadTextResponse(contentType, absUrl = "", pathname = "") {
    if (isAudioOrBinaryMetaTarget(contentType, absUrl, pathname)) return false;
    if (!contentType) return true;
    if (isExplicitBinaryContentType(contentType)) return false;
    return isTextOrJsonContentType(contentType);
  }
  async function peekResponseMagicHex(cloned, maxBytes = MAGIC_PEEK_BYTES, timeoutMs = MAGIC_PEEK_TIMEOUT_MS) {
    if (!cloned.body || typeof cloned.body.getReader !== "function") {
      return { bytesRead: 0 };
    }
    const reader = cloned.body.getReader();
    const collected = new Uint8Array(maxBytes);
    let bytesRead = 0;
    const timer = window.setTimeout(() => {
      reader.cancel("magic peek timeout").catch(() => {
      });
    }, timeoutMs);
    try {
      while (bytesRead < maxBytes) {
        const { value, done } = await reader.read();
        if (done) break;
        if (value && value.byteLength > 0) {
          const take = Math.min(value.byteLength, maxBytes - bytesRead);
          collected.set(value.subarray(0, take), bytesRead);
          bytesRead += take;
        }
      }
      reader.cancel("magic peek done").catch(() => {
      });
    } catch {
    } finally {
      window.clearTimeout(timer);
      try {
        reader.releaseLock();
      } catch {
      }
    }
    return bytesRead > 0 ? { magicHex: bytesToHex(collected.subarray(0, bytesRead)), bytesRead } : { bytesRead: 0 };
  }
  async function readClonedResponseText(cloned, maxBytes = MAX_RESPONSE_STREAM_BYTES, timeoutMs = RESPONSE_STREAM_TIMEOUT_MS, onChunkProgress) {
    if (!cloned.body || typeof cloned.body.getReader !== "function") {
      const text2 = await cloned.text();
      if (text2.length > maxBytes) {
        return {
          text: text2.slice(0, maxBytes),
          truncated: true,
          timedOut: false,
          totalBytes: text2.length
        };
      }
      return { text: text2, truncated: false, timedOut: false, totalBytes: text2.length };
    }
    const reader = cloned.body.getReader();
    const decoder = new TextDecoder("utf-8");
    let text = "";
    let totalBytes = 0;
    let truncated = false;
    let timedOut = false;
    const timer = window.setTimeout(() => {
      timedOut = true;
      reader.cancel("capture timeout").catch(() => {
      });
    }, timeoutMs);
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        if (value && value.byteLength > 0) {
          if (totalBytes + value.byteLength > maxBytes) {
            const remaining = Math.max(0, maxBytes - totalBytes);
            if (remaining > 0) {
              text += decoder.decode(value.subarray(0, remaining), { stream: true });
            }
            totalBytes += value.byteLength;
            truncated = true;
            reader.cancel("capture size limit").catch(() => {
            });
            break;
          }
          totalBytes += value.byteLength;
          text += decoder.decode(value, { stream: true });
          if (onChunkProgress) {
            onChunkProgress(text);
          }
        }
      }
      text += decoder.decode();
    } catch {
    } finally {
      window.clearTimeout(timer);
      try {
        reader.releaseLock();
      } catch {
      }
    }
    return { text, truncated, timedOut, totalBytes };
  }
  window.addEventListener("message", (event) => {
    if (event.source !== window) return;
    const data = event.data;
    if (!data || data.channel !== BRIDGE_CHANNEL) return;
    if (data.type === "set_capture_mode" && typeof data.enabled === "boolean") {
      const wasEnabled = captureEnabled;
      captureEnabled = data.enabled;
      if (!wasEnabled && captureEnabled && isTopFrame()) {
        const site = detectCaptureSite();
        postCapture({
          recordedAt: (/* @__PURE__ */ new Date()).toISOString(),
          site,
          source: "page",
          method: "HOOK_ACTIVE",
          url: window.location.href,
          path: window.location.pathname,
          responseBody: {
            site,
            hookActive: true,
            trackedWebSockets,
            trackedEventSources
          },
          pageUrl: window.location.href,
          note: "main_world_hook_active"
        });
      }
    }
  });
  var originalFetch = window.fetch.bind(window);
  window.fetch = function wabObservedFetch(input, init) {
    if (!captureEnabled) {
      return originalFetch(input, init);
    }
    let rawUrl = "";
    let method = "GET";
    let reqHeaders = {};
    let reqBody;
    let reqBodyPromise = null;
    let clonedRequest = null;
    let target;
    try {
      if (typeof input === "string") {
        rawUrl = input;
      } else if (input instanceof URL) {
        rawUrl = input.href;
      } else if (input instanceof Request) {
        rawUrl = input.url;
        method = input.method || "GET";
        reqHeaders = normalizeHeaders(input.headers);
      }
      if (init?.method) method = init.method;
      if (init?.headers) {
        reqHeaders = { ...reqHeaders, ...normalizeHeaders(init.headers) };
      }
      target = isTargetUrl(rawUrl);
      if (!target.allowed) {
        return originalFetch(input, init);
      }
      if (init?.body !== void 0) {
        reqBody = summarizeRequestBody(init.body);
        reqBodyPromise = tryDecodeRequestBlob(init.body);
      } else if (input instanceof Request && method.toUpperCase() !== "GET" && method.toUpperCase() !== "HEAD") {
        try {
          clonedRequest = input.clone();
        } catch {
          clonedRequest = null;
        }
      }
    } catch {
      return originalFetch(input, init);
    }
    const startedAt = performance.now();
    return originalFetch(input, init).then((response) => {
      let clonedResponse = null;
      let resHeaders = {};
      let contentType = "";
      let contentLengthHeader = null;
      let contentDisposition = null;
      let isAudioBinaryMeta = false;
      let isStreamText = false;
      const status = response.status;
      try {
        resHeaders = normalizeHeaders(response.headers);
        contentType = response.headers.get("content-type") ?? "";
        contentLengthHeader = response.headers.get("content-length");
        contentDisposition = response.headers.get("content-disposition");
        isAudioBinaryMeta = isAudioOrBinaryMetaTarget(contentType, target.absUrl, target.pathname);
        if (isAudioBinaryMeta) {
          try {
            clonedResponse = response.clone();
          } catch {
            clonedResponse = null;
          }
        } else if (shouldReadTextResponse(contentType, target.absUrl, target.pathname)) {
          isStreamText = isStreamingTextResponse(contentType, target.absUrl);
          try {
            clonedResponse = response.clone();
          } catch {
            clonedResponse = null;
          }
        }
      } catch {
        clonedResponse = null;
      }
      const site = detectCaptureSite();
      void (async () => {
        let snapshotTimer;
        try {
          let finalReqBody = reqBody;
          if (reqBodyPromise !== null) {
            finalReqBody = await reqBodyPromise;
          } else if (finalReqBody === void 0 && clonedRequest !== null) {
            try {
              const reqContentType = clonedRequest.headers.get("content-type") ?? "";
              if (!reqContentType || isTextOrJsonContentType(reqContentType)) {
                const reqText = await clonedRequest.text();
                if (reqText.length > 0) {
                  finalReqBody = parseAndSanitizeBodyText(reqText);
                }
              } else {
                const buf = await clonedRequest.arrayBuffer();
                if (buf.byteLength > 0) {
                  finalReqBody = `[BINARY_REQUEST_BODY:contentType=${reqContentType}:bytes=${buf.byteLength}]`;
                }
              }
            } catch {
              finalReqBody = "[UNREADABLE_REQUEST_BODY]";
            }
          }
          let responseBody;
          let note;
          if (isAudioBinaryMeta) {
            const contentLength = parseContentLength(contentLengthHeader);
            const peek = clonedResponse ? await peekResponseMagicHex(clonedResponse) : { bytesRead: 0 };
            responseBody = {
              __binarySummary: true,
              ...contentType ? { contentType } : {},
              ...contentLength !== void 0 ? { contentLength } : {},
              ...contentDisposition ? { contentDisposition } : {},
              bytesRead: peek.bytesRead,
              ...peek.magicHex ? { magicHex: peek.magicHex } : {}
            };
            note = "audio_binary_metadata";
          } else if (clonedResponse !== null) {
            try {
              const maxBytes = isStreamText ? MAX_FETCH_SSE_STREAM_BYTES : MAX_RESPONSE_STREAM_BYTES;
              let lastSnapshotLen = 0;
              const scheduleStreamSnapshot = isStreamText ? (partialText) => {
                if (!captureEnabled || partialText.length <= lastSnapshotLen) return;
                if (snapshotTimer !== void 0) {
                  window.clearTimeout(snapshotTimer);
                }
                snapshotTimer = window.setTimeout(() => {
                  snapshotTimer = void 0;
                  if (!captureEnabled) return;
                  lastSnapshotLen = partialText.length;
                  postCapture({
                    recordedAt: (/* @__PURE__ */ new Date()).toISOString(),
                    site,
                    source: "fetch",
                    method,
                    url: target.absUrl,
                    path: target.pathname,
                    status,
                    durationMs: Math.round(performance.now() - startedAt),
                    requestHeaders: reqHeaders,
                    responseHeaders: resHeaders,
                    requestBody: finalReqBody,
                    responseBody: parseAndSanitizeBodyText(partialText, MAX_FETCH_SSE_STREAM_BYTES),
                    pageUrl: window.location.href,
                    note: "fetch_stream_snapshot"
                  });
                }, FETCH_STREAM_SNAPSHOT_DEBOUNCE_MS);
              } : void 0;
              const readResult = await readClonedResponseText(
                clonedResponse,
                maxBytes,
                RESPONSE_STREAM_TIMEOUT_MS,
                scheduleStreamSnapshot
              );
              if (snapshotTimer !== void 0) {
                window.clearTimeout(snapshotTimer);
                snapshotTimer = void 0;
              }
              responseBody = parseAndSanitizeBodyText(readResult.text, maxBytes);
              if (readResult.truncated || readResult.timedOut) {
                note = readResult.timedOut ? "stream_capture_timed_out_partial" : "stream_capture_size_limited";
              } else if (isStreamText) {
                note = "fetch_stream_complete";
              }
            } catch {
              if (snapshotTimer !== void 0) {
                window.clearTimeout(snapshotTimer);
                snapshotTimer = void 0;
              }
              responseBody = "[UNREADABLE_TEXT_RESPONSE]";
            }
          } else if (contentType) {
            responseBody = `[BINARY_RESPONSE:contentType=${contentType}]`;
          }
          const durationMs = Math.round(performance.now() - startedAt);
          postCapture({
            recordedAt: (/* @__PURE__ */ new Date()).toISOString(),
            site,
            source: "fetch",
            method,
            url: target.absUrl,
            path: target.pathname,
            status,
            durationMs,
            requestHeaders: reqHeaders,
            responseHeaders: resHeaders,
            requestBody: finalReqBody,
            responseBody,
            pageUrl: window.location.href,
            ...note ? { note } : {}
          });
        } catch {
          if (snapshotTimer !== void 0) {
            window.clearTimeout(snapshotTimer);
          }
        }
      })();
      return response;
    });
  };
  var xhrMetaMap = /* @__PURE__ */ new WeakMap();
  var origXhrOpen = XMLHttpRequest.prototype.open;
  var origXhrSetRequestHeader = XMLHttpRequest.prototype.setRequestHeader;
  var origXhrSend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function wabXhrOpen(method, url, async, username, password) {
    if (captureEnabled) {
      try {
        const absUrl = typeof url === "string" ? url : url.href;
        xhrMetaMap.set(this, {
          method: String(method || "GET").toUpperCase(),
          url: absUrl,
          headers: {},
          lastFlushedLen: 0,
          isLongStream: absUrl.includes("TYPE=xmlhttp") || absUrl.includes("RID=rpc") || absUrl.includes("webchannel")
        });
      } catch {
      }
    }
    return origXhrOpen.call(this, method, url, async ?? true, username ?? null, password ?? null);
  };
  XMLHttpRequest.prototype.setRequestHeader = function wabXhrSetHeader(name, value) {
    if (captureEnabled) {
      const meta = xhrMetaMap.get(this);
      if (meta) {
        meta.headers[name] = redactHookHeaderValue(name, value);
      }
    }
    return origXhrSetRequestHeader.call(this, name, value);
  };
  function emitXhrCapture(xhr, meta, target, note) {
    try {
      const durationMs = meta.startedAt ? Math.round(performance.now() - meta.startedAt) : void 0;
      let resHeaders = {};
      let contentType = "";
      let contentLengthHeader = null;
      let contentDisposition = null;
      try {
        resHeaders = parseResponseHeadersString(xhr.getAllResponseHeaders() || "");
        contentType = xhr.getResponseHeader("content-type") ?? "";
        contentLengthHeader = xhr.getResponseHeader("content-length");
        contentDisposition = xhr.getResponseHeader("content-disposition");
      } catch {
      }
      const contentLength = parseContentLength(contentLengthHeader);
      const respType = xhr.responseType || "";
      const site = detectCaptureSite();
      const dispatch = (responseBody2, finalNote) => {
        const sendEvent = (requestBody) => {
          postCapture({
            recordedAt: (/* @__PURE__ */ new Date()).toISOString(),
            site,
            source: "xhr",
            method: meta.method,
            url: target.absUrl,
            path: target.pathname,
            status: xhr.status || void 0,
            durationMs,
            requestHeaders: meta.headers,
            responseHeaders: resHeaders,
            requestBody,
            responseBody: responseBody2,
            pageUrl: window.location.href,
            ...finalNote ? { note: finalNote } : {}
          });
        };
        if (meta.bodyPromise) {
          void meta.bodyPromise.then(
            (resolved) => sendEvent(resolved),
            () => sendEvent(meta.body)
          );
          return;
        }
        sendEvent(meta.body);
      };
      if (respType === "arraybuffer") {
        let byteLength = 0;
        let magicHex;
        try {
          const buf = xhr.response;
          if (buf instanceof ArrayBuffer) {
            byteLength = buf.byteLength;
            if (byteLength > 0) {
              magicHex = bytesToHex(new Uint8Array(buf, 0, Math.min(MAGIC_PEEK_BYTES, byteLength)));
            }
          }
        } catch {
        }
        dispatch(
          {
            __binarySummary: true,
            responseType: "arraybuffer",
            ...contentType ? { contentType } : {},
            ...contentLength !== void 0 ? { contentLength } : {},
            ...contentDisposition ? { contentDisposition } : {},
            byteLength,
            ...magicHex ? { magicHex } : {}
          },
          note ?? "xhr_binary_arraybuffer"
        );
        return;
      }
      if (respType === "blob") {
        let blob = null;
        try {
          const candidate = xhr.response;
          if (candidate instanceof Blob) blob = candidate;
        } catch {
          blob = null;
        }
        if (blob) {
          const finalContentType = contentType || blob.type || void 0;
          const baseSummary = {
            __binarySummary: true,
            responseType: "blob",
            ...finalContentType ? { contentType: finalContentType } : {},
            ...contentLength !== void 0 ? { contentLength } : {},
            ...contentDisposition ? { contentDisposition } : {},
            byteLength: blob.size
          };
          if (blob.size > 0 && typeof blob.slice === "function") {
            void blob.slice(0, MAGIC_PEEK_BYTES).arrayBuffer().then((headBuf) => {
              const magicHex = headBuf.byteLength > 0 ? bytesToHex(new Uint8Array(headBuf)) : void 0;
              dispatch(
                {
                  ...baseSummary,
                  ...magicHex ? { magicHex } : {}
                },
                note ?? "xhr_binary_blob"
              );
            }).catch(() => {
              dispatch(baseSummary, note ?? "xhr_binary_blob");
            });
            return;
          }
          dispatch(baseSummary, note ?? "xhr_binary_blob");
          return;
        }
        dispatch(
          {
            __binarySummary: true,
            responseType: "blob",
            ...contentType ? { contentType } : {},
            ...contentLength !== void 0 ? { contentLength } : {},
            ...contentDisposition ? { contentDisposition } : {}
          },
          note ?? "xhr_binary_blob"
        );
        return;
      }
      if (respType === "json") {
        let responseBody2;
        try {
          responseBody2 = xhr.response;
        } catch {
          responseBody2 = "[UNREADABLE_JSON_RESPONSE]";
        }
        dispatch(responseBody2, note);
        return;
      }
      let responseBody;
      let textLen = 0;
      if ((respType === "" || respType === "text") && shouldReadTextResponse(contentType, target.absUrl, target.pathname)) {
        try {
          const text = typeof xhr.responseText === "string" ? xhr.responseText : "";
          textLen = text.length;
          if (textLen > 0) {
            responseBody = parseAndSanitizeBodyText(text);
          }
        } catch {
          responseBody = "[UNREADABLE_TEXT_RESPONSE]";
        }
      } else if (isAudioOrBinaryMetaTarget(contentType, target.absUrl, target.pathname)) {
        responseBody = {
          __binarySummary: true,
          responseType: respType || "text",
          ...contentType ? { contentType } : {},
          ...contentLength !== void 0 ? { contentLength } : {},
          ...contentDisposition ? { contentDisposition } : {}
        };
      } else if (contentType) {
        responseBody = `[BINARY_RESPONSE:contentType=${contentType}]`;
      }
      meta.lastFlushedLen = textLen;
      dispatch(responseBody, note);
    } catch {
    }
  }
  XMLHttpRequest.prototype.send = function wabXhrSend(body) {
    if (captureEnabled) {
      const meta = xhrMetaMap.get(this);
      if (meta) {
        const target = isTargetUrl(meta.url);
        if (target.allowed) {
          meta.startedAt = performance.now();
          if (body !== void 0 && body !== null && !(body instanceof Document)) {
            meta.body = summarizeRequestBody(body);
            const blobPromise = tryDecodeRequestBlob(body);
            if (blobPromise !== null) {
              meta.bodyPromise = blobPromise.then((resolved) => {
                meta.body = resolved;
                return resolved;
              });
            }
          }
          if (meta.isLongStream) {
            const onStreamChunk = () => {
              if (!captureEnabled) return;
              try {
                if (this.readyState !== 3) return;
                if (this.responseType !== "" && this.responseType !== "text") return;
                const currentLen = typeof this.responseText === "string" ? this.responseText.length : 0;
                if (currentLen <= (meta.lastFlushedLen ?? 0)) return;
                if (meta.snapshotTimer !== void 0) {
                  window.clearTimeout(meta.snapshotTimer);
                }
                meta.snapshotTimer = window.setTimeout(() => {
                  meta.snapshotTimer = void 0;
                  if (this.readyState === 3) {
                    emitXhrCapture(this, meta, target, "xhr_stream_snapshot");
                  }
                }, XHR_STREAM_SNAPSHOT_DEBOUNCE_MS);
              } catch {
              }
            };
            this.addEventListener("progress", onStreamChunk);
            this.addEventListener("readystatechange", onStreamChunk);
          }
          let endReason;
          this.addEventListener(
            "abort",
            () => {
              endReason = "xhr_aborted";
            },
            { once: true }
          );
          this.addEventListener(
            "timeout",
            () => {
              endReason = "xhr_timeout";
            },
            { once: true }
          );
          this.addEventListener(
            "error",
            () => {
              endReason = "xhr_error";
            },
            { once: true }
          );
          this.addEventListener(
            "loadend",
            () => {
              if (meta.snapshotTimer !== void 0) {
                window.clearTimeout(meta.snapshotTimer);
                meta.snapshotTimer = void 0;
              }
              emitXhrCapture(this, meta, target, endReason);
            },
            { once: true }
          );
        }
      }
    }
    return origXhrSend.call(this, body ?? null);
  };
  if (typeof window.EventSource === "function") {
    const OriginalEventSource = window.EventSource;
    const WrappedEventSource = function wabEventSource(url, eventSourceInitDict) {
      const instance = new OriginalEventSource(url, eventSourceInitDict);
      try {
        const rawUrl = typeof url === "string" ? url : url.href;
        const target = isRealtimeTargetUrl(rawUrl);
        if (target.allowed) {
          const site = detectCaptureSite();
          let messageCount = 0;
          let totalBytes = 0;
          let errorLogged = false;
          let closed = false;
          trackedEventSources++;
          if (typeof instance.close === "function") {
            const origClose = instance.close.bind(instance);
            instance.close = function wabEventSourceClose() {
              if (!closed) {
                closed = true;
                trackedEventSources = Math.max(0, trackedEventSources - 1);
              }
              return origClose();
            };
          }
          instance.addEventListener("open", () => {
            if (!captureEnabled) return;
            postCapture({
              recordedAt: (/* @__PURE__ */ new Date()).toISOString(),
              site,
              source: "eventsource",
              method: "GET",
              url: target.absUrl,
              path: target.pathname,
              status: 200,
              pageUrl: window.location.href,
              note: "sse_open"
            });
          });
          instance.addEventListener("error", () => {
            if (!captureEnabled || errorLogged) return;
            errorLogged = true;
            postCapture({
              recordedAt: (/* @__PURE__ */ new Date()).toISOString(),
              site,
              source: "eventsource",
              method: "GET",
              url: target.absUrl,
              path: target.pathname,
              pageUrl: window.location.href,
              note: "sse_error"
            });
          });
          instance.addEventListener("message", (ev) => {
            if (!captureEnabled || messageCount >= MAX_SSE_CAPTURE_EVENTS) return;
            if (totalBytes >= MAX_SSE_TOTAL_BYTES) return;
            messageCount++;
            try {
              const rawData = typeof ev.data === "string" ? ev.data : String(ev.data ?? "");
              const remaining = MAX_SSE_TOTAL_BYTES - totalBytes;
              const budget = Math.min(MAX_SSE_FRAME_PREVIEW_CHARS, remaining);
              totalBytes += Math.min(rawData.length, budget);
              postCapture({
                recordedAt: (/* @__PURE__ */ new Date()).toISOString(),
                site,
                source: "eventsource",
                method: "GET",
                url: target.absUrl,
                path: target.pathname,
                status: 200,
                responseBody: parseAndSanitizeBodyText(rawData, budget),
                pageUrl: window.location.href,
                note: `sse_message_${messageCount}`
              });
            } catch {
            }
          });
        }
      } catch {
      }
      return instance;
    };
    WrappedEventSource.prototype = OriginalEventSource.prototype;
    Object.setPrototypeOf(WrappedEventSource, OriginalEventSource);
    window.EventSource = WrappedEventSource;
  }
  if (typeof window.WebSocket === "function") {
    const OriginalWebSocket = window.WebSocket;
    const WrappedWebSocket = function wabWebSocket(url, protocols) {
      const instance = protocols === void 0 ? new OriginalWebSocket(url) : new OriginalWebSocket(url, protocols);
      try {
        const rawUrl = typeof url === "string" ? url : url.href;
        const target = isRealtimeTargetUrl(rawUrl);
        if (target.allowed) {
          const site = detectCaptureSite();
          let textFrames = 0;
          let binaryFrames = 0;
          let binaryEventsEmitted = 0;
          let suppressedBinaryFrames = 0;
          let lastBinaryEmitAt = 0;
          let totalTextBytes = 0;
          let totalBinaryBytes = 0;
          let errorLogged = false;
          let closed = false;
          trackedWebSockets++;
          const recordBinaryFrame = (direction, data) => {
            if (!captureEnabled) return;
            binaryFrames++;
            const size = data instanceof Blob ? data.size : data.byteLength;
            totalBinaryBytes += size;
            const now = Date.now();
            if (binaryEventsEmitted >= MAX_WS_BINARY_EVENTS || now - lastBinaryEmitAt < WS_BINARY_THROTTLE_MS) {
              suppressedBinaryFrames++;
              return;
            }
            const skippedSinceLast = suppressedBinaryFrames;
            suppressedBinaryFrames = 0;
            lastBinaryEmitAt = now;
            binaryEventsEmitted++;
            const emitBinary = (magicHex, mimeType) => {
              const payload = {
                binaryBytes: size,
                ...magicHex ? { magicHex } : {},
                ...mimeType ? { mimeType } : {},
                ...skippedSinceLast > 0 ? { throttledSinceLast: skippedSinceLast } : {}
              };
              postCapture({
                recordedAt: (/* @__PURE__ */ new Date()).toISOString(),
                site,
                source: "websocket",
                method: direction === "send" ? "WS_SEND" : "WS_RECV",
                url: target.absUrl,
                path: target.pathname,
                ...direction === "send" ? { requestBody: payload } : { responseBody: payload },
                pageUrl: window.location.href,
                note: `ws_${direction}_binary_${binaryEventsEmitted}`
              });
            };
            if (data instanceof Blob) {
              if (data.size > 0 && typeof data.slice === "function") {
                void data.slice(0, MAGIC_PEEK_BYTES).arrayBuffer().then((headBuf) => {
                  const hex = headBuf.byteLength > 0 ? bytesToHex(new Uint8Array(headBuf)) : void 0;
                  emitBinary(hex, data.type || void 0);
                }).catch(() => emitBinary(void 0, data.type || void 0));
              } else {
                emitBinary(void 0, data.type || void 0);
              }
              return;
            }
            const view = data instanceof ArrayBuffer ? new Uint8Array(data, 0, Math.min(MAGIC_PEEK_BYTES, data.byteLength)) : new Uint8Array(
              data.buffer,
              data.byteOffset,
              Math.min(MAGIC_PEEK_BYTES, data.byteLength)
            );
            emitBinary(view.byteLength > 0 ? bytesToHex(view) : void 0);
          };
          const recordTextFrame = (direction, rawText) => {
            if (!captureEnabled) return;
            if (textFrames >= MAX_WS_TEXT_FRAMES || totalTextBytes >= MAX_WS_TOTAL_BYTES) return;
            textFrames++;
            const remaining = MAX_WS_TOTAL_BYTES - totalTextBytes;
            const budget = Math.min(MAX_WS_FRAME_PREVIEW_CHARS, remaining);
            totalTextBytes += Math.min(rawText.length, budget);
            const sanitizedBody = parseAndSanitizeBodyText(rawText, budget);
            postCapture({
              recordedAt: (/* @__PURE__ */ new Date()).toISOString(),
              site,
              source: "websocket",
              method: direction === "send" ? "WS_SEND" : "WS_RECV",
              url: target.absUrl,
              path: target.pathname,
              ...direction === "send" ? { requestBody: sanitizedBody } : { responseBody: sanitizedBody },
              pageUrl: window.location.href,
              note: `ws_${direction}_text_${textFrames}`
            });
          };
          instance.addEventListener("open", () => {
            if (!captureEnabled) return;
            postCapture({
              recordedAt: (/* @__PURE__ */ new Date()).toISOString(),
              site,
              source: "websocket",
              method: "WS_CONNECT",
              url: target.absUrl,
              path: target.pathname,
              status: 101,
              pageUrl: window.location.href,
              note: "ws_open"
            });
          });
          instance.addEventListener("error", () => {
            if (!captureEnabled || errorLogged) return;
            errorLogged = true;
            postCapture({
              recordedAt: (/* @__PURE__ */ new Date()).toISOString(),
              site,
              source: "websocket",
              method: "WS_ERROR",
              url: target.absUrl,
              path: target.pathname,
              pageUrl: window.location.href,
              note: "ws_error"
            });
          });
          const origSend = instance.send.bind(instance);
          instance.send = function wabWsSend(data) {
            if (captureEnabled) {
              try {
                if (typeof data === "string") {
                  recordTextFrame("send", data);
                } else if (data instanceof Blob || data instanceof ArrayBuffer || ArrayBuffer.isView(data)) {
                  recordBinaryFrame("send", data);
                }
              } catch {
              }
            }
            return origSend(data);
          };
          instance.addEventListener("message", (ev) => {
            if (!captureEnabled) return;
            try {
              if (typeof ev.data === "string") {
                recordTextFrame("recv", ev.data);
              } else if (ev.data instanceof Blob || ev.data instanceof ArrayBuffer || ArrayBuffer.isView(ev.data)) {
                recordBinaryFrame("recv", ev.data);
              }
            } catch {
            }
          });
          instance.addEventListener("close", (ev) => {
            if (!closed) {
              closed = true;
              trackedWebSockets = Math.max(0, trackedWebSockets - 1);
            }
            if (!captureEnabled) return;
            postCapture({
              recordedAt: (/* @__PURE__ */ new Date()).toISOString(),
              site,
              source: "websocket",
              method: "WS_CLOSE",
              url: target.absUrl,
              path: target.pathname,
              responseBody: {
                code: ev.code,
                reason: ev.reason,
                wasClean: ev.wasClean,
                textFrames,
                binaryFrames,
                totalTextBytes,
                totalBinaryBytes,
                suppressedBinaryFrames
              },
              pageUrl: window.location.href,
              note: "ws_close"
            });
          });
        }
      } catch {
      }
      return instance;
    };
    WrappedWebSocket.prototype = OriginalWebSocket.prototype;
    Object.setPrototypeOf(WrappedWebSocket, OriginalWebSocket);
    window.WebSocket = WrappedWebSocket;
  }
  var recentDownloadClicks = /* @__PURE__ */ new WeakMap();
  function summarizeDownloadHref(rawHref) {
    try {
      const parsed = new URL(rawHref, window.location.href);
      const scheme = parsed.protocol.toLowerCase();
      if (scheme === "data:") {
        const semi = rawHref.indexOf(",");
        const prefix = semi > 0 ? rawHref.slice(0, semi) : "data:";
        return {
          url: `${prefix},[REDACTED_DATA_URI:len=${rawHref.length}]`,
          pathname: prefix,
          scheme,
          isBlob: false
        };
      }
      if (scheme === "blob:") {
        return {
          url: parsed.href,
          pathname: parsed.pathname,
          scheme,
          isBlob: true
        };
      }
      return {
        url: parsed.href,
        pathname: parsed.pathname,
        scheme,
        isBlob: false
      };
    } catch {
      return {
        url: rawHref,
        pathname: rawHref.split("?")[0] ?? rawHref,
        scheme: "",
        isBlob: rawHref.startsWith("blob:")
      };
    }
  }
  function recordAnchorDownload(anchor, trigger) {
    if (!captureEnabled) return;
    try {
      const hasDownloadAttr = anchor.hasAttribute("download");
      const rawHref = anchor.getAttribute("href") || anchor.href || "";
      if (!rawHref) return;
      const isAudioUrl = AUDIO_EXT_RE.test(rawHref);
      if (!hasDownloadAttr && !isAudioUrl) return;
      const now = Date.now();
      const prev = recentDownloadClicks.get(anchor);
      if (prev && prev.href === rawHref && now - prev.ts < DOWNLOAD_CLICK_DEDUPE_MS) {
        return;
      }
      recentDownloadClicks.set(anchor, { href: rawHref, ts: now });
      const downloadFilename = anchor.getAttribute("download") ?? anchor.download ?? "";
      const hrefInfo = summarizeDownloadHref(rawHref);
      postCapture({
        recordedAt: (/* @__PURE__ */ new Date()).toISOString(),
        site: detectCaptureSite(),
        source: "page",
        method: "DOWNLOAD_CLICK",
        url: hrefInfo.url,
        path: hrefInfo.pathname,
        requestBody: {
          download: downloadFilename,
          hasDownloadAttr,
          trigger,
          ...hrefInfo.isBlob ? { blobUrl: true } : {}
        },
        pageUrl: window.location.href,
        note: `download_click:${trigger}`
      });
    } catch {
    }
  }
  if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
    document.addEventListener(
      "click",
      (ev) => {
        if (!captureEnabled) return;
        try {
          const target = ev.target;
          const anchor = target?.closest?.("a");
          if (anchor) {
            recordAnchorDownload(anchor, "dom_click");
          }
        } catch {
        }
      },
      true
    );
  }
  if (typeof HTMLAnchorElement === "function" && HTMLAnchorElement.prototype?.click) {
    const origAnchorClick = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function wabAnchorClick() {
      if (captureEnabled) {
        recordAnchorDownload(this, "programmatic_click");
      }
      return origAnchorClick.call(this);
    };
  }
  try {
    window.postMessage(
      {
        channel: BRIDGE_CHANNEL,
        type: "main_hook_ready"
      },
      window.location.origin
    );
  } catch {
  }
})();

"use strict";
(() => {
  if (window.__wabFlowMusicDriverLoaded) return;
  window.__wabFlowMusicDriverLoaded = true;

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

  // ../protocol/dist/sanitize.js
  var SENSITIVE_HEADER_PATTERN = /^(authorization|proxy-authorization|cookie|set-cookie|x-api-key|x-auth-token|x-csrf-token|x-xsrf-token|x-goog-api-key|x-goog-authuser|x-client-data|x-browser-validation|x-server-token|sapisidhash)$/i;
  var STRICT_SENSITIVE_KEY_PATTERN = /(^|[_-])(authorization|cookie|set-cookie|recaptcha|recaptchatoken|captcha_?token|access_?token|id_?token|refresh_?token|session_?token|csrf_?token|xsrf_?token|api_?key|secret|password|passwd|private_?key|bearer)$/i;
  var EXACT_SENSITIVE_KEYS = /* @__PURE__ */ new Set(["at", "xsrf", "xsrftoken"]);
  var GENERIC_TOKEN_KEY_PATTERN = /(token|signature|sig|auth|credential|session)$/i;
  var SENSITIVE_QUERY_PARAM_PATTERN = /^(token|key|api_?key|auth|sig|signature|x-goog-signature|x-goog-credential|x-goog-api-key|x-goog-security-token|x-amz-signature|x-amz-credential|x-amz-security-token|policy|key-pair-id|googleaccessid|cookie|recaptcha|recaptcha_?token|access_?token|id_?token|session|sapisid|sid|gsessionid|at)$/i;
  var FORBIDDEN_ERROR_DETAIL_KEYS = /* @__PURE__ */ new Set([
    "pagesend",
    "pagecreate",
    "createresponseheaders",
    "sendresponseheaders",
    "sendurl",
    "batchexecuteurltemplate",
    "httpheaders"
  ]);
  var PREVIEW_KEY_RE = /preview$/i;
  var URL_KEY_RE = /(?:^|[_-])url$/i;
  var DATA_URI_BASE64_RE = /^(data:[a-z0-9.+-]+\/[a-z0-9.+-]+;base64,)([A-Za-z0-9+/=_-]{64,})$/i;
  var RAW_BASE64_RE = /^[A-Za-z0-9+/=_-]{180,}$/;
  var RECAPTCHA_TOKEN_RE = /^0[3c]A[A-Za-z0-9._~+/=-]{80,}$/;
  var JWT_RE = /^[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}$/;
  var BEARER_RE = /^Bearer\s+.+$/i;
  var MAX_DEPTH = 20;
  var MAX_ARRAY_ITEMS = 64;
  var MAX_OBJECT_KEYS = 100;
  var MAX_STRING_PREVIEW = 512;
  var MAX_JSON_PARSE_CHARS = 25 * 1024 * 1024;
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
  function isForbiddenErrorDetailKey(key) {
    const lower = key.toLowerCase();
    return PREVIEW_KEY_RE.test(key) || FORBIDDEN_ERROR_DETAIL_KEYS.has(lower);
  }
  function sanitizeErrorDetailsValue(value, depth, keyHint) {
    if (value === null || value === void 0)
      return value;
    if (typeof value === "boolean" || typeof value === "number")
      return value;
    if (typeof value === "string") {
      const trimmed = value.trim();
      if (REDACTED_MARKER_RE.test(trimmed) || REDACTED_BEARER_RE.test(trimmed))
        return trimmed;
      if (keyHint && (isExactSensitiveKey(keyHint) || STRICT_SENSITIVE_KEY_PATTERN.test(keyHint) || SENSITIVE_HEADER_PATTERN.test(keyHint))) {
        return `[REDACTED:${keyHint}:len=${value.length}]`;
      }
      if (keyHint && URL_KEY_RE.test(keyHint) || /^https?:\/\/\S+$/i.test(trimmed)) {
        return sanitizeUrl(trimmed).url;
      }
      return sanitizeString(redactEmbeddedSecrets(value), keyHint);
    }
    if (depth >= MAX_DEPTH) {
      return "[MAX_DEPTH]";
    }
    if (Array.isArray(value)) {
      const sliced = value.slice(0, MAX_ARRAY_ITEMS).map((item) => sanitizeErrorDetailsValue(item, depth + 1));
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
        if (isForbiddenErrorDetailKey(k))
          continue;
        result[k] = sanitizeErrorDetailsValue(v, depth + 1, k);
      }
      if (entries.length > MAX_OBJECT_KEYS) {
        result.__truncatedKeys = entries.length - MAX_OBJECT_KEYS;
      }
      return result;
    }
    return redactEmbeddedSecrets(String(value));
  }
  function sanitizeErrorDetails(details) {
    if (details === void 0 || details === null)
      return details;
    return sanitizeErrorDetailsValue(details, 0);
  }

  // ../protocol/dist/flowmusic.js
  var FLOWMUSIC_ORIGIN = "https://www.flowmusic.app";
  var FLOWMUSIC_API_PREFIX = "/__api/";
  var FLOWMUSIC_MEDIA_ORIGIN = "https://media.flowmusic.app";
  var FLOWMUSIC_AUDIO_FORMATS = ["wav", "m4a"];
  var FLOWMUSIC_DEFAULT_FORMAT = "wav";
  var FLOWMUSIC_MAX_COUNT = 4;
  var UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  var OPTIONS_TAG_RE = /<options[\s>]/i;
  function isValidUuid(value) {
    return typeof value === "string" && UUID_RE.test(value.trim());
  }
  function asRecord(value) {
    return typeof value === "object" && value !== null && !Array.isArray(value) ? value : null;
  }
  function parseMaybeJsonRecord(value) {
    const rec = asRecord(value);
    if (rec)
      return rec;
    if (typeof value === "string") {
      const trimmed = value.trim();
      if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
        try {
          return asRecord(JSON.parse(trimmed));
        } catch {
          return null;
        }
      }
    }
    return null;
  }
  function pushUniqueUuid(target, candidate) {
    if (!isValidUuid(candidate))
      return;
    const normalized = candidate.trim().toLowerCase();
    if (!target.includes(normalized)) {
      target.push(normalized);
    }
  }
  function sanitizeFlowMusicMediaUrl(raw) {
    if (typeof raw !== "string" || raw.trim().length === 0)
      return void 0;
    try {
      const parsed = new URL(raw.trim());
      if (parsed.username || parsed.password)
        return void 0;
      if (parsed.origin === FLOWMUSIC_MEDIA_ORIGIN || parsed.origin === FLOWMUSIC_ORIGIN) {
        return parsed.href;
      }
      return void 0;
    } catch {
      return void 0;
    }
  }
  function normalizeFlowMusicAudioFormat(raw) {
    if (typeof raw !== "string") {
      throw new Error(`Unsupported Flow Music audio format "${String(raw)}". Supported values: ${FLOWMUSIC_AUDIO_FORMATS.join(", ")}.`);
    }
    const normalized = raw.trim().toLowerCase();
    if (normalized === "wav" || normalized === "m4a") {
      return normalized;
    }
    throw new Error(`Unsupported Flow Music audio format "${raw}". Supported values: ${FLOWMUSIC_AUDIO_FORMATS.join(", ")}.`);
  }
  function normalizeFlowMusicConversationId(raw) {
    if (typeof raw !== "string") {
      throw new Error("Invalid Flow Music conversationId: expected a UUID string (or conversations/<uuid>).");
    }
    const trimmed = raw.trim();
    const bare = trimmed.replace(/^conversations\//i, "");
    if (!UUID_RE.test(bare)) {
      throw new Error(`Invalid Flow Music conversationId "${raw}". Expected a standard UUID (e.g. 00000000-0000-0000-0000-000000000000) or conversations/<uuid>.`);
    }
    return bare.toLowerCase();
  }
  function composeFlowMusicPrompt(kind, input) {
    const basePrompt = input.prompt.trim();
    const lyrics = typeof input.lyrics === "string" ? input.lyrics.trim() : "";
    const lines = [];
    if (kind === "sfx") {
      lines.push(`Create an ambient sound effect / environmental soundscape (not a vocal song): ${basePrompt}`);
      if (input.instrumental !== false && lyrics.length === 0) {
        lines.push("[Instrumental] Pure non-vocal audio only. No vocals, no singing, no speech.");
      }
    } else {
      lines.push(`Create a music track: ${basePrompt}`);
      if (input.instrumental === true) {
        lines.push("[Instrumental] Pure instrumental track only. No vocals, no singing.");
      } else if (input.instrumental === false && lyrics.length === 0) {
        lines.push("[Vocals] Include expressive lead vocals and singing.");
      }
    }
    if (lyrics.length > 0) {
      lines.push("Sing the track using these exact lyrics:");
      lines.push(lyrics);
    }
    if (input.durationSec !== void 0 && Number.isFinite(input.durationSec)) {
      lines.push(`Target duration: approximately ${Math.round(input.durationSec)} seconds.`);
    }
    lines.push("Do not ask clarifying questions; generate the audio immediately.");
    return lines.join("\n\n");
  }
  function buildFlowMusicConversationPayload(promptText, options) {
    const payload = {
      parts: [{ content: promptText, part_kind: "user-prompt" }],
      reply_to: null,
      onboarding_pick_version: null,
      client_context: {
        selected_model: "Lyria 4",
        lyrics_id_map: {},
        ghostwriter_version: "standard",
        onboarding_variant: null,
        client_platform: "web",
        supports_ab_comparison: Boolean(options.supportsAbComparison),
        clarifying_questions: {
          supports_question_options: false,
          supports_multi_question_options: false
        },
        is_mono_app: true
      },
      model_name: "producer:standard",
      mode: "standard",
      client_send_id: options.clientSendId
    };
    if (options.conversationId !== void 0) {
      payload.conversation_id = normalizeFlowMusicConversationId(options.conversationId);
    }
    return payload;
  }
  var FLOWMUSIC_CONVERSATION_PAGE_LIMIT = 80;
  function normalizeTaskOutcome(raw) {
    if (typeof raw !== "string")
      return void 0;
    const lower = raw.trim().toLowerCase();
    if (!lower)
      return void 0;
    if (lower === "success")
      return "succeeded";
    if (lower === "canceled")
      return "cancelled";
    return lower;
  }
  function isFailedStatusWord(value) {
    if (!value)
      return false;
    const lower = value.trim().toLowerCase();
    return lower === "failed" || lower === "error" || lower === "cancelled" || lower === "canceled";
  }
  function getMessageId(msg) {
    if (typeof msg.id === "string" && msg.id.trim().length > 0)
      return msg.id.trim();
    if (typeof msg.message_id === "string" && msg.message_id.trim().length > 0) {
      return msg.message_id.trim();
    }
    return null;
  }
  function messageHasUserPrompt(msg, targetPrompt) {
    const parts = Array.isArray(msg.parts) ? msg.parts : [];
    for (const rawPart of parts) {
      const part = asRecord(rawPart);
      if (!part)
        continue;
      if (part.part_kind === "user-prompt" && typeof part.content === "string") {
        if (part.content.trim() === targetPrompt)
          return true;
      }
    }
    return false;
  }
  function parseFlowMusicConversationState(conversationPayload, options) {
    const root = asRecord(conversationPayload);
    const messages = Array.isArray(root?.messages) ? root.messages : [];
    const rawStart = options?.startMessageIndex;
    const safeStartIndex = typeof rawStart === "number" && Number.isFinite(rawStart) && rawStart >= 0 ? Math.floor(rawStart) : 0;
    let sliceStart = safeStartIndex;
    let anchorLocated = false;
    const afterMessageId = typeof options?.afterMessageId === "string" && options.afterMessageId.trim().length > 0 ? options.afterMessageId.trim() : void 0;
    const anchorPrompt = typeof options?.anchorPrompt === "string" && options.anchorPrompt.trim().length > 0 ? options.anchorPrompt.trim() : void 0;
    if (afterMessageId) {
      for (let i = messages.length - 1; i >= 0; i--) {
        const msg = asRecord(messages[i]);
        if (msg && getMessageId(msg) === afterMessageId) {
          sliceStart = i + 1;
          anchorLocated = true;
          break;
        }
      }
    }
    if (!anchorLocated && anchorPrompt) {
      for (let i = messages.length - 1; i >= 0; i--) {
        const msg = asRecord(messages[i]);
        if (msg && messageHasUserPrompt(msg, anchorPrompt)) {
          sliceStart = i;
          anchorLocated = true;
          break;
        }
      }
    }
    const anchorNotFound = !anchorLocated && messages.length >= FLOWMUSIC_CONVERSATION_PAGE_LIMIT && safeStartIndex >= messages.length;
    const slice = messages.slice(sliceStart);
    let songPlan;
    const generateCalls = [];
    let generateCall;
    const taskResults = [];
    let assistantText;
    let hasOptionsPrompt = false;
    for (const rawMsg of slice) {
      const msg = asRecord(rawMsg);
      if (!msg)
        continue;
      const parts = Array.isArray(msg.parts) ? msg.parts : [];
      const msgKind = typeof msg.kind === "string" ? msg.kind : "";
      const msgTextParts = [];
      for (const rawPart of parts) {
        const part = asRecord(rawPart);
        if (!part)
          continue;
        const partKind = typeof part.part_kind === "string" ? part.part_kind : "";
        if (msgKind === "response" && partKind === "text" && typeof part.content === "string") {
          msgTextParts.push(part.content);
          continue;
        }
        if (partKind !== "tool-return")
          continue;
        const toolName = typeof part.tool_name === "string" ? part.tool_name : "";
        const content = parseMaybeJsonRecord(part.content);
        if (!content) {
          if (typeof part.content === "string" && part.content.trim().length > 0) {
            if (toolName === "lyria__generate_song_async") {
              const failedCall = {
                state: "failed",
                status: "failed",
                clipIds: [],
                errorMessage: part.content.trim()
              };
              generateCalls.push(failedCall);
              generateCall = failedCall;
            } else if (toolName === "synthetic__task_result") {
              taskResults.push({
                outcome: "failed",
                clipIds: [],
                message: part.content.trim()
              });
            }
          }
          continue;
        }
        if (toolName === "lyria__write_song_plan") {
          songPlan = {
            ...typeof content.title === "string" ? { title: content.title } : {},
            ...typeof content.song_plan_id === "string" ? { songPlanId: content.song_plan_id } : {},
            ...typeof content.sound_prompt === "string" ? { soundPrompt: content.sound_prompt } : {},
            ...typeof content.lyrics === "string" ? { lyrics: content.lyrics } : {}
          };
          continue;
        }
        if (toolName === "lyria__generate_song_async") {
          const callClipIds = [];
          pushUniqueUuid(callClipIds, content.clip_id);
          pushUniqueUuid(callClipIds, content.clip_id_b);
          const callError = typeof content.message === "string" && content.message.trim().length > 0 ? content.message.trim() : typeof content.error === "string" && content.error.trim().length > 0 ? content.error.trim() : void 0;
          const parsedCall = {
            ...typeof content.state === "string" ? { state: content.state } : {},
            ...typeof content.status === "string" ? { status: content.status } : {},
            ...typeof content.task_id === "string" ? { taskId: content.task_id } : {},
            clipIds: callClipIds,
            ...typeof content.title === "string" ? { title: content.title } : {},
            ...typeof content.estimated_time === "number" && Number.isFinite(content.estimated_time) ? { estimatedTime: content.estimated_time } : {},
            ...typeof content.operation_id === "string" ? { operationId: content.operation_id } : {},
            ...callError ? { errorMessage: callError } : {}
          };
          generateCalls.push(parsedCall);
          generateCall = parsedCall;
          continue;
        }
        if (toolName === "synthetic__task_result") {
          const resultObj = asRecord(content.result);
          const outputObj = asRecord(resultObj?.output) ?? resultObj;
          const resultClipIds = [];
          pushUniqueUuid(resultClipIds, outputObj?.clip_id);
          pushUniqueUuid(resultClipIds, outputObj?.clip_id_b);
          const normalizedOutcome = normalizeTaskOutcome(content.outcome);
          taskResults.push({
            ...typeof content.task_id === "string" ? { taskId: content.task_id } : {},
            ...normalizedOutcome !== void 0 ? { outcome: normalizedOutcome } : {},
            ...typeof outputObj?.status === "string" ? { status: outputObj.status } : {},
            clipIds: resultClipIds,
            ...typeof content.message === "string" ? { message: content.message } : {}
          });
        }
      }
      if (msgTextParts.length > 0) {
        const combined = msgTextParts.join("\n");
        assistantText = combined;
        hasOptionsPrompt = OPTIONS_TAG_RE.test(combined);
      }
    }
    let matchedTaskResult;
    if (generateCall?.taskId) {
      for (let i = taskResults.length - 1; i >= 0; i--) {
        if (taskResults[i].taskId === generateCall.taskId) {
          matchedTaskResult = taskResults[i];
          break;
        }
      }
    } else if (taskResults.length > 0) {
      for (let i = taskResults.length - 1; i >= 0; i--) {
        if (taskResults[i].clipIds.length > 0) {
          matchedTaskResult = taskResults[i];
          break;
        }
      }
      if (!matchedTaskResult) {
        for (let i = taskResults.length - 1; i >= 0; i--) {
          const outcome = taskResults[i].outcome;
          if (outcome && outcome !== "succeeded") {
            matchedTaskResult = taskResults[i];
            break;
          }
        }
      }
    }
    const baseFields = {
      ...songPlan ? { songPlan } : {},
      ...generateCall?.taskId ?? matchedTaskResult?.taskId ? { taskId: generateCall?.taskId ?? matchedTaskResult?.taskId } : {},
      ...generateCall?.operationId ? { operationId: generateCall.operationId } : {},
      ...generateCall?.estimatedTime !== void 0 ? { estimatedTime: generateCall.estimatedTime } : {},
      ...generateCall?.title ?? songPlan?.title ? { title: generateCall?.title ?? songPlan?.title } : {},
      ...assistantText !== void 0 ? { assistantText } : {},
      ...assistantText !== void 0 ? { hasOptionsPrompt } : {},
      ...anchorNotFound ? { anchorNotFound: true } : {},
      messageCount: messages.length
    };
    if (matchedTaskResult) {
      const outcome = matchedTaskResult.outcome;
      if (outcome === "succeeded") {
        const clipIds = [];
        for (const id of matchedTaskResult.clipIds) {
          pushUniqueUuid(clipIds, id);
        }
        if (clipIds.length === 0) {
          const matchingCall = matchedTaskResult.taskId ? [...generateCalls].reverse().find((c) => c.taskId === matchedTaskResult.taskId) : generateCall;
          if (matchingCall) {
            for (const id of matchingCall.clipIds) {
              pushUniqueUuid(clipIds, id);
            }
          }
        }
        if (clipIds.length > 0) {
          return {
            status: "completed",
            clipIds,
            ...baseFields
          };
        }
        return {
          status: "failed",
          clipIds: [],
          errorMessage: matchedTaskResult.message ?? "Flow Music generation task succeeded without returning any valid clip ID.",
          ...baseFields
        };
      }
      if (outcome === "failed" || outcome === "error" || outcome === "cancelled") {
        return {
          status: "failed",
          clipIds: [],
          errorMessage: matchedTaskResult.message ?? matchedTaskResult.status ?? `Flow Music generation task ${outcome}.`,
          ...baseFields
        };
      }
      if (outcome) {
        return {
          status: "failed",
          clipIds: [],
          protocolMismatch: true,
          errorMessage: matchedTaskResult.message ?? `Flow Music generation task returned unexpected outcome "${outcome}".`,
          ...baseFields
        };
      }
    }
    if (generateCall) {
      if (isFailedStatusWord(generateCall.state) || isFailedStatusWord(generateCall.status)) {
        return {
          status: "failed",
          clipIds: [],
          errorMessage: generateCall.errorMessage ?? `Flow Music generation call failed (${generateCall.state ?? generateCall.status}).`,
          ...baseFields
        };
      }
      if (generateCall.state === "running" || Boolean(generateCall.taskId) || generateCall.clipIds.length > 0) {
        return {
          status: "generating",
          clipIds: [...generateCall.clipIds],
          ...baseFields
        };
      }
    }
    if (Array.isArray(options?.inboxItems) && options.inboxItems.length === 0 && assistantText !== void 0 && !generateCall) {
      return {
        status: hasOptionsPrompt ? "needs_nudge" : "no_generation",
        clipIds: [],
        ...baseFields
      };
    }
    return {
      status: "pending",
      clipIds: generateCall ? [...generateCall.clipIds] : [],
      ...baseFields
    };
  }
  function parseFlowMusicClipsResponse(clipsPayload, expectedClipIds) {
    const root = asRecord(clipsPayload);
    const clipsMap = asRecord(root?.clips);
    if (!clipsMap)
      return [];
    const entriesByLowerId = /* @__PURE__ */ new Map();
    for (const [key, rawClip] of Object.entries(clipsMap)) {
      const rec = asRecord(rawClip);
      if (!rec)
        continue;
      const explicitId = typeof rec.id === "string" && rec.id.trim().length > 0 ? rec.id.trim() : null;
      if (explicitId) {
        entriesByLowerId.set(explicitId.toLowerCase(), rec);
      } else {
        entriesByLowerId.set(key.toLowerCase(), rec);
      }
    }
    const orderedClips = [];
    if (expectedClipIds !== void 0) {
      const seen = /* @__PURE__ */ new Set();
      for (const rawId of expectedClipIds) {
        if (!isValidUuid(rawId))
          continue;
        const lower = rawId.trim().toLowerCase();
        if (seen.has(lower))
          continue;
        seen.add(lower);
        const rec = entriesByLowerId.get(lower);
        if (rec) {
          const explicitId = typeof rec.id === "string" && rec.id.trim().length > 0 ? rec.id.trim().toLowerCase() : null;
          if (explicitId === null || explicitId === lower) {
            orderedClips.push({ id: lower, rec });
          }
        }
      }
    } else {
      for (const [key, rawClip] of Object.entries(clipsMap)) {
        const rec = asRecord(rawClip);
        if (!rec)
          continue;
        const clipId = typeof rec.id === "string" && rec.id.trim().length > 0 ? rec.id.trim() : key;
        orderedClips.push({ id: clipId, rec });
      }
    }
    const results = [];
    for (const { id, rec } of orderedClips) {
      const durationObj = asRecord(rec.duration);
      const lyricsObj = asRecord(rec.lyrics);
      const lyricsVal = asRecord(lyricsObj?.value);
      const opObj = asRecord(rec.operation);
      const audioUrl = sanitizeFlowMusicMediaUrl(rec.audio_url);
      const wavUrl = sanitizeFlowMusicMediaUrl(rec.wav_url);
      const lyricsText = typeof lyricsVal?.text === "string" ? lyricsVal.text : typeof opObj?.lyrics === "string" ? opObj.lyrics : void 0;
      results.push({
        id: typeof rec.id === "string" && rec.id.trim().length > 0 ? rec.id.trim() : id,
        ...typeof rec.title === "string" ? { title: rec.title } : {},
        ...typeof rec.op_type === "string" ? { opType: rec.op_type } : {},
        ...typeof durationObj?.status === "string" ? { durationStatus: durationObj.status } : {},
        ...typeof durationObj?.value === "number" && Number.isFinite(durationObj.value) ? { durationSec: durationObj.value } : {},
        ...typeof lyricsObj?.status === "string" ? { lyricsStatus: lyricsObj.status } : {},
        ...lyricsText !== void 0 ? { lyrics: lyricsText } : {},
        ...typeof opObj?.sound_prompt === "string" ? { soundPrompt: opObj.sound_prompt } : {},
        ...typeof opObj?.seed === "number" && Number.isFinite(opObj.seed) ? { seed: opObj.seed } : {},
        ...typeof rec.short_description === "string" ? { shortDescription: rec.short_description } : {},
        ...typeof rec.medium_description === "string" ? { mediumDescription: rec.medium_description } : {},
        ...audioUrl ? { audioUrl } : {},
        ...wavUrl ? { wavUrl } : {}
      });
    }
    return results;
  }

  // src/flowmusic-driver.ts
  var BRIDGE_CHANNEL = "__wab_bridge__";
  var DEFAULT_POLL_INTERVAL_MS = 2e3;
  var DEFAULT_CLIP_POLL_INTERVAL_MS = 1500;
  var MAX_CLIP_WAIT_MS = 3e4;
  var DEFAULT_GENERATE_TIMEOUT_MS = 24e4;
  var MAX_SUMMARY_CHARS = 240;
  var RECENT_CANCEL_TTL_MS = 3e4;
  var MAX_RECENT_CANCEL_IDS = 200;
  var NUDGE_PROMPT = "Please proceed immediately with your best musical judgment and generate the audio track now without asking further questions.";
  var USER_ACTION_AUTH = "Sign in to your account at https://www.flowmusic.app/ and click '\u6838\u5BF9\u8EAB\u4EFD'.";
  var USER_ACTION_NOT_READY = "Wait for https://www.flowmusic.app/ to finish loading (or refresh the tab) and click '\u6838\u5BF9\u8EAB\u4EFD'.";
  var USER_ACTION_QUOTA = "Check your Flow Music credits/quota in the browser tab before retrying.";
  var USER_ACTION_RATE_LIMIT = "Wait briefly before retrying the Flow Music request.";
  var QUOTA_ERROR_RE = /insufficient[_\s-]*credits?|out[_\s-]*of[_\s-]*credits?|quota[_\s-]*(?:exceeded|limit|exhausted)|credit[_\s-]*(?:limit|exhausted)|billing[_\s-]*required/i;
  var MODERATION_ERROR_RE = /(?:content|safety|usage)[_\s-]*(?:policy|filter|moderation|violation|guideline)|safety[_\s-]*check[_\s-]*(?:failed|blocked)|content[_\s-]*moderation|inappropriate[_\s-]*content|disallowed[_\s-]*content|policy[_\s-]*violation|blocked[_\s-]*by[_\s-]*(?:content|safety|policy|moderation)/i;
  var FlowMusicDriverError = class extends Error {
    code;
    userAction;
    retryable;
    retryAfterMs;
    details;
    constructor(code, message, options) {
      super(message);
      this.name = "FlowMusicDriverError";
      this.code = code;
      if (options?.userAction !== void 0) this.userAction = options.userAction;
      if (options?.retryable !== void 0) this.retryable = options.retryable;
      if (options?.retryAfterMs !== void 0) this.retryAfterMs = options.retryAfterMs;
      if (options?.details !== void 0) this.details = options.details;
    }
  };
  var cachedAuthHeader = null;
  var observedApiRequests = 0;
  var lastApiStatus = null;
  var activeRpcControllers = /* @__PURE__ */ new Map();
  var recentlyCancelledRpcIds = /* @__PURE__ */ new Map();
  var xhrUrls = /* @__PURE__ */ new WeakMap();
  var nativeFetch = typeof window.fetch === "function" ? window.fetch.bind(window) : void 0;
  function isFlowMusicPage() {
    return window.location.origin === FLOWMUSIC_ORIGIN;
  }
  function isSameOriginApiUrl(rawUrl) {
    if (!rawUrl) return false;
    try {
      const parsed = new URL(rawUrl, window.location.href);
      return parsed.origin === FLOWMUSIC_ORIGIN && parsed.pathname.startsWith(FLOWMUSIC_API_PREFIX);
    } catch {
      return false;
    }
  }
  function sanitizeText(raw, maxChars = MAX_SUMMARY_CHARS) {
    const cleaned = sanitizeString(raw).replace(/\s+/g, " ").trim();
    if (cleaned.length <= maxChars) return cleaned;
    return `${cleaned.slice(0, maxChars)}\u2026`;
  }
  function errorMessage(err) {
    return sanitizeText(err instanceof Error ? err.message : String(err), 400);
  }
  function postToContentScript(payload) {
    try {
      window.postMessage(
        { channel: BRIDGE_CHANNEL, ...payload },
        window.location.origin
      );
    } catch {
    }
  }
  function recordCapturedAuthHeader(rawValue) {
    if (typeof rawValue !== "string") return;
    const trimmed = rawValue.trim();
    if (trimmed.length === 0) return;
    if (trimmed === cachedAuthHeader) return;
    cachedAuthHeader = trimmed;
    postToContentScript({
      type: "flowmusic_auth_seed",
      seed: {
        origin: FLOWMUSIC_ORIGIN,
        authorization: trimmed
      }
    });
  }
  function invalidateAuthCache(usedToken) {
    if (usedToken && cachedAuthHeader !== usedToken) {
      return;
    }
    cachedAuthHeader = null;
    postToContentScript({ type: "flowmusic_auth_invalidated" });
  }
  function extractAuthFromHeadersInit(headers) {
    if (!headers) return null;
    try {
      if (typeof Headers !== "undefined" && headers instanceof Headers) {
        return headers.get("authorization");
      }
      if (Array.isArray(headers)) {
        for (const entry of headers) {
          if (!Array.isArray(entry) || entry.length < 2) continue;
          if (String(entry[0]).toLowerCase() === "authorization") {
            return typeof entry[1] === "string" ? entry[1] : String(entry[1]);
          }
        }
        return null;
      }
      if (typeof headers === "object") {
        for (const [k, v] of Object.entries(headers)) {
          if (k.toLowerCase() === "authorization" && typeof v === "string") {
            return v;
          }
        }
      }
    } catch {
    }
    return null;
  }
  function installHarvestHooks() {
    try {
      const origXhrOpen = XMLHttpRequest.prototype.open;
      XMLHttpRequest.prototype.open = function wabFlowMusicXhrOpen(...args) {
        try {
          const rawUrl = typeof args[1] === "string" ? args[1] : args[1] instanceof URL ? args[1].href : String(args[1] ?? "");
          if (rawUrl) {
            xhrUrls.set(this, rawUrl);
          }
        } catch {
        }
        return origXhrOpen.apply(this, args);
      };
    } catch {
    }
    try {
      const origXhrSetHeader = XMLHttpRequest.prototype.setRequestHeader;
      XMLHttpRequest.prototype.setRequestHeader = function wabFlowMusicXhrSetRequestHeader(name, value) {
        try {
          if (typeof name === "string" && name.toLowerCase() === "authorization" && isSameOriginApiUrl(xhrUrls.get(this))) {
            observedApiRequests++;
            recordCapturedAuthHeader(value);
          }
        } catch {
        }
        return origXhrSetHeader.call(this, name, value);
      };
    } catch {
    }
    if (nativeFetch) {
      try {
        const wrappedFetch = function wabFlowMusicFetch(input, init) {
          let isApiTarget = false;
          let usedAuth = null;
          try {
            const url = typeof input === "string" ? input : input instanceof URL ? input.href : input?.url;
            if (isSameOriginApiUrl(url)) {
              isApiTarget = true;
              observedApiRequests++;
              const fromInit = extractAuthFromHeadersInit(init?.headers);
              const fromRequest = !fromInit && typeof Request !== "undefined" && input instanceof Request ? input.headers.get("authorization") : null;
              const authValue = fromInit ?? fromRequest;
              if (authValue && authValue.trim().length > 0) {
                usedAuth = authValue.trim();
                recordCapturedAuthHeader(usedAuth);
              }
            }
          } catch {
          }
          const promise = nativeFetch(input, init);
          if (isApiTarget) {
            promise.then(
              (res) => {
                if (typeof res?.status === "number") {
                  lastApiStatus = res.status;
                  if ((res.status === 401 || res.status === 403) && usedAuth) {
                    invalidateAuthCache(usedAuth);
                  }
                }
              },
              () => {
              }
            );
          }
          return promise;
        };
        window.fetch = wrappedFetch;
      } catch {
      }
    }
  }
  function abortReasonText(signal) {
    if (!signal) return void 0;
    if (typeof signal.reason === "string" && signal.reason.trim().length > 0) {
      return sanitizeText(signal.reason, 160);
    }
    if (signal.reason instanceof Error && signal.reason.message) {
      return sanitizeText(signal.reason.message, 160);
    }
    return void 0;
  }
  function throwIfAborted(signal, context) {
    if (!signal?.aborted) return;
    const reason = abortReasonText(signal);
    throw new FlowMusicDriverError(
      "TIMEOUT",
      context ? `${context} was cancelled or timed out${reason ? ` (${reason})` : ""}.` : `Flow Music operation was cancelled or timed out${reason ? ` (${reason})` : ""}.`,
      { retryable: false }
    );
  }
  function isAbortOrTimeoutError(err, signal) {
    if (signal?.aborted) return true;
    if (err instanceof FlowMusicDriverError && err.code === "TIMEOUT") return true;
    if (err && typeof err === "object") {
      const name = err.name;
      if (name === "AbortError" || name === "TimeoutError") return true;
    }
    return false;
  }
  function combineSignals(signal, timeoutMs) {
    const safeTimeoutMs = Math.max(1, Math.floor(timeoutMs));
    const anyFn = AbortSignal.any;
    const timeoutFn = AbortSignal.timeout;
    if (typeof anyFn === "function" && typeof timeoutFn === "function") {
      const timeoutSignal = timeoutFn(safeTimeoutMs);
      const combined = signal ? anyFn([signal, timeoutSignal]) : timeoutSignal;
      return { signal: combined, cleanup: () => {
      } };
    }
    const controller = new AbortController();
    const onParentAbort = () => {
      controller.abort(signal?.reason ?? "Cancelled");
    };
    if (signal) {
      if (signal.aborted) {
        controller.abort(signal.reason ?? "Cancelled");
        return { signal: controller.signal, cleanup: () => {
        } };
      }
      signal.addEventListener("abort", onParentAbort, { once: true });
    }
    const timer = window.setTimeout(() => {
      controller.abort("Timed out");
    }, safeTimeoutMs);
    return {
      signal: controller.signal,
      cleanup: () => {
        window.clearTimeout(timer);
        signal?.removeEventListener("abort", onParentAbort);
      }
    };
  }
  function sleep(ms, signal) {
    if (signal?.aborted) {
      return Promise.reject(
        new FlowMusicDriverError(
          "TIMEOUT",
          "Flow Music operation was cancelled or timed out.",
          { retryable: false }
        )
      );
    }
    return new Promise((resolve, reject) => {
      const onAbort = () => {
        window.clearTimeout(timer);
        reject(
          new FlowMusicDriverError(
            "TIMEOUT",
            "Flow Music operation was cancelled or timed out.",
            { retryable: false }
          )
        );
      };
      const timer = window.setTimeout(() => {
        signal?.removeEventListener("abort", onAbort);
        resolve();
      }, ms);
      signal?.addEventListener("abort", onAbort, { once: true });
    });
  }
  function newUuid() {
    if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    bytes[6] = bytes[6] & 15 | 64;
    bytes[8] = bytes[8] & 63 | 128;
    const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  }
  function parseRetryAfterMs(headerValue) {
    if (!headerValue) return void 0;
    const trimmed = headerValue.trim();
    if (!trimmed) return void 0;
    if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
      const sec = Number(trimmed);
      if (Number.isFinite(sec) && sec > 0) {
        return Math.ceil(sec * 1e3);
      }
      return void 0;
    }
    const parsedDate = Date.parse(trimmed);
    if (Number.isFinite(parsedDate)) {
      const delta = parsedDate - Date.now();
      if (delta > 0) return Math.ceil(delta);
    }
    return void 0;
  }
  function mapApiError(status, bodyText, retryAfterHeader, endpoint, options) {
    const safeEndpoint = sanitizeUrl(`${FLOWMUSIC_ORIGIN}${endpoint}`).path;
    const postSubmit = Boolean(options?.postSubmitConversationId);
    const convDetail = options?.postSubmitConversationId ? { conversationId: options.postSubmitConversationId } : {};
    if (status === 401 || status === 403) {
      invalidateAuthCache(options?.usedToken ?? void 0);
      return new FlowMusicDriverError(
        "AUTH_REQUIRED",
        `Flow Music API (${safeEndpoint}) rejected authentication (HTTP ${status}).`,
        {
          userAction: USER_ACTION_AUTH,
          retryable: false,
          details: { status, endpoint: safeEndpoint, ...convDetail }
        }
      );
    }
    if (status === 402) {
      return new FlowMusicDriverError(
        "QUOTA_EXCEEDED",
        `Flow Music API (${safeEndpoint}) reported insufficient credits or quota (HTTP 402).`,
        {
          userAction: USER_ACTION_QUOTA,
          retryable: false,
          details: { status, endpoint: safeEndpoint, ...convDetail }
        }
      );
    }
    if (status === 429) {
      const retryAfterMs = parseRetryAfterMs(retryAfterHeader);
      return new FlowMusicDriverError(
        "RATE_LIMITED",
        `Flow Music API (${safeEndpoint}) rate limited the request (HTTP 429).`,
        {
          userAction: USER_ACTION_RATE_LIMIT,
          retryable: !postSubmit,
          ...retryAfterMs !== void 0 ? { retryAfterMs } : {},
          details: {
            status,
            endpoint: safeEndpoint,
            ...retryAfterMs !== void 0 ? { retryAfterMs } : {},
            ...convDetail
          }
        }
      );
    }
    const normalizedBody = bodyText.toLowerCase();
    if (QUOTA_ERROR_RE.test(normalizedBody)) {
      return new FlowMusicDriverError(
        "QUOTA_EXCEEDED",
        `Flow Music API (${safeEndpoint}) reported quota/credit exhaustion (HTTP ${status}).`,
        {
          userAction: USER_ACTION_QUOTA,
          retryable: false,
          details: { status, endpoint: safeEndpoint, ...convDetail }
        }
      );
    }
    if (MODERATION_ERROR_RE.test(normalizedBody)) {
      return new FlowMusicDriverError(
        "INTERNAL_ERROR",
        `Flow Music request was rejected by content moderation/policy (HTTP ${status}).`,
        {
          retryable: false,
          details: {
            status,
            endpoint: safeEndpoint,
            reason: "content_policy",
            ...convDetail
          }
        }
      );
    }
    return new FlowMusicDriverError(
      "INTERNAL_ERROR",
      `Flow Music API (${safeEndpoint}) failed with HTTP ${status}.`,
      {
        retryable: !postSubmit && status >= 500,
        details: { status, endpoint: safeEndpoint, ...convDetail }
      }
    );
  }
  async function apiFetch(pathname, options) {
    const fetcher = nativeFetch ?? window.fetch.bind(window);
    const url = `${FLOWMUSIC_ORIGIN}${pathname}`;
    const { signal, cleanup } = combineSignals(options.signal, options.timeoutMs ?? 2e4);
    const headers = {
      Accept: "application/json"
    };
    const usedToken = options.includeAuth !== false && cachedAuthHeader ? cachedAuthHeader : null;
    if (usedToken) {
      headers.Authorization = usedToken;
    }
    let body;
    if (options.body !== void 0) {
      headers["Content-Type"] = "application/json";
      body = JSON.stringify(options.body);
    }
    try {
      const response = await fetcher(url, {
        method: options.method ?? "GET",
        credentials: "include",
        cache: "no-store",
        headers,
        ...body !== void 0 ? { body } : {},
        signal
      });
      lastApiStatus = response.status;
      const text = await response.text();
      let json = null;
      if (text.trim().length > 0) {
        try {
          json = JSON.parse(text);
        } catch {
          json = null;
        }
      }
      return { status: response.status, json, text, headers: response.headers, usedToken };
    } catch (err) {
      if (isAbortOrTimeoutError(err, options.signal) || signal.aborted) {
        throw new FlowMusicDriverError(
          "TIMEOUT",
          `Flow Music API request (${sanitizeUrl(url).path}) was cancelled or timed out.`,
          { retryable: false }
        );
      }
      throw err;
    } finally {
      cleanup();
    }
  }
  async function waitForAuthHeader(maxWaitMs, signal) {
    if (cachedAuthHeader) return cachedAuthHeader;
    const deadline = Date.now() + Math.max(0, maxWaitMs);
    while (!cachedAuthHeader && Date.now() < deadline) {
      throwIfAborted(signal, "Waiting for Flow Music auth header");
      const step = Math.min(100, Math.max(10, deadline - Date.now()));
      await sleep(step, signal);
    }
    return cachedAuthHeader;
  }
  function isLoginPage() {
    try {
      const host = window.location.hostname.toLowerCase();
      const path = window.location.pathname.toLowerCase();
      if (host === "accounts.google.com") return true;
      if (path === "/login" || path.startsWith("/login/") || path === "/signin" || path.startsWith("/signin/")) {
        return true;
      }
      const buttons = Array.from(document.querySelectorAll("button, a"));
      return buttons.some((el) => {
        const text = (el.textContent ?? "").trim().toLowerCase();
        return text === "sign in" || text === "sign in with google" || text === "log in" || text === "\u767B\u5F55";
      });
    } catch {
      return false;
    }
  }
  function maskEmail(email) {
    const atIdx = email.indexOf("@");
    if (atIdx <= 2) return "***";
    return `${email.slice(0, 2)}***${email.slice(atIdx)}`;
  }
  function extractAccountHint(persona) {
    if (!persona || typeof persona !== "object") return void 0;
    const rec = persona;
    const email = typeof rec.email === "string" ? rec.email.trim() : "";
    if (email.includes("@")) return maskEmail(email);
    const name = typeof rec.name === "string" ? rec.name.trim() : typeof rec.display_name === "string" ? rec.display_name.trim() : typeof rec.handle === "string" ? rec.handle.trim() : "";
    if (name) {
      return name.includes("@") ? maskEmail(name) : sanitizeText(name, 24);
    }
    const userId = typeof rec.user_id === "string" ? rec.user_id.trim() : "";
    if (userId.length >= 4) {
      return `user_\u2026${userId.slice(-4)}`;
    }
    return void 0;
  }
  function probe() {
    return {
      url: sanitizeUrl(window.location.href).url,
      isFlowMusicPage: isFlowMusicPage(),
      hasAuthHeader: Boolean(cachedAuthHeader),
      authHeaderLength: cachedAuthHeader ? cachedAuthHeader.length : 0,
      observedApiRequests,
      lastApiStatus
    };
  }
  async function checkAuth(params, signal) {
    const url = sanitizeUrl(window.location.href).url;
    const verifyAuth = params.verifyAuth !== false;
    if (isLoginPage()) {
      return {
        ok: true,
        ready: false,
        status: "auth_required",
        url,
        reason: "Flow Music tab is on a sign-in page."
      };
    }
    if (!cachedAuthHeader) {
      postToContentScript({ type: "flowmusic_need_seed" });
      await waitForAuthHeader(verifyAuth ? 3200 : 1200, signal);
      if (!cachedAuthHeader) {
        return {
          ok: true,
          ready: false,
          status: "tab_not_ready",
          url,
          reason: "Flow Music 标签页已打开，正在等待页面会话凭据（若刚刷新可稍等 1 秒或点击弹窗「一键修复与重连」）。"
        };
      }
    }
    try {
      const res = await apiFetch("/__api/mono/persona", {
        method: "GET",
        includeAuth: true,
        timeoutMs: 8e3,
        signal
      });
      if (res.status === 401 || res.status === 403) {
        invalidateAuthCache(res.usedToken);
        return {
          ok: true,
          ready: false,
          status: "auth_required",
          url,
          reason: `Flow Music session expired or unauthorized (HTTP ${res.status}).`
        };
      }
      if (res.status === 200 && res.json && typeof res.json === "object" && !Array.isArray(res.json)) {
        const accountHint = extractAccountHint(res.json);
        return {
          ok: true,
          ready: true,
          status: "ready",
          url,
          ...accountHint ? { accountHint } : {}
        };
      }
      return {
        ok: true,
        ready: false,
        status: "tab_not_ready",
        url,
        reason: `Flow Music persona endpoint returned HTTP ${res.status}.`
      };
    } catch (err) {
      if (signal?.aborted) throw err;
      return {
        ok: true,
        ready: false,
        status: "error",
        url,
        reason: `Failed to verify Flow Music session: ${errorMessage(err)}`
      };
    }
  }
  async function fetchConversation(conversationId, deadline, pollIntervalMs, signal, isPostSubmit = false) {
    while (true) {
      throwIfAborted(signal, "Polling Flow Music conversation");
      const remainingMs = deadline - Date.now();
      if (remainingMs <= 0) {
        throw new FlowMusicDriverError(
          "TIMEOUT",
          `Flow Music generation timed out while polling conversation ${conversationId}.`,
          {
            retryable: !isPostSubmit,
            details: { conversationId }
          }
        );
      }
      const res = await apiFetch(
        `/__api/mono/conversations/${conversationId}?limit=80`,
        {
          method: "GET",
          timeoutMs: Math.min(2e4, Math.max(5e3, remainingMs)),
          signal
        }
      );
      if (res.status >= 200 && res.status < 300) {
        if (!res.json || typeof res.json !== "object") {
          throw new FlowMusicDriverError(
            "PROTOCOL_CHANGED",
            "Flow Music conversation endpoint returned a non-JSON response.",
            { retryable: false, details: { conversationId } }
          );
        }
        return res.json;
      }
      if (isPostSubmit && (res.status === 429 || res.status >= 500)) {
        const retryAfter = res.status === 429 ? parseRetryAfterMs(res.headers.get("retry-after")) : void 0;
        const desiredDelay = retryAfter !== void 0 ? retryAfter : Math.min(5e3, Math.max(pollIntervalMs, 10));
        const delayMs = Math.min(desiredDelay, Math.max(10, deadline - Date.now()));
        if (Date.now() + delayMs < deadline) {
          await sleep(delayMs, signal);
          continue;
        }
      }
      throw mapApiError(
        res.status,
        res.text,
        res.headers.get("retry-after"),
        `/__api/mono/conversations/${conversationId}`,
        {
          usedToken: res.usedToken,
          ...isPostSubmit ? { postSubmitConversationId: conversationId } : {}
        }
      );
    }
  }
  async function fetchInboxItems(conversationId, remainingMs, signal) {
    let res;
    try {
      res = await apiFetch(
        `/__api/mono/conversations/${conversationId}/inbox`,
        {
          method: "GET",
          timeoutMs: Math.min(15e3, Math.max(4e3, remainingMs)),
          signal
        }
      );
    } catch (err) {
      if (signal?.aborted) throw err;
      return void 0;
    }
    if (res.status === 401 || res.status === 403) {
      throw mapApiError(
        res.status,
        res.text,
        res.headers.get("retry-after"),
        `/__api/mono/conversations/${conversationId}/inbox`,
        { usedToken: res.usedToken, postSubmitConversationId: conversationId }
      );
    }
    if (res.status < 200 || res.status >= 300) {
      return void 0;
    }
    if (Array.isArray(res.json)) return res.json;
    if (res.json && typeof res.json === "object") {
      const items = res.json.items;
      if (Array.isArray(items)) return items;
    }
    return void 0;
  }
  async function waitForCompletedClips(clipIds, deadline, clipPollIntervalMs, signal, conversationId) {
    if (clipIds.length === 0) {
      throw new FlowMusicDriverError(
        "PROTOCOL_CHANGED",
        "Flow Music generation completed without any clip IDs.",
        {
          retryable: false,
          details: conversationId ? { conversationId } : void 0
        }
      );
    }
    const clipDeadline = Math.min(deadline, Date.now() + MAX_CLIP_WAIT_MS);
    let lastParsed = [];
    let attempt = 0;
    while (true) {
      throwIfAborted(signal, "Fetching Flow Music clip metadata");
      const remainingMs = clipDeadline - Date.now();
      if (remainingMs <= 0 && attempt > 0) {
        throw new FlowMusicDriverError(
          "TIMEOUT",
          "Timed out waiting for Flow Music clips to finalize.",
          {
            retryable: false,
            details: {
              ...conversationId ? { conversationId } : {},
              expectedCount: clipIds.length,
              receivedCount: lastParsed.length,
              statuses: lastParsed.map((c) => ({
                id: c.id,
                durationStatus: c.durationStatus ?? "unknown"
              }))
            }
          }
        );
      }
      attempt++;
      const res = await apiFetch("/__api/clips", {
        method: "POST",
        body: { clip_ids: clipIds },
        timeoutMs: Math.min(2e4, Math.max(1e3, remainingMs)),
        signal
      });
      if (res.status === 429 || res.status >= 500) {
        const retryAfter = res.status === 429 ? parseRetryAfterMs(res.headers.get("retry-after")) : void 0;
        const waitMs = retryAfter !== void 0 ? Math.min(retryAfter, Math.max(10, clipDeadline - Date.now())) : Math.min(clipPollIntervalMs, Math.max(10, clipDeadline - Date.now()));
        if (Date.now() + waitMs < clipDeadline) {
          await sleep(waitMs, signal);
          continue;
        }
        throw new FlowMusicDriverError(
          "TIMEOUT",
          `Timed out waiting for Flow Music clips to finalize (last HTTP ${res.status}).`,
          {
            retryable: false,
            details: {
              ...conversationId ? { conversationId } : {},
              status: res.status,
              expectedCount: clipIds.length
            }
          }
        );
      }
      if (res.status < 200 || res.status >= 300) {
        throw mapApiError(res.status, res.text, res.headers.get("retry-after"), "/__api/clips", {
          usedToken: res.usedToken,
          ...conversationId ? { postSubmitConversationId: conversationId } : {}
        });
      }
      lastParsed = parseFlowMusicClipsResponse(res.json, clipIds);
      const byId = new Map(lastParsed.map((clip) => [clip.id.toLowerCase(), clip]));
      const allReady = clipIds.every((id) => {
        const clip = byId.get(id.toLowerCase());
        return Boolean(clip && clip.durationStatus === "completed");
      });
      if (allReady) {
        return lastParsed;
      }
      const leftMs = clipDeadline - Date.now();
      if (leftMs <= 0) {
        throw new FlowMusicDriverError(
          "TIMEOUT",
          "Timed out waiting for Flow Music clips to finalize.",
          {
            retryable: false,
            details: {
              ...conversationId ? { conversationId } : {},
              expectedCount: clipIds.length,
              receivedCount: lastParsed.length,
              statuses: lastParsed.map((c) => ({
                id: c.id,
                durationStatus: c.durationStatus ?? "unknown"
              }))
            }
          }
        );
      }
      await sleep(Math.min(clipPollIntervalMs, Math.max(10, leftMs)), signal);
    }
  }
  async function generateAudio(params, signal) {
    const startedAt = Date.now();
    throwIfAborted(signal, "Flow Music generation");
    const kind = params.kind === "sfx" ? "sfx" : params.kind === "music" ? "music" : null;
    if (!kind) {
      throw new FlowMusicDriverError(
        "INVALID_ARGS",
        `Unsupported Flow Music asset kind "${String(params.kind)}". Expected "music" or "sfx".`
      );
    }
    const prompt = typeof params.prompt === "string" ? params.prompt.trim() : "";
    if (!prompt) {
      throw new FlowMusicDriverError("INVALID_ARGS", "Flow Music generation requires a non-empty prompt.");
    }
    let format;
    try {
      format = normalizeFlowMusicAudioFormat(params.format ?? FLOWMUSIC_DEFAULT_FORMAT);
    } catch (err) {
      throw new FlowMusicDriverError("INVALID_ARGS", errorMessage(err));
    }
    const rawCount = params.count === void 0 ? 1 : Number(params.count);
    if (!Number.isInteger(rawCount) || rawCount < 1 || rawCount > FLOWMUSIC_MAX_COUNT) {
      throw new FlowMusicDriverError(
        "INVALID_ARGS",
        `Flow Music count must be an integer between 1 and ${FLOWMUSIC_MAX_COUNT}.`
      );
    }
    const targetCount = rawCount;
    let explicitConversationId;
    if (params.conversationId !== void 0 && params.conversationId !== null && String(params.conversationId).trim().length > 0) {
      try {
        explicitConversationId = normalizeFlowMusicConversationId(params.conversationId);
      } catch (err) {
        throw new FlowMusicDriverError("INVALID_ARGS", errorMessage(err));
      }
    }
    const timeoutMs = typeof params.timeoutMs === "number" && Number.isFinite(params.timeoutMs) && params.timeoutMs > 0 ? Math.floor(params.timeoutMs) : DEFAULT_GENERATE_TIMEOUT_MS;
    const pollIntervalMs = typeof params.pollIntervalMs === "number" && Number.isFinite(params.pollIntervalMs) && params.pollIntervalMs > 0 ? Math.min(1e4, Math.max(10, Math.floor(params.pollIntervalMs))) : DEFAULT_POLL_INTERVAL_MS;
    const clipPollIntervalMs = typeof params.clipPollIntervalMs === "number" && Number.isFinite(params.clipPollIntervalMs) && params.clipPollIntervalMs > 0 ? Math.min(5e3, Math.max(10, Math.floor(params.clipPollIntervalMs))) : DEFAULT_CLIP_POLL_INTERVAL_MS;
    const deadline = startedAt + timeoutMs;
    if (!cachedAuthHeader) {
      postToContentScript({ type: "flowmusic_need_seed" });
      await waitForAuthHeader(Math.min(2e3, Math.max(0, deadline - Date.now())), signal);
    }
    if (!cachedAuthHeader) {
      throw new FlowMusicDriverError(
        "TAB_NOT_READY",
        "Flow Music authorization header has not been captured on this tab yet.",
        { userAction: USER_ACTION_NOT_READY }
      );
    }
    const composedPrompt = composeFlowMusicPrompt(kind, {
      prompt,
      ...typeof params.instrumental === "boolean" ? { instrumental: params.instrumental } : {},
      ...typeof params.lyrics === "string" ? { lyrics: params.lyrics } : {},
      ...typeof params.durationSec === "number" && Number.isFinite(params.durationSec) ? { durationSec: params.durationSec } : {},
      format,
      count: targetCount
    });
    const conversationIds = [];
    const collectedClips = [];
    const seenClipIds = /* @__PURE__ */ new Set();
    const maxRounds = targetCount + 2;
    for (let round = 0; round < maxRounds && collectedClips.length < targetCount; round++) {
      throwIfAborted(signal, "Flow Music generation");
      if (Date.now() >= deadline) {
        throw new FlowMusicDriverError(
          "TIMEOUT",
          `Flow Music generation timed out after ${Math.round(timeoutMs / 1e3)}s.`,
          { retryable: true, details: { collected: collectedClips.length, requested: targetCount } }
        );
      }
      let startMessageIndex = 0;
      let afterMessageId;
      let anchorPrompt = composedPrompt;
      if (explicitConversationId) {
        const existing = await fetchConversation(
          explicitConversationId,
          deadline,
          pollIntervalMs,
          signal,
          false
        );
        startMessageIndex = Array.isArray(existing.messages) ? existing.messages.length : 0;
        afterMessageId = extractLastMessageId(existing);
      }
      const submitPayload = buildFlowMusicConversationPayload(composedPrompt, {
        clientSendId: newUuid(),
        ...explicitConversationId ? { conversationId: explicitConversationId } : {}
      });
      const submitRes = await apiFetch("/__api/mono/conversation", {
        method: "POST",
        body: submitPayload,
        timeoutMs: Math.min(3e4, Math.max(5e3, deadline - Date.now())),
        signal
      });
      if (submitRes.status < 200 || submitRes.status >= 300) {
        throw mapApiError(
          submitRes.status,
          submitRes.text,
          submitRes.headers.get("retry-after"),
          "/__api/mono/conversation",
          { usedToken: submitRes.usedToken }
        );
      }
      const submitJson = submitRes.json && typeof submitRes.json === "object" ? submitRes.json : null;
      if (!submitJson) {
        throw new FlowMusicDriverError(
          "PROTOCOL_CHANGED",
          "Flow Music conversation submit returned a non-JSON response.",
          { retryable: false }
        );
      }
      const rawConvId = submitJson.conversation_id ?? explicitConversationId;
      let activeConversationId;
      try {
        activeConversationId = normalizeFlowMusicConversationId(rawConvId);
      } catch {
        const bodyCheck = submitRes.text.toLowerCase();
        if (QUOTA_ERROR_RE.test(bodyCheck)) {
          throw new FlowMusicDriverError(
            "QUOTA_EXCEEDED",
            "Flow Music reported quota or credit exhaustion when submitting the prompt.",
            { userAction: USER_ACTION_QUOTA, retryable: false }
          );
        }
        if (MODERATION_ERROR_RE.test(bodyCheck)) {
          throw new FlowMusicDriverError(
            "INTERNAL_ERROR",
            "Flow Music rejected the prompt due to content moderation/policy.",
            { retryable: false, details: { reason: "content_policy" } }
          );
        }
        throw new FlowMusicDriverError(
          "PROTOCOL_CHANGED",
          "Flow Music conversation submit response did not include a valid conversation_id.",
          { retryable: false }
        );
      }
      if (!conversationIds.includes(activeConversationId)) {
        conversationIds.push(activeConversationId);
      }
      try {
        let nudged = false;
        let roundClipIds = [];
        let anchorMissingPolls = 0;
        while (true) {
          throwIfAborted(signal, "Flow Music generation");
          if (Date.now() >= deadline) {
            throw new FlowMusicDriverError(
              "TIMEOUT",
              `Flow Music generation timed out while polling conversation ${activeConversationId}.`,
              { retryable: false, details: { conversationId: activeConversationId } }
            );
          }
          await sleep(Math.min(pollIntervalMs, Math.max(10, deadline - Date.now())), signal);
          throwIfAborted(signal, "Flow Music generation");
          const conv = await fetchConversation(
            activeConversationId,
            deadline,
            pollIntervalMs,
            signal,
            true
          );
          const inboxItems = await fetchInboxItems(activeConversationId, deadline - Date.now(), signal);
          const state = parseFlowMusicConversationState(conv, {
            startMessageIndex,
            ...afterMessageId ? { afterMessageId } : {},
            ...anchorPrompt ? { anchorPrompt } : {},
            ...inboxItems !== void 0 ? { inboxItems } : {}
          });
          if (state.anchorNotFound) {
            anchorMissingPolls++;
            if (anchorMissingPolls >= 5) {
              throw new FlowMusicDriverError(
                "PROTOCOL_CHANGED",
                `Flow Music conversation ${activeConversationId} reached the 80-message history window and the newly submitted turn could not be located.`,
                {
                  retryable: false,
                  userAction: "Retry without --conversation to start a fresh Flow Music conversation.",
                  details: {
                    conversationId: activeConversationId,
                    reason: "conversation_history_limit"
                  }
                }
              );
            }
          } else {
            anchorMissingPolls = 0;
          }
          if (state.status === "pending" || state.status === "generating") {
            continue;
          }
          if (state.status === "needs_nudge") {
            if (!nudged) {
              nudged = true;
              startMessageIndex = state.messageCount;
              afterMessageId = extractLastMessageId(conv);
              anchorPrompt = NUDGE_PROMPT;
              const nudgePayload = buildFlowMusicConversationPayload(NUDGE_PROMPT, {
                clientSendId: newUuid(),
                conversationId: activeConversationId
              });
              const nudgeRes = await apiFetch("/__api/mono/conversation", {
                method: "POST",
                body: nudgePayload,
                timeoutMs: Math.min(3e4, Math.max(5e3, deadline - Date.now())),
                signal
              });
              if (nudgeRes.status < 200 || nudgeRes.status >= 300) {
                throw mapApiError(
                  nudgeRes.status,
                  nudgeRes.text,
                  nudgeRes.headers.get("retry-after"),
                  "/__api/mono/conversation",
                  {
                    usedToken: nudgeRes.usedToken,
                    postSubmitConversationId: activeConversationId
                  }
                );
              }
              continue;
            }
            const summary = state.assistantText ? sanitizeText(state.assistantText) : void 0;
            throw new FlowMusicDriverError(
              "INTERNAL_ERROR",
              summary ? `Flow Music producer asked clarifying questions again without generating audio: ${summary}` : "Flow Music producer asked clarifying questions again without generating audio.",
              {
                retryable: false,
                details: {
                  conversationId: activeConversationId,
                  status: "needs_nudge_exhausted",
                  ...summary ? { assistantSummary: summary } : {}
                }
              }
            );
          }
          if (state.status === "no_generation") {
            const summary = state.assistantText ? sanitizeText(state.assistantText) : void 0;
            throw new FlowMusicDriverError(
              "INTERNAL_ERROR",
              summary ? `Flow Music producer responded without triggering generation: ${summary}` : "Flow Music producer responded without triggering generation.",
              {
                retryable: false,
                details: {
                  conversationId: activeConversationId,
                  status: "no_generation",
                  ...summary ? { assistantSummary: summary } : {}
                }
              }
            );
          }
          if (state.status === "failed") {
            const rawErr = state.errorMessage ?? "Generation task failed.";
            const summary = sanitizeText(rawErr);
            if (state.protocolMismatch) {
              throw new FlowMusicDriverError(
                "PROTOCOL_CHANGED",
                `Flow Music returned an unrecognized task state: ${summary}`,
                {
                  retryable: false,
                  details: {
                    conversationId: activeConversationId,
                    status: "failed",
                    reason: "protocol_mismatch",
                    assistantSummary: summary
                  }
                }
              );
            }
            const lowerErr = rawErr.toLowerCase();
            if (QUOTA_ERROR_RE.test(lowerErr)) {
              throw new FlowMusicDriverError(
                "QUOTA_EXCEEDED",
                `Flow Music generation failed due to quota/credit exhaustion: ${summary}`,
                {
                  userAction: USER_ACTION_QUOTA,
                  retryable: false,
                  details: { conversationId: activeConversationId, reason: "quota" }
                }
              );
            }
            throw new FlowMusicDriverError(
              "INTERNAL_ERROR",
              `Flow Music generation failed: ${summary}`,
              {
                retryable: false,
                details: {
                  conversationId: activeConversationId,
                  status: "failed",
                  reason: MODERATION_ERROR_RE.test(lowerErr) ? "content_policy" : "task_failed",
                  assistantSummary: summary
                }
              }
            );
          }
          if (state.status === "completed") {
            roundClipIds = state.clipIds;
            break;
          }
        }
        const resolvedClips = await waitForCompletedClips(
          roundClipIds,
          deadline,
          clipPollIntervalMs,
          signal,
          activeConversationId
        );
        let added = 0;
        for (const clip of resolvedClips) {
          const lowerId = clip.id.toLowerCase();
          if (seenClipIds.has(lowerId)) continue;
          seenClipIds.add(lowerId);
          collectedClips.push(clip);
          added++;
          if (collectedClips.length >= targetCount) break;
        }
        if (added === 0) {
          throw new FlowMusicDriverError(
            "PROTOCOL_CHANGED",
            "Flow Music returned no new clip records for the generation round.",
            { retryable: false, details: { conversationId: activeConversationId } }
          );
        }
      } catch (err) {
        throw wrapPostSubmitError(err, activeConversationId);
      }
    }
    if (collectedClips.length === 0) {
      throw new FlowMusicDriverError(
        "INTERNAL_ERROR",
        "Flow Music generation completed without producing any audio clips.",
        { retryable: false }
      );
    }
    return {
      conversationId: conversationIds[0],
      conversationIds,
      clips: collectedClips.slice(0, targetCount),
      elapsedMs: Math.max(0, Date.now() - startedAt)
    };
  }
  function extractLastMessageId(conv) {
    const msgs = Array.isArray(conv.messages) ? conv.messages : [];
    for (let i = msgs.length - 1; i >= 0; i--) {
      const rec = msgs[i];
      if (!rec || typeof rec !== "object") continue;
      const obj = rec;
      if (typeof obj.id === "string" && obj.id.trim().length > 0) return obj.id.trim();
      if (typeof obj.message_id === "string" && obj.message_id.trim().length > 0) {
        return obj.message_id.trim();
      }
    }
    return void 0;
  }
  function wrapPostSubmitError(err, conversationId) {
    if (err instanceof FlowMusicDriverError) {
      return new FlowMusicDriverError(err.code, err.message, {
        ...err.userAction !== void 0 ? { userAction: err.userAction } : {},
        retryable: false,
        details: {
          ...err.details ?? {},
          conversationId
        }
      });
    }
    return new FlowMusicDriverError("INTERNAL_ERROR", errorMessage(err), {
      retryable: false,
      details: { conversationId }
    });
  }
  function describeError(err) {
    if (err instanceof FlowMusicDriverError) {
      const details = err.details ? sanitizeErrorDetails(err.details) : void 0;
      return {
        code: err.code,
        message: sanitizeText(err.message, 400),
        ...err.userAction !== void 0 ? { userAction: err.userAction } : {},
        ...err.retryable !== void 0 ? { retryable: err.retryable } : {},
        ...err.retryAfterMs !== void 0 ? { retryAfterMs: err.retryAfterMs } : {},
        ...details ? { details } : {}
      };
    }
    return { code: "INTERNAL_ERROR", message: errorMessage(err) };
  }
  function applyRestoredAuthSeed(raw) {
    if (!raw || typeof raw !== "object") return;
    const candidate = raw;
    if (candidate.origin !== FLOWMUSIC_ORIGIN) return;
    if (typeof candidate.authorization !== "string" || candidate.authorization.trim().length === 0) {
      return;
    }
    const nextAuth = candidate.authorization.trim();
    if (cachedAuthHeader === nextAuth) return;
    cachedAuthHeader = nextAuth;
  }
  async function handleRpc(method, params, signal) {
    switch (method) {
      case "probe":
        return probe();
      case "checkAuth":
        return checkAuth(
          {
            ...typeof params.verifyAuth === "boolean" ? { verifyAuth: params.verifyAuth } : {}
          },
          signal
        );
      case "generateAudio":
        return generateAudio(params, signal);
      default:
        throw new FlowMusicDriverError("INVALID_ARGS", `Unknown Flow Music driver method: ${method}`);
    }
  }
  function pruneRecentlyCancelledRpcIds(now = Date.now()) {
    const cutoff = now - RECENT_CANCEL_TTL_MS;
    for (const [id, entry] of recentlyCancelledRpcIds.entries()) {
      if (entry.at < cutoff) {
        recentlyCancelledRpcIds.delete(id);
      }
    }
    while (recentlyCancelledRpcIds.size > MAX_RECENT_CANCEL_IDS) {
      const oldest = recentlyCancelledRpcIds.keys().next().value;
      if (oldest === void 0) break;
      recentlyCancelledRpcIds.delete(oldest);
    }
  }
  window.addEventListener("message", (event) => {
    if (event.source !== window) return;
    const data = event.data;
    if (!data || data.channel !== BRIDGE_CHANNEL) return;
    if (data.type === "restore_flowmusic_auth_seed") {
      try {
        applyRestoredAuthSeed(data.seed);
      } catch {
      }
      return;
    }
    if (data.type === "bridge_ready") {
      if (cachedAuthHeader) {
        postToContentScript({
          type: "flowmusic_auth_seed",
          seed: { origin: FLOWMUSIC_ORIGIN, authorization: cachedAuthHeader }
        });
      } else {
        postToContentScript({ type: "flowmusic_need_seed" });
      }
      return;
    }
    if (data.type === "clear_flowmusic_auth_seed") {
      cachedAuthHeader = null;
      return;
    }
    if (data.type === "flowmusic_rpc_cancel") {
      const cancelId = typeof data.id === "string" ? data.id : "";
      const reason = typeof data.reason === "string" ? data.reason : "Cancelled";
      const controller2 = cancelId ? activeRpcControllers.get(cancelId) : void 0;
      if (controller2) {
        controller2.abort(reason);
      } else if (cancelId) {
        const now = Date.now();
        pruneRecentlyCancelledRpcIds(now);
        recentlyCancelledRpcIds.set(cancelId, { at: now, reason });
      }
      return;
    }
    if (data.type !== "flowmusic_rpc") return;
    const id = typeof data.id === "string" ? data.id : "";
    const method = typeof data.method === "string" ? data.method : "";
    const params = data.params ?? {};
    if (!id || !method) return;
    const earlyCancel = recentlyCancelledRpcIds.get(id);
    if (earlyCancel) {
      recentlyCancelledRpcIds.delete(id);
      if (Date.now() - earlyCancel.at <= RECENT_CANCEL_TTL_MS) {
        const reason = earlyCancel.reason ? sanitizeText(earlyCancel.reason, 160) : "Cancelled";
        postToContentScript({
          type: "flowmusic_rpc_result",
          id,
          ok: false,
          error: describeError(
            new FlowMusicDriverError(
              "TIMEOUT",
              `Flow Music operation was cancelled before execution (${reason}).`,
              { retryable: false }
            )
          )
        });
        return;
      }
    }
    const controller = new AbortController();
    activeRpcControllers.set(id, controller);
    void handleRpc(method, params, controller.signal).then((result) => {
      postToContentScript({ type: "flowmusic_rpc_result", id, ok: true, result });
    }).catch((err) => {
      postToContentScript({
        type: "flowmusic_rpc_result",
        id,
        ok: false,
        error: describeError(err)
      });
    }).finally(() => {
      activeRpcControllers.delete(id);
    });
  });
  try {
    installHarvestHooks();
  } catch {
  }
  postToContentScript({ type: "flowmusic_driver_ready" });
})();

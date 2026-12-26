"use strict";
(() => {
  var FLOW_DRIVER_REVISION = 4;
  if (
    window.__wabFlowDriverRevision === FLOW_DRIVER_REVISION &&
    typeof window.__wabFlowDriverTeardown === "function"
  ) {
    return;
  }
  const hasLegacyDriver = Boolean(window.__wabFlowDriverLoaded && typeof window.__wabFlowDriverTeardown !== "function");
  if (typeof window.__wabFlowDriverTeardown === "function") {
    try {
      window.__wabFlowDriverTeardown();
    } catch {
    }
  }
  window.__wabFlowDriverLoaded = true;
  window.__wabFlowDriverRevision = FLOW_DRIVER_REVISION;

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
  var FLOW_ORIGIN = "https://flow.google.com";
  var FLOW_WEBCHANNEL_ORIGIN = "https://aisandbox-pa-webchannel.clients6.google.com";
  var FLOW_BATCHEXECUTE_PATH = "/_/AiSandboxAngularFrontend/data/batchexecute";
  var FLOW_WEBCHANNEL_PATH = "/v1/flowCreationAgent/streamCreationAgentChat/channel";
  var FLOW_WEBCHANNEL_URL = `${FLOW_WEBCHANNEL_ORIGIN}${FLOW_WEBCHANNEL_PATH}`;
  var FLOW_DEFAULT_BUILD_LABEL = "boq_labs-ai-sandbox-frontend_20261216.12_p0";
  var FLOW_RPC = {
    /** `["projects/*",21,null,3,null,null,[1]]` → project list */
    listProjects: "UpteDb",
    /** `["projects/*",[null,[title]],[null,22]]` → create project */
    createProject: "jHPbke",
    /** reference image upload → mediaId / assetId */
    uploadRef: "maseQ",
    /** `[null, projectId, [turnId]]` → turn record with media ids */
    getTurn: "vrrFtb",
    /** `[null, [turnId], [1]]` → media records for a turn */
    getMediaByTurn: "bOKtO",
    /** `[mediaId]` (preferred 2K signed URL) or `[mediaId, null, [1]]` → medium record */
    getMedia: "as29s",
    /** `default_generation_settings.image_defaults` */
    setImageDefaults: "Kcr7Ub",
    /** `[sourceMediaId, tier(2=4K,3=8K), [null, 22, ..., projectId, ..., [recaptchaToken, 1]]]` → queued upscale mediaId */
    upscaleImage: "LcEY2c",
    /** `[[upscaledMediaId], null, null, [1]]` → upscale task status & completed 4K/8K media record */
    pollUpscale: "iFxMud",
    /** model catalogue / capabilities */
    models: "HTrJv"
  };
  var FLOW_UPSCALE_EXTRA_HEADERS = {
    "x-goog-ext-353267353-jspb": "[null,null,null,376118]"
  };
  var FLOW_CHAT_RECAPTCHA_ACTION = "CHAT_GENERATION";
  var FLOW_UPSCALE_RECAPTCHA_ACTION = "IMAGE_GENERATION";
  var FLOW_IMAGE_RESOLUTIONS = ["1k", "2k", "4k", "8k"];
  var FLOW_UPSCALE_TIER_ENUM = {
    "4k": 2,
    "8k": 3
  };
  function normalizeImageResolution(raw) {
    if (typeof raw !== "string") {
      throw new Error(`Unsupported image resolution "${String(raw)}". Supported values: ${FLOW_IMAGE_RESOLUTIONS.join(", ")}.`);
    }
    const normalized = raw.trim().toLowerCase();
    if (FLOW_IMAGE_RESOLUTIONS.includes(normalized)) {
      return normalized;
    }
    throw new Error(`Unsupported image resolution "${raw}". Supported values: ${FLOW_IMAGE_RESOLUTIONS.join(", ")}.`);
  }
  function buildUpscalePayload(input) {
    const tierEnum = typeof input.tier === "number" ? input.tier : FLOW_UPSCALE_TIER_ENUM[input.tier];
    if (tierEnum !== 2 && tierEnum !== 3) {
      throw new Error(`Unsupported Flow upscale tier "${String(input.tier)}". Expected 2 (4k) or 3 (8k).`);
    }
    const bareProjectId = input.projectId.replace(/^projects\//, "");
    return [
      input.mediaId,
      tierEnum,
      [null, 22, null, null, null, bareProjectId, null, null, null, null, [input.recaptchaToken, 1]]
    ];
  }
  function parseUpscaleSubmitMediaId(payload) {
    if (Array.isArray(payload)) {
      if (Array.isArray(payload[0]) && isUuidLike(payload[0][0])) {
        return payload[0][0];
      }
      if (isUuidLike(payload[0])) {
        return payload[0];
      }
    }
    const uuids = collectUuids(payload);
    return uuids[0] ?? null;
  }
  function findUpscaleItemNode(payload, mediaId) {
    let found = null;
    let fallback = null;
    walkJson(payload, (node) => {
      if (!Array.isArray(node) || !isUuidLike(node[0]))
        return void 0;
      if (mediaId) {
        if (node[0] === mediaId) {
          found = node;
          return false;
        }
        return void 0;
      }
      if (!fallback) {
        fallback = node;
        return false;
      }
      return void 0;
    });
    return mediaId ? found : fallback;
  }
  function extractUpscaleStatusCode(item) {
    if (!item)
      return void 0;
    const meta = item[5];
    if (!Array.isArray(meta))
      return void 0;
    const statusSlot = meta[8];
    if (Array.isArray(statusSlot) && typeof statusSlot[0] === "number" && Number.isInteger(statusSlot[0])) {
      return statusSlot[0];
    }
    if (typeof statusSlot === "number" && Number.isInteger(statusSlot)) {
      return statusSlot;
    }
    return void 0;
  }
  function extractUpscaleErrorMessage(item) {
    if (!item)
      return void 0;
    const meta = item[5];
    if (!Array.isArray(meta))
      return void 0;
    const statusSlot = meta[8];
    if (Array.isArray(statusSlot)) {
      for (let i = 1; i < statusSlot.length; i++) {
        const candidate = statusSlot[i];
        if (typeof candidate === "string" && candidate.trim().length > 0) {
          return candidate.trim();
        }
      }
    }
    if (typeof meta[9] === "string" && meta[9].trim().length > 0) {
      return meta[9].trim();
    }
    return void 0;
  }
  function parseUpscalePollResult(payload, mediaId) {
    const item = findUpscaleItemNode(payload, mediaId);
    const records = mediaId ? item ? collectMediaRecords(item) : [] : collectMediaRecords(item ?? payload);
    const record = mediaId ? records.find((r) => r.mediaId === mediaId) : records[0];
    const statusCode = extractUpscaleStatusCode(item);
    const errorMessage2 = extractUpscaleErrorMessage(item);
    let status;
    if (statusCode === 3) {
      status = "completed";
    } else if (statusCode === 6 || statusCode === 1) {
      status = "queued";
    } else if (statusCode === 2) {
      status = "running";
    } else if (statusCode !== void 0) {
      status = "failed";
    } else if (errorMessage2) {
      status = "failed";
    } else if (record && record.urls.length > 0) {
      status = "completed";
    } else {
      status = "running";
    }
    return {
      status,
      ...statusCode !== void 0 ? { statusCode } : {},
      ...record ? { record } : {},
      ...errorMessage2 ? { errorMessage: errorMessage2 } : {}
    };
  }
  var FLOW_DEFAULT_IMAGE_MODEL_KEY = "paper_volcano";
  var FLOW_ASPECT_RATIO_ENUM = {
    "1:1": 1,
    "9:16": 2,
    "16:9": 3,
    "3:4": 4,
    "4:3": 5
  };
  function resolveFlowAspectRatioEnum(raw) {
    if (typeof raw !== "string")
      return null;
    const normalized = raw.trim().toLowerCase().replace(/\s*:\s*/g, ":");
    if (Object.prototype.hasOwnProperty.call(FLOW_ASPECT_RATIO_ENUM, normalized)) {
      return FLOW_ASPECT_RATIO_ENUM[normalized];
    }
    return null;
  }
  function buildSetImageDefaultsPayload(input) {
    const aspectEnum = typeof input.aspectRatio === "number" ? Object.values(FLOW_ASPECT_RATIO_ENUM).includes(input.aspectRatio) ? input.aspectRatio : null : resolveFlowAspectRatioEnum(input.aspectRatio);
    if (aspectEnum === null) {
      throw new Error(`Unsupported Flow aspect ratio "${String(input.aspectRatio)}". Supported values: ${Object.keys(FLOW_ASPECT_RATIO_ENUM).join(", ")}.`);
    }
    const project = input.projectId.startsWith("projects/") ? input.projectId : `projects/${input.projectId}`;
    const count = input.count ?? 1;
    const modelKey = input.modelKey ?? FLOW_DEFAULT_IMAGE_MODEL_KEY;
    const entry = input.thinkingEnum !== void 0 ? [null, aspectEnum, count, modelKey, null, input.thinkingEnum] : [null, aspectEnum, count, modelKey];
    return [project, [null, null, [entry]], [["default_generation_settings.image_defaults"]]];
  }
  function buildUploadRefPayload(input) {
    const bareProjectId = input.projectId.replace(/^projects\//, "");
    return [
      [null, 22, null, null, null, bareProjectId],
      input.base64Data,
      input.mimeType,
      1,
      null,
      null,
      null,
      null,
      input.filename,
      null,
      input.uuid1,
      input.uuid2
    ];
  }
  function parseUploadRefResult(payload) {
    if (Array.isArray(payload) && Array.isArray(payload[0]) && isUuidLike(payload[0][0])) {
      const primary = payload[0];
      const mediaId2 = primary[0];
      const projectId2 = isUuidLike(primary[1]) ? primary[1] : void 0;
      let assetId2;
      if (isUuidLike(primary[2])) {
        assetId2 = primary[2];
      } else if (Array.isArray(payload[1]) && isUuidLike(payload[1][0])) {
        assetId2 = payload[1][0];
      } else if (typeof primary[2] === "string" && primary[2].length > 0 && primary[2] !== mediaId2 && primary[2] !== projectId2) {
        assetId2 = primary[2];
      } else if (Array.isArray(payload[1]) && typeof payload[1][0] === "string" && payload[1][0].length > 0) {
        assetId2 = payload[1][0];
      }
      return {
        mediaId: mediaId2,
        ...assetId2 ? { assetId: assetId2 } : {},
        ...projectId2 ? { projectId: projectId2 } : {}
      };
    }
    const uuids = collectUuids(payload);
    if (uuids.length === 0)
      return null;
    const mediaId = uuids[0];
    const projectId = uuids.length >= 2 ? uuids[1] : void 0;
    const assetId = uuids.length >= 3 ? uuids[2] : void 0;
    return {
      mediaId,
      ...assetId ? { assetId } : {},
      ...projectId ? { projectId } : {}
    };
  }
  var WEBCHANNEL_AUTH_HEADER_NAMES = [
    "Authorization",
    "X-Goog-Api-Key",
    "X-Goog-AuthUser",
    "X-Server-Token",
    "X-WebChannel-Content-Type"
  ];
  var UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  var URL_RE = /^https?:\/\/[^\s"'<>]+$/i;
  var MIME_RE = /^(image|video|audio)\/[a-z0-9.+-]+$/i;
  function isUuidLike(value) {
    return typeof value === "string" && UUID_RE.test(value);
  }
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
  function walkJson(value, visit) {
    const stack = [value];
    while (stack.length > 0) {
      const node = stack.pop();
      if (visit(node) === false)
        return;
      if (Array.isArray(node)) {
        for (let i = node.length - 1; i >= 0; i--)
          stack.push(node[i]);
      } else if (node && typeof node === "object") {
        const values = Object.values(node);
        for (let i = values.length - 1; i >= 0; i--)
          stack.push(values[i]);
      }
    }
  }
  function parseHttpHeadersParam(rawValue) {
    const out = {};
    for (const rawLine of rawValue.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line)
        continue;
      const idx = line.indexOf(":");
      if (idx <= 0)
        continue;
      const name = line.slice(0, idx).trim();
      const value = line.slice(idx + 1).trim();
      if (name)
        out[canonicalHeaderName(name)] = value;
    }
    return out;
  }
  function serializeHttpHeadersParam(headers) {
    return Object.entries(headers).filter(([name, value]) => name && typeof value === "string" && value.length > 0).map(([name, value]) => `${name}: ${value}`).join("\r\n");
  }
  var SAPISID_COOKIE_SCHEMES = [
    { scheme: "SAPISIDHASH", cookieName: "SAPISID" },
    { scheme: "SAPISID1PHASH", cookieName: "__Secure-1PAPISID" },
    { scheme: "SAPISID3PHASH", cookieName: "__Secure-3PAPISID" }
  ];
  function parseCookieHeader(cookieHeader) {
    const out = {};
    if (!cookieHeader)
      return out;
    for (const rawPart of cookieHeader.split(";")) {
      const part = rawPart.trim();
      if (!part)
        continue;
      const eqIdx = part.indexOf("=");
      if (eqIdx <= 0)
        continue;
      const name = part.slice(0, eqIdx).trim();
      const value = part.slice(eqIdx + 1).trim();
      if (name && value)
        out[name] = value;
    }
    return out;
  }
  function isSapisidAuthorization(authHeader) {
    return typeof authHeader === "string" && /\bSAPISID(?:1P|3P)?HASH\b/.test(authHeader);
  }
  function extractSapisidHashTimestamp(authHeader) {
    if (typeof authHeader !== "string")
      return null;
    const match = /\bSAPISID(?:1P|3P)?HASH\s+(\d{9,11})_[0-9a-f]{40}\b/i.exec(authHeader);
    if (!match || !match[1])
      return null;
    const ts = Number(match[1]);
    return Number.isSafeInteger(ts) ? ts : null;
  }
  async function computeSapisidHash(unixSec, cookieValue, origin) {
    const input = `${unixSec} ${cookieValue} ${origin}`;
    const data = new TextEncoder().encode(input);
    const digest = await globalThis.crypto.subtle.digest("SHA-1", data);
    const bytes = new Uint8Array(digest);
    let hex = "";
    for (let i = 0; i < bytes.length; i++) {
      hex += bytes[i].toString(16).padStart(2, "0");
    }
    return hex;
  }
  async function refreshSapisidAuthorization(input) {
    const cookies = parseCookieHeader(input.cookieHeader);
    const unixSec = Math.floor(input.nowSec ?? Date.now() / 1e3);
    const parts = [];
    const schemes = [];
    for (const { scheme, cookieName } of SAPISID_COOKIE_SCHEMES) {
      const cookieVal = cookies[cookieName];
      if (!cookieVal)
        continue;
      const hash = await computeSapisidHash(unixSec, cookieVal, input.origin);
      parts.push(`${scheme} ${unixSec}_${hash}`);
      schemes.push(scheme);
    }
    if (parts.length > 0) {
      return {
        authorization: parts.join(" "),
        refreshed: true,
        schemes,
        timestampSec: unixSec
      };
    }
    const fallback = input.existingAuthorization ?? "";
    return {
      authorization: fallback,
      refreshed: false,
      schemes: [],
      timestampSec: extractSapisidHashTimestamp(fallback)
    };
  }
  function canonicalHeaderName(name) {
    const lower = name.toLowerCase();
    const known = WEBCHANNEL_AUTH_HEADER_NAMES.find((h) => h.toLowerCase() === lower);
    if (known)
      return known;
    return lower.split("-").map((part) => part ? part[0].toUpperCase() + part.slice(1) : part).join("-");
  }
  function parseFlowChannelUrl(rawUrl) {
    let url;
    try {
      url = new URL(rawUrl, FLOW_ORIGIN);
    } catch {
      return null;
    }
    if (url.origin !== FLOW_WEBCHANNEL_ORIGIN || url.pathname !== FLOW_WEBCHANNEL_PATH)
      return null;
    const headerParam = url.searchParams.get("$httpHeaders") ?? url.searchParams.get("%24httpHeaders");
    const httpHeaders = headerParam ? parseHttpHeadersParam(headerParam) : {};
    const seed = {
      baseUrl: `${url.origin}${url.pathname}`,
      httpHeaders,
      observedUrl: url.href
    };
    const gsessionId = url.searchParams.get("gsessionid");
    if (gsessionId)
      seed.gsessionId = gsessionId;
    const sid = url.searchParams.get("SID");
    if (sid)
      seed.sid = sid;
    const cver = url.searchParams.get("CVER");
    if (cver)
      seed.cver = cver;
    const ver = url.searchParams.get("VER");
    if (ver)
      seed.ver = ver;
    return seed;
  }
  function isFlowChannelUrl(rawUrl) {
    try {
      const url = new URL(rawUrl, FLOW_ORIGIN);
      return url.origin === FLOW_WEBCHANNEL_ORIGIN && url.pathname === FLOW_WEBCHANNEL_PATH;
    } catch {
      return false;
    }
  }
  function randomZx(random = Math.random) {
    const alphabet = "abcdefghijklmnopqrstuvwxyz0123456789";
    let out = "";
    for (let i = 0; i < 13; i++) {
      out += alphabet[Math.floor(random() * alphabet.length) % alphabet.length];
    }
    return out;
  }
  function buildFlowChannelCreateUrl(seed, rid, zx) {
    const params = new URLSearchParams();
    params.set("VER", seed.ver ?? "8");
    params.set("RID", String(rid));
    params.set("CVER", seed.cver ?? "22");
    params.set("X-HTTP-Session-Id", "gsessionid");
    const headerParam = serializeHttpHeadersParam(seed.httpHeaders);
    if (headerParam)
      params.set("$httpHeaders", headerParam);
    params.set("zx", zx);
    params.set("t", "1");
    return `${seed.baseUrl}?${params.toString()}`;
  }
  function buildFlowChannelSendUrl(seed, target) {
    const params = new URLSearchParams();
    params.set("VER", seed.ver ?? "8");
    params.set("gsessionid", target.gsessionId);
    params.set("SID", target.sid);
    params.set("RID", String(target.rid));
    params.set("AID", "0");
    params.set("zx", target.zx);
    params.set("t", "1");
    return `${seed.baseUrl}?${params.toString()}`;
  }
  function buildFlowChannelPollUrl(seed, target) {
    const params = new URLSearchParams();
    params.set("gsessionid", target.gsessionId);
    params.set("VER", seed.ver ?? "8");
    params.set("RID", "rpc");
    params.set("SID", target.sid);
    params.set("AID", String(target.aid ?? 0));
    params.set("CI", "0");
    params.set("TYPE", "xmlhttp");
    params.set("zx", target.zx);
    params.set("t", "1");
    return `${seed.baseUrl}?${params.toString()}`;
  }
  function buildFlowChannelSendBody(payload, requestIndex = 0) {
    const params = new URLSearchParams();
    params.set("count", "1");
    params.set("ofs", "0");
    params.set(`req${requestIndex}___data__`, JSON.stringify(payload));
    return params.toString();
  }
  var FLOW_CHANNEL_CREATE_BODY = "count=0";
  function parseWebChannelFrames(raw, isFirstChunk = false) {
    const { chunks, rest } = splitFramedChunks(raw, isFirstChunk);
    const frames = chunks.map((chunk) => chunk.value);
    if (frames.length === 0 && rest.trim().length > 0) {
      const whole = tryParseJson(isFirstChunk ? raw.replace(/^\)\]\}'\s*\n?/, "") : raw);
      if (whole.ok)
        return { frames: [whole.value], rest: "" };
    }
    return { frames, rest };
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
      let probe2 = cursor;
      while (probe2 < text.length && /\s/.test(text[probe2]))
        probe2++;
      if (probe2 >= text.length) {
        cursor = probe2;
        break;
      }
      lengthRe.lastIndex = probe2;
      const lengthMatch = lengthRe.exec(text);
      if (!lengthMatch) {
        cursor = probe2;
        break;
      }
      const declaredLength = Number(lengthMatch[0].replace(/\D/g, ""));
      const payloadStart = probe2 + lengthMatch[0].length;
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
          cursor = probe2;
          break;
        }
        const candidate = text.slice(payloadStart, scannedEnd);
        const parsed = tryParseJson(candidate);
        if (!parsed.ok) {
          cursor = probe2;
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
  function parseWebChannelSessionId(text, responseHeaders) {
    if (responseHeaders) {
      for (const [key, value] of Object.entries(responseHeaders)) {
        if (key.toLowerCase() === "x-http-session-id" && value)
          return value;
        if (key.toLowerCase() === "x-http-sessionid" && value)
          return value;
      }
    }
    const control = /\["c"\s*,\s*"([^"\s]+)"/.exec(text);
    if (control)
      return control[1] ?? null;
    const direct = /gsessionid=([A-Za-z0-9_-]{8,})/.exec(text);
    if (direct)
      return direct[1] ?? null;
    const { frames } = parseWebChannelFrames(text, true);
    for (const frame of frames) {
      let found = null;
      walkJson(frame, (node) => {
        if (Array.isArray(node) && node[0] === "c" && typeof node[1] === "string") {
          found = node[1];
          return false;
        }
        return void 0;
      });
      if (found)
        return found;
    }
    return null;
  }
  function buildCreationAgentPayload(input) {
    const project = input.projectId.startsWith("projects/") ? input.projectId : `projects/${input.projectId}`;
    const refIds = (input.refMediaIds ?? []).filter((id) => typeof id === "string" && id.length > 0);
    const contentSlot = refIds.length > 0 ? [[[[input.prompt]]], refIds.map((id) => [id])] : [[[[input.prompt]]]];
    return [
      [input.chatId, contentSlot, null, null, null, 1],
      null,
      null,
      null,
      null,
      [project, null, [input.recaptchaToken, 1], null, null, 1]
    ];
  }
  function collectUuids(value) {
    const out = [];
    const seen = /* @__PURE__ */ new Set();
    walkJson(value, (node) => {
      if (isUuidLike(node) && !seen.has(node)) {
        seen.add(node);
        out.push(node);
      }
      return void 0;
    });
    return out;
  }
  function collectUrls(value) {
    const out = [];
    const seen = /* @__PURE__ */ new Set();
    walkJson(value, (node) => {
      if (typeof node === "string" && node.length <= 2048 && URL_RE.test(node) && !seen.has(node)) {
        seen.add(node);
        out.push(node);
      }
      return void 0;
    });
    return out;
  }
  var ASB_URL_RE = /^https:\/\/(?:lh3\.googleusercontent\.com|flow\.google\.com)\/asb\/([^=?#/]+)(?:=[^?#]*)?(?:[?#].*)?$/i;
  function flowAsbDownloadUrl(url) {
    const match = ASB_URL_RE.exec(url);
    if (!match || !match[1])
      return null;
    return `https://flow.google.com/asb/${match[1]}=d`;
  }
  function lh3OriginalUrl(url) {
    const asbMatch = ASB_URL_RE.exec(url);
    if (asbMatch && asbMatch[1]) {
      return `https://lh3.googleusercontent.com/asb/${asbMatch[1]}=s0`;
    }
    if (!url.startsWith("https://lh3.googleusercontent.com/"))
      return null;
    const match = /^(https:\/\/lh3\.googleusercontent\.com\/[^=?#]+)(?:=[^?#]*)?$/i.exec(url);
    if (!match || !match[1])
      return null;
    return `${match[1]}=s0`;
  }
  function buildFlowDownloadCandidates(input) {
    const urls = (Array.isArray(input) ? input : input.urls?.length ? input.urls : input.url ? [input.url] : []).filter((url) => typeof url === "string" && url.length > 0);
    if (urls.length === 0)
      return [];
    const tier1FlowContent = [];
    const tier2FlowAsbDownload = [];
    const tier3Lh3Original = [];
    const tier4Fallbacks = [];
    for (const url of urls) {
      if (url.startsWith("https://flow-content.google/")) {
        tier1FlowContent.push(url);
        continue;
      }
      const asbDownload = flowAsbDownloadUrl(url);
      if (asbDownload)
        tier2FlowAsbDownload.push(asbDownload);
      const lh3Orig = lh3OriginalUrl(url);
      if (lh3Orig)
        tier3Lh3Original.push(lh3Orig);
      tier4Fallbacks.push(url);
    }
    return Array.from(/* @__PURE__ */ new Set([
      ...tier1FlowContent,
      ...tier2FlowAsbDownload,
      ...tier3Lh3Original,
      ...tier4Fallbacks
    ]));
  }
  function asAssetImageUrl(url) {
    return url.startsWith("https://lh3.googleusercontent.com/") || url.startsWith("https://flow-content.google/") || url.startsWith("https://flow.google.com/asb/");
  }
  function isTimestampPair(node) {
    if (!Array.isArray(node) || node.length !== 2)
      return false;
    const secRaw = node[0];
    const nanos = node[1];
    const sec = typeof secRaw === "number" ? secRaw : typeof secRaw === "string" && /^\d{10}$/.test(secRaw) ? Number(secRaw) : NaN;
    if (!Number.isInteger(sec) || sec < 1e9 || sec > 4102444800)
      return false;
    return typeof nanos === "number" && Number.isInteger(nanos) && nanos >= 0 && nanos < 1e9;
  }
  function isDimensionPair(node) {
    if (!Array.isArray(node) || node.length !== 2)
      return false;
    const [w, h] = node;
    if (typeof w !== "number" || typeof h !== "number" || !Number.isInteger(w) || !Number.isInteger(h)) {
      return false;
    }
    if (w < 64 || w > 16384 || h < 64 || h > 16384)
      return false;
    const ratio = Math.max(w, h) / Math.min(w, h);
    return ratio <= 8;
  }
  function extractBestDimensionsAndBytes(root) {
    let bestWidth;
    let bestHeight;
    let bestArea = 0;
    let bestBytes;
    const stack = [root];
    while (stack.length > 0) {
      const cur = stack.pop();
      if (isTimestampPair(cur))
        continue;
      if (isDimensionPair(cur)) {
        const area = cur[0] * cur[1];
        if (area > bestArea) {
          bestArea = area;
          bestWidth = cur[0];
          bestHeight = cur[1];
        }
        continue;
      }
      if (typeof cur === "number" && Number.isInteger(cur) && cur > 4096 && cur <= 2e8) {
        if (bestBytes === void 0 || cur > bestBytes) {
          bestBytes = cur;
        }
        continue;
      }
      if (Array.isArray(cur)) {
        for (let i = cur.length - 1; i >= 0; i--)
          stack.push(cur[i]);
      } else if (cur && typeof cur === "object") {
        const values = Object.values(cur);
        for (let i = values.length - 1; i >= 0; i--)
          stack.push(values[i]);
      }
    }
    return {
      ...bestWidth !== void 0 && bestHeight !== void 0 ? { width: bestWidth, height: bestHeight } : {},
      ...bestBytes !== void 0 ? { bytes: bestBytes } : {}
    };
  }
  function findMime(value) {
    let mime;
    walkJson(value, (node) => {
      if (typeof node === "string" && MIME_RE.test(node)) {
        mime = node;
        return false;
      }
      return void 0;
    });
    return mime;
  }
  function collectMediaRecords(value) {
    const out = [];
    const seen = /* @__PURE__ */ new Set();
    walkJson(value, (node) => {
      if (!Array.isArray(node))
        return void 0;
      const head = node[0];
      if (!isUuidLike(head))
        return void 0;
      if (seen.has(head))
        return void 0;
      const rawUrls = collectUrls(node).filter(asAssetImageUrl);
      if (rawUrls.length === 0)
        return void 0;
      const urls = [
        ...rawUrls.filter((u) => u.startsWith("https://flow-content.google/")),
        ...rawUrls.filter((u) => !u.startsWith("https://flow-content.google/"))
      ];
      const record = { mediaId: head, urls, url: urls[0] };
      if (isUuidLike(node[1]))
        record.projectId = node[1];
      if (isUuidLike(node[2]))
        record.turnId = node[2];
      const extracted = extractBestDimensionsAndBytes(node);
      if (extracted.width !== void 0 && extracted.height !== void 0) {
        record.width = extracted.width;
        record.height = extracted.height;
      }
      if (extracted.bytes !== void 0) {
        record.bytes = extracted.bytes;
      }
      const mime = findMime(node);
      if (mime)
        record.mimeType = mime;
      seen.add(head);
      out.push(record);
      return void 0;
    });
    return out;
  }
  function collectProjects(value) {
    const out = [];
    const seen = /* @__PURE__ */ new Set();
    walkJson(value, (node) => {
      if (!Array.isArray(node))
        return void 0;
      if (!isUuidLike(node[0]) || seen.has(node[0]))
        return void 0;
      const meta = node[1];
      if (!Array.isArray(meta) || typeof meta[0] !== "string")
        return void 0;
      seen.add(node[0]);
      out.push({ projectId: node[0], title: meta[0] });
      return void 0;
    });
    return out;
  }
  function buildBatchexecuteRequest(input) {
    let url;
    try {
      url = input.urlTemplate ? new URL(input.urlTemplate) : new URL(`${FLOW_BATCHEXECUTE_PATH}?rpcids=x`, FLOW_ORIGIN);
    } catch {
      url = new URL(`${FLOW_BATCHEXECUTE_PATH}?rpcids=x`, FLOW_ORIGIN);
    }
    url.searchParams.set("rpcids", input.rpcId);
    if (!url.searchParams.get("bl")) {
      url.searchParams.set("bl", input.buildLabel ?? FLOW_DEFAULT_BUILD_LABEL);
    }
    if (!url.searchParams.get("source-path")) {
      url.searchParams.set("source-path", input.sourcePath ?? "/");
    }
    if (!url.searchParams.get("hl")) {
      url.searchParams.set("hl", input.locale ?? "en");
    }
    url.searchParams.set("_reqid", String(input.reqId ?? Math.floor(1e5 + Math.random() * 8999999)));
    if (!url.searchParams.get("rt"))
      url.searchParams.set("rt", "c");
    const fReq = JSON.stringify([[[input.rpcId, JSON.stringify(input.payload), null, "generic"]]]);
    return {
      url: url.toString(),
      body: `f.req=${encodeURIComponent(fReq)}&at=${encodeURIComponent(input.atToken)}`,
      headers: {
        "content-type": "application/x-www-form-urlencoded;charset=utf-8",
        "x-same-domain": "1"
      }
    };
  }
  function parseBatchRpcError(rpcId, raw) {
    if (raw === null || raw === void 0)
      return null;
    let grpcCode;
    if (Array.isArray(raw) && typeof raw[0] === "number" && Number.isInteger(raw[0])) {
      grpcCode = raw[0];
    } else if (typeof raw === "number" && Number.isInteger(raw)) {
      grpcCode = raw;
    }
    const reasons = [];
    const seen = /* @__PURE__ */ new Set();
    const addReason = (value) => {
      if (typeof value !== "string")
        return;
      const trimmed = value.trim();
      if (!trimmed || seen.has(trimmed))
        return;
      seen.add(trimmed);
      reasons.push(trimmed);
    };
    walkJson(raw, (node) => {
      if (!Array.isArray(node) || node.length < 2)
        return void 0;
      if (typeof node[0] === "string" && node[0].includes("ErrorInfo")) {
        const detail = node[1];
        if (typeof detail === "string") {
          addReason(detail);
        } else if (Array.isArray(detail)) {
          for (const item of detail) {
            if (typeof item === "string") {
              addReason(item);
            } else if (Array.isArray(item)) {
              for (const nested of item)
                addReason(nested);
            }
          }
        }
      }
      return void 0;
    });
    if (reasons.length === 0 && Array.isArray(raw) && typeof raw[1] === "string") {
      addReason(raw[1]);
    }
    return {
      rpcId,
      ...grpcCode !== void 0 ? { grpcCode } : {},
      reasons,
      raw
    };
  }
  function parseBatchexecuteResponse(rawText) {
    const stripped = rawText.replace(/^\)\]\}'\s*\n?/, "");
    const chunks = [];
    const { frames } = parseWebChannelFrames(stripped, true);
    chunks.push(...frames);
    if (chunks.length === 0) {
      const whole = tryParseJson(stripped);
      if (whole.ok)
        chunks.push(whole.value);
    }
    const payloads = [];
    const rpcErrors = [];
    const errors = [];
    for (const chunk of chunks) {
      walkJson(chunk, (node) => {
        if (!Array.isArray(node))
          return void 0;
        if (node[0] === "wrb.fr" && typeof node[1] === "string") {
          const rpcId = node[1];
          let payload = null;
          if (typeof node[2] === "string") {
            const parsed = tryParseJson(node[2]);
            payload = parsed.ok ? parsed.value : node[2];
          } else {
            payload = node[2] ?? null;
          }
          payloads.push({ rpcId, payload });
          const rpcError = parseBatchRpcError(rpcId, node[5]);
          if (rpcError)
            rpcErrors.push(rpcError);
        } else if (node[0] === "e") {
          errors.push(node);
        }
        return void 0;
      });
    }
    return { payloads, rpcErrors, errors, chunks };
  }
  function findBatchPayload(response, rpcId) {
    const hit = response.payloads.find((entry) => entry.rpcId === rpcId);
    return hit ? hit.payload : void 0;
  }
  function findBatchRpcError(response, rpcId) {
    return response.rpcErrors.find((entry) => entry.rpcId === rpcId);
  }
  function extractAtTokenFromPageSource(source) {
    const direct = /"SNlM0e"\s*:\s*"([^"\\]+)"/.exec(source);
    if (direct)
      return direct[1] ?? null;
    const alt = /'SNlM0e'\s*:\s*'([^'\\]+)'/.exec(source);
    if (alt)
      return alt[1] ?? null;
    return null;
  }
  function extractBuildLabelFromPageSource(source) {
    const direct = /"cfb2h"\s*:\s*"([^"\\]+)"/.exec(source);
    return direct ? direct[1] ?? null : null;
  }
  function extractRecaptchaSiteKeyFromSrc(src) {
    if (!/recaptcha\/(enterprise|api)\.js/i.test(src))
      return null;
    try {
      const url = new URL(src, FLOW_ORIGIN);
      const key = url.searchParams.get("render") ?? url.searchParams.get("k");
      return key && key.length > 8 ? key : null;
    } catch {
      return null;
    }
  }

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

  // src/flow-driver.ts
  var BRIDGE_CHANNEL = "__wab_bridge__";
  var FLOW_HOSTS = /* @__PURE__ */ new Set(["flow.google.com", "labs.google", "www.labs.google"]);
  var EXPECTED_FLOW_SEED_BASE_URL = `${FLOW_WEBCHANNEL_ORIGIN}${FLOW_WEBCHANNEL_PATH}`;
  var RATE_LIMIT_REASON_RE = /(?:^|[^A-Za-z0-9])(RATE_?LIMIT[A-Za-z0-9]*|TOO_MANY_REQUESTS)(?:$|[^A-Za-z0-9])/i;
  var QUOTA_REASON_RE = /(?:^|[^A-Za-z0-9])(QUOTA[A-Za-z0-9]*|CREDITS?[A-Za-z0-9]*|RESOURCE_EXHAUSTED)(?:$|[^A-Za-z0-9])/i;
  var MAX_RECAPTCHA_HOOK_ATTEMPTS = 120;
  var USER_ACTION_HINT = "Keep a signed-in flow.google.com project tab open in Chrome/Edge, then retry.";
  var FlowDriverError = class extends Error {
    code;
    userAction;
    details;
    constructor(code, message, options) {
      super(message);
      this.name = "FlowDriverError";
      this.code = code;
      if (options?.userAction !== void 0) this.userAction = options.userAction;
      if (options?.details !== void 0) this.details = options.details;
    }
  };
  var pageState = {
    channelSeed: null,
    seedSource: null,
    batchexecuteUrlTemplate: null,
    harvestedAtToken: null,
    harvestedBuildLabel: null,
    recaptchaHint:
      window.__wabFlowRecaptchaHint && typeof window.__wabFlowRecaptchaHint === "object"
        ? { ...window.__wabFlowRecaptchaHint }
        : null,
    seenRecaptchaActions: Array.isArray(window.__wabFlowSeenRecaptchaActions)
      ? [...window.__wabFlowSeenRecaptchaActions]
      : [],
    observedChannelRequests: 0,
    observedBatchexecuteRequests: 0,
    lastBatch: null,
    lastChannel: null,
    poll: {
      requests: 0,
      statuses: [],
      frames: 0,
      noopFrames: 0,
      nonNoopFrames: 0
    }
  };
  var activeRpcControllers = /* @__PURE__ */ new Map();
  function isFlowPage() {
    return FLOW_HOSTS.has(window.location.hostname.toLowerCase());
  }
  function throwIfAborted(signal, context) {
    if (!signal?.aborted) return;
    const reason = typeof signal.reason === "string" && signal.reason.trim().length > 0 ? signal.reason.trim() : signal.reason instanceof Error && signal.reason.message ? signal.reason.message : void 0;
    throw new FlowDriverError(
      "TIMEOUT",
      context ? `${context} was cancelled or timed out${reason ? ` (${reason})` : ""}.` : `Flow operation was cancelled or timed out${reason ? ` (${reason})` : ""}.`
    );
  }
  function isAbortOrTimeoutError(err, signal) {
    if (signal?.aborted) return true;
    if (err instanceof FlowDriverError && err.code === "TIMEOUT") return true;
    if (err && typeof err === "object") {
      const name = err.name;
      if (name === "AbortError" || name === "TimeoutError") return true;
    }
    return false;
  }
  function combineAbortSignals(signal, timeoutMs) {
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
        new FlowDriverError("TIMEOUT", "Flow operation was cancelled or timed out.")
      );
    }
    return new Promise((resolve, reject) => {
      const onAbort = () => {
        window.clearTimeout(timer);
        reject(new FlowDriverError("TIMEOUT", "Flow operation was cancelled or timed out."));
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
  function makeSid() {
    const alphabet = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-_";
    const bytes = new Uint8Array(17);
    crypto.getRandomValues(bytes);
    let out = "";
    for (const byte of bytes) out += alphabet[byte % alphabet.length];
    return out;
  }
  function errorMessage(err) {
    return err instanceof Error ? err.message : String(err);
  }
  function observeUrl(rawUrl) {
    if (!rawUrl) return;
    try {
      if (isFlowChannelUrl(rawUrl)) {
        const seed = parseFlowChannelUrl(rawUrl);
        if (!seed) return;
        pageState.observedChannelRequests++;
        const previous = pageState.channelSeed;
        if (Object.keys(seed.httpHeaders).length === 0 && previous) {
          seed.httpHeaders = previous.httpHeaders;
        }
        pageState.channelSeed = {
          ...seed,
          // Keep the freshest session ids so diagnostics can show them.
          gsessionId: seed.gsessionId ?? previous?.gsessionId,
          sid: seed.sid ?? previous?.sid
        };
        if (Object.keys(seed.httpHeaders).length > 0) pageState.seedSource = "harvested";
        if (Object.keys(seed.httpHeaders).length > 0) {
          try {
            window.postMessage(
              {
                channel: BRIDGE_CHANNEL,
                type: "flow_channel_seed",
                seed: {
                  baseUrl: seed.baseUrl,
                  httpHeaders: seed.httpHeaders,
                  ...seed.cver ? { cver: seed.cver } : {},
                  ...seed.ver ? { ver: seed.ver } : {}
                }
              },
              window.location.origin
            );
          } catch {
          }
        }
        return;
      }
      const parsed = new URL(rawUrl, window.location.href);
      if (parsed.hostname.endsWith("google.com") && parsed.pathname.endsWith("/data/batchexecute") && (parsed.searchParams.has("bl") || parsed.searchParams.has("rpcids"))) {
        pageState.observedBatchexecuteRequests++;
        pageState.batchexecuteUrlTemplate = parsed.href;
        const bl = parsed.searchParams.get("bl");
        if (bl) pageState.harvestedBuildLabel = bl;
      }
    } catch {
    }
  }
  function observeRequestBody(body) {
    if (typeof body !== "string" || body.length === 0 || body.length > 2e6) return;
    if (!body.includes("f.req=")) return;
    try {
      const at = new URLSearchParams(body).get("at");
      if (at && at.length >= 8) pageState.harvestedAtToken = at;
    } catch {
    }
  }
  var domMediaObservers = /* @__PURE__ */ new Set();
  function notifyDomObservers(payload) {
    if (domMediaObservers.size === 0) return;
    const records = Array.isArray(payload?.records) ? payload.records : [];
    const uuids = Array.isArray(payload?.uuids) ? payload.uuids : [];
    if (records.length === 0 && uuids.length === 0) return;
    for (const cb of Array.from(domMediaObservers)) {
      try {
        cb({ records, uuids });
      } catch {
      }
    }
  }
  function notifyDomMediaFromText(rawText) {
    if (domMediaObservers.size === 0 || typeof rawText !== "string" || rawText.length < 16) return;
    try {
      const parsed = parseBatchexecuteResponse(rawText);
      const records = [];
      for (const entry of parsed.payloads) {
        for (const rec of collectMediaRecords(entry.payload)) records.push(rec);
      }
      if (records.length > 0) {
        notifyDomObservers({ records, uuids: [] });
      }
    } catch {
    }
  }
  function notifyDomChannelFromText(rawText) {
    if (domMediaObservers.size === 0 || typeof rawText !== "string" || rawText.length < 8) return;
    try {
      const { frames } = parseWebChannelFrames(rawText, true);
      const records = [];
      const uuids = [];
      const seenUuid = /* @__PURE__ */ new Set();
      for (const frame of frames) {
        if (isNoopOnlyFrame(frame)) continue;
        for (const rec of collectMediaRecords(frame)) records.push(rec);
        for (const id of collectUuids(frame)) {
          if (!seenUuid.has(id)) {
            seenUuid.add(id);
            uuids.push(id);
          }
        }
      }
      if (records.length > 0 || uuids.length > 0) {
        notifyDomObservers({ records, uuids });
      }
    } catch {
    }
  }
  function installHarvestHooks() {
    const xhrUrlMap = /* @__PURE__ */ new WeakMap();
    try {
      const origXhrOpen = XMLHttpRequest.prototype.open;
      XMLHttpRequest.prototype.open = function wabFlowXhrOpen(...args) {
        try {
          const rawUrl = typeof args[1] === "string" ? args[1] : args[1] instanceof URL ? args[1].href : String(args[1] ?? "");
          xhrUrlMap.set(this, rawUrl);
          observeUrl(rawUrl);
        } catch {
        }
        return origXhrOpen.apply(this, args);
      };
    } catch {
    }
    try {
      const origXhrSend = XMLHttpRequest.prototype.send;
      XMLHttpRequest.prototype.send = function wabFlowXhrSend(body) {
        try {
          observeRequestBody(body);
          const reqUrl = xhrUrlMap.get(this) || "";
          if (domMediaObservers.size > 0 && reqUrl.includes("/data/batchexecute")) {
            this.addEventListener("load", () => {
              try {
                if (typeof this.responseText === "string") notifyDomMediaFromText(this.responseText);
              } catch {
              }
            }, { once: true });
          } else if (domMediaObservers.size > 0 && isFlowChannelUrl(reqUrl)) {
            let lastLen = 0;
            const inspectChannelXhr = () => {
              if (domMediaObservers.size === 0) return;
              try {
                if (typeof this.responseText === "string" && this.responseText.length > lastLen) {
                  const delta = this.responseText.slice(lastLen);
                  lastLen = this.responseText.length;
                  notifyDomChannelFromText(delta);
                }
              } catch {
              }
            };
            this.addEventListener("progress", inspectChannelXhr);
            this.addEventListener("load", inspectChannelXhr, { once: true });
          }
        } catch {
        }
        return origXhrSend.call(this, body);
      };
    } catch {
    }
    try {
      const origFetch = window.fetch.bind(window);
      window.fetch = function wabFlowFetch(input, init) {
        let reqUrl = "";
        try {
          const url = typeof input === "string" ? input : input instanceof URL ? input.href : input?.url;
          if (url) {
            reqUrl = url;
            observeUrl(url);
          }
        } catch {
        }
        const promise = origFetch(input, init);
        if (domMediaObservers.size > 0 && reqUrl.includes("/data/batchexecute")) {
          promise.then((res) => {
            try {
              if (res && res.ok) {
                res.clone().text().then((txt) => notifyDomMediaFromText(txt)).catch(() => {});
              }
            } catch {
            }
          }, () => {});
        } else if (domMediaObservers.size > 0 && isFlowChannelUrl(reqUrl)) {
          promise.then((res) => {
            try {
              if (!res || !res.ok || !res.body) return;
              const reader = res.clone().body.getReader();
              const decoder = new TextDecoder();
              (async () => {
                let buffer = "";
                try {
                  while (domMediaObservers.size > 0) {
                    const { value, done } = await reader.read();
                    if (done) break;
                    buffer += decoder.decode(value, { stream: true });
                    if (buffer.length > 0) {
                      notifyDomChannelFromText(buffer);
                      if (buffer.length > 65536) buffer = buffer.slice(-16384);
                    }
                  }
                } catch {
                } finally {
                  try {
                    await reader.cancel();
                  } catch {
                  }
                }
              })();
            } catch {
            }
          }, () => {});
        }
        return promise;
      };
    } catch {
    }
  }
  function pageSource() {
    try {
      return document.documentElement?.innerHTML ?? "";
    } catch {
      return "";
    }
  }
  function getAtToken() {
    try {
      const wiz = window.WIZ_global_data;
      const fromWiz = wiz?.SNlM0e ?? wiz?.snlm0e;
      if (typeof fromWiz === "string" && fromWiz.length >= 8) return fromWiz;
    } catch {
    }
    if (pageState.harvestedAtToken) return pageState.harvestedAtToken;
    return extractAtTokenFromPageSource(pageSource());
  }
  function getBuildLabel() {
    try {
      const wiz = window.WIZ_global_data;
      const fromWiz = wiz?.cfb2h;
      if (typeof fromWiz === "string" && fromWiz.length > 0) return fromWiz;
    } catch {
    }
    if (pageState.harvestedBuildLabel) return pageState.harvestedBuildLabel;
    return extractBuildLabelFromPageSource(pageSource());
  }
  function findRecaptchaSiteKeyInDom() {
    try {
      for (const script of Array.from(document.querySelectorAll("script[src]"))) {
        const key = extractRecaptchaSiteKeyFromSrc(script.getAttribute("src") ?? "");
        if (key) return key;
      }
      for (const el of Array.from(document.querySelectorAll("[data-sitekey]"))) {
        const key = el.getAttribute("data-sitekey");
        if (key && key.length > 8) return key;
      }
    } catch {
    }
    return null;
  }
  var grecaptchaRef;
  var internalRecaptchaCallDepth = 0;
  function wrapGrecaptcha(g) {
    const api = g;
    if (!api || typeof api !== "object") return;
    const targets = [{ owner: api, key: "execute" }];
    if (api.enterprise && typeof api.enterprise === "object") {
      targets.push({ owner: api.enterprise, key: "execute" });
    }
    for (const { owner, key } of targets) {
      const currentFn = owner[key];
      if (typeof currentFn !== "function") continue;
      if (currentFn.__wabWrapped && currentFn.__wabRevision === FLOW_DRIVER_REVISION) continue;
      const original = typeof currentFn.__wabOriginal === "function" ? currentFn.__wabOriginal : currentFn;
      const wrapped = function wabGrecaptchaExecute(...args) {
        if (internalRecaptchaCallDepth === 0) {
          try {
            const siteKey = args[0];
            const opts = args[1];
            const action = typeof opts?.action === "string" && opts.action.trim().length > 0 ? opts.action.trim() : void 0;
            if (typeof siteKey === "string" && siteKey.length > 8) {
              const nextHint = {
                siteKey,
                ...action ? { action } : {},
                seenAt: Date.now()
              };
              pageState.recaptchaHint = nextHint;
              try {
                window.__wabFlowRecaptchaHint = nextHint;
                window.postMessage(
                  { channel: BRIDGE_CHANNEL, type: "flow_recaptcha_hint", hint: nextHint },
                  window.location.origin
                );
              } catch {
              }
            }
            if (action && !pageState.seenRecaptchaActions.includes(action)) {
              pageState.seenRecaptchaActions.push(action);
              try {
                window.__wabFlowSeenRecaptchaActions = [...pageState.seenRecaptchaActions];
              } catch {
              }
            }
          } catch {
          }
        }
        return original.apply(this, args);
      };
      wrapped.__wabWrapped = true;
      wrapped.__wabRevision = FLOW_DRIVER_REVISION;
      wrapped.__wabOriginal = original;
      try {
        owner[key] = wrapped;
      } catch {
      }
    }
  }
  function isGrecaptchaEnterpriseWrapped() {
    try {
      const current = window.grecaptcha ?? grecaptchaRef;
      return Boolean(
        current?.enterprise?.execute?.__wabWrapped
      );
    } catch {
      return false;
    }
  }
  function installGrecaptchaHook() {
    try {
      grecaptchaRef = window.grecaptcha;
      wrapGrecaptcha(grecaptchaRef);
      const descriptor = Object.getOwnPropertyDescriptor(window, "grecaptcha");
      if (!descriptor || descriptor.configurable) {
        Object.defineProperty(window, "grecaptcha", {
          configurable: true,
          enumerable: true,
          get() {
            return grecaptchaRef;
          },
          set(value) {
            grecaptchaRef = value;
            wrapGrecaptcha(value);
          }
        });
      }
    } catch {
    }
    if (isGrecaptchaEnterpriseWrapped()) {
      return;
    }
    let attempts = 0;
    const tick = () => {
      try {
        const current = window.grecaptcha;
        if (current) {
          if (current !== grecaptchaRef) grecaptchaRef = current;
          wrapGrecaptcha(current);
          wrapGrecaptcha(current.enterprise);
        }
      } catch {
      }
      attempts++;
      if (isGrecaptchaEnterpriseWrapped() || attempts >= MAX_RECAPTCHA_HOOK_ATTEMPTS) {
        return;
      }
      window.setTimeout(tick, 500);
    };
    window.setTimeout(tick, 500);
  }
  async function mintRecaptchaToken(options) {
    const signal = options?.signal;
    throwIfAborted(signal, "reCAPTCHA token minting");
    const g = window.grecaptcha ?? grecaptchaRef;
    const hint = pageState.recaptchaHint;
    const siteKey = hint?.siteKey ?? findRecaptchaSiteKeyInDom();
    if (!siteKey) {
      throw new FlowDriverError(
        "CAPTCHA_REQUIRED",
        "Could not locate the reCAPTCHA Enterprise site key on the Flow page.",
        { userAction: USER_ACTION_HINT }
      );
    }
    const api = g?.enterprise ?? g;
    const execute = api?.execute;
    if (typeof execute !== "function") {
      throw new FlowDriverError(
        "CAPTCHA_REQUIRED",
        "grecaptcha.enterprise.execute is not available on the Flow page (reCAPTCHA still loading?).",
        { userAction: USER_ACTION_HINT }
      );
    }
    if (typeof api?.ready === "function") {
      await Promise.race([
        new Promise((resolve) => {
          try {
            api.ready(() => resolve());
          } catch {
            resolve();
          }
        }),
        sleep(15e3, signal).catch(() => {
        })
      ]);
      throwIfAborted(signal, "reCAPTCHA token minting");
    }
    const requestedAction = typeof options?.action === "string" && options.action.trim().length > 0 ? options.action.trim() : void 0;
    const action = requestedAction ?? hint?.action;
    const invokeExecute = (execOptions) => {
      internalRecaptchaCallDepth++;
      try {
        return execute.call(api, siteKey, execOptions);
      } finally {
        internalRecaptchaCallDepth--;
      }
    };
    let execError = null;
    try {
      const result = invokeExecute(action ? { action } : {});
      if (typeof result === "string" && result.length >= 20) {
        return { token: result, siteKey, ...action ? { action } : {} };
      }
      if (result && typeof result.then === "function") {
        const recaptchaBudget = combineAbortSignals(signal, 25e3);
        let resolved;
        try {
          resolved = await Promise.race([
            result,
            new Promise((_, reject) => {
              const onAbort = () => reject(
                new FlowDriverError(
                  signal?.aborted ? "TIMEOUT" : "CAPTCHA_REQUIRED",
                  signal?.aborted
                    ? "reCAPTCHA token minting was cancelled or timed out."
                    : "reCAPTCHA Enterprise execute() did not resolve within 25s."
                )
              );
              if (recaptchaBudget.signal.aborted) {
                onAbort();
                return;
              }
              recaptchaBudget.signal.addEventListener("abort", onAbort, { once: true });
            })
          ]);
        } finally {
          recaptchaBudget.cleanup();
        }
        throwIfAborted(signal, "reCAPTCHA token minting");
        if (typeof resolved === "string" && resolved.length >= 20) {
          return { token: resolved, siteKey, ...action ? { action } : {} };
        }
      }
    } catch (err) {
      if (err instanceof FlowDriverError && err.code === "TIMEOUT") throw err;
      execError = err;
    }
    throwIfAborted(signal, "reCAPTCHA token minting");
    const callbackToken = await new Promise((resolve, reject) => {
      let settled = false;
      const onAbort = () => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        reject(new FlowDriverError("TIMEOUT", "reCAPTCHA token minting was cancelled or timed out."));
      };
      const finish = (token) => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
        resolve(token);
      };
      const timer = window.setTimeout(() => finish(null), 2e4);
      signal?.addEventListener("abort", onAbort, { once: true });
      const execOptions = {
        callback: (token) => finish(typeof token === "string" ? token : null)
      };
      if (action) execOptions.action = action;
      try {
        const result = invokeExecute(execOptions);
        if (typeof result === "string") finish(result);
      } catch (err) {
        if (!execError) execError = err;
        finish(null);
      }
    });
    if (callbackToken && callbackToken.length >= 20) {
      return { token: callbackToken, siteKey, ...action ? { action } : {} };
    }
    throw new FlowDriverError(
      "CAPTCHA_REQUIRED",
      `reCAPTCHA Enterprise did not return a token${execError ? `: ${errorMessage(execError)}` : "."}`,
      { userAction: USER_ACTION_HINT, details: { siteKey, action: action ?? null } }
    );
  }
  function buildBatchRpcError(rpcId, rpcError) {
    const reasons = rpcError.reasons;
    const upperReasons = reasons.map((r) => r.toUpperCase());
    const reasonSummary = reasons.length > 0 ? reasons.join(", ") : `gRPC code ${rpcError.grpcCode ?? "unknown"}`;
    const baseDetails = {
      rpcId,
      grpcCode: rpcError.grpcCode ?? null,
      reasons
    };
    if (upperReasons.some(
      (r) => r === "PUBLIC_ERROR_UNUSUAL_ACTIVITY" || r.includes("RECAPTCHA") || r.includes("CAPTCHA")
    )) {
      return new FlowDriverError(
        "CAPTCHA_REQUIRED",
        `Flow RPC ${rpcId} was rejected by Google reCAPTCHA / anti-abuse verification (${reasonSummary}).`,
        {
          userAction: "Open the Google Flow browser tab, complete any verification challenge or run one manual generation/upscale action to restore session trust, then retry.",
          details: baseDetails
        }
      );
    }
    const hasRateLimitReason = reasons.some((r) => RATE_LIMIT_REASON_RE.test(r));
    if (hasRateLimitReason) {
      return new FlowDriverError(
        "RATE_LIMITED",
        `Flow RPC ${rpcId} was rate limited (${reasonSummary}).`,
        {
          userAction: "Wait briefly and retry the request.",
          details: baseDetails
        }
      );
    }
    const hasQuotaReason = reasons.some((r) => QUOTA_REASON_RE.test(r));
    if (hasQuotaReason || rpcError.grpcCode === 8 && reasons.length === 0) {
      return new FlowDriverError(
        "QUOTA_EXCEEDED",
        `Flow RPC ${rpcId} failed due to quota or credit exhaustion (${reasonSummary}).`,
        {
          userAction: "Check your Google Flow account credits or quota in the browser tab before retrying.",
          details: baseDetails
        }
      );
    }
    if (rpcError.grpcCode === 16) {
      return new FlowDriverError(
        "AUTH_REQUIRED",
        `Flow RPC ${rpcId} failed authentication (${reasonSummary}).`,
        {
          userAction: USER_ACTION_HINT,
          details: baseDetails
        }
      );
    }
    return new FlowDriverError(
      "PROTOCOL_CHANGED",
      `Flow RPC ${rpcId} returned gRPC error (${reasonSummary}).`,
      {
        details: baseDetails
      }
    );
  }
  async function batchRpc(rpcId, payload, options) {
    throwIfAborted(options?.signal, `Flow batchexecute ${rpcId}`);
    const atToken = getAtToken();
    if (!atToken) {
      throw new FlowDriverError(
        "AUTH_REQUIRED",
        "Flow XSRF token (WIZ_global_data.SNlM0e) is unavailable on this page.",
        { userAction: USER_ACTION_HINT }
      );
    }
    const request = buildBatchexecuteRequest({
      rpcId,
      payload,
      atToken,
      urlTemplate: pageState.batchexecuteUrlTemplate,
      buildLabel: getBuildLabel() ?? void 0,
      sourcePath: window.location.pathname || "/"
    });
    const url = new URL(request.url, window.location.origin).href;
    const combined = combineAbortSignals(options?.signal, options?.timeoutMs ?? 3e4);
    let response;
    try {
      response = await fetch(url, {
        method: "POST",
        credentials: "include",
        headers: {
          ...request.headers,
          ...options?.extraHeaders ?? {}
        },
        body: request.body,
        signal: combined.signal
      });
    } catch (err) {
      if (isAbortOrTimeoutError(err, combined.signal) || options?.signal?.aborted) {
        throw new FlowDriverError(
          "TIMEOUT",
          `Flow batchexecute ${rpcId} timed out or was cancelled: ${errorMessage(err)}`,
          { details: { rpcId } }
        );
      }
      throw new FlowDriverError("PROTOCOL_CHANGED", `Flow batchexecute request failed: ${errorMessage(err)}`, {
        userAction: USER_ACTION_HINT,
        details: { rpcId }
      });
    } finally {
      combined.cleanup();
    }
    if (response.status === 401 || response.status === 403) {
      throw new FlowDriverError("AUTH_REQUIRED", `Flow batchexecute ${rpcId} returned HTTP ${response.status}.`, {
        userAction: USER_ACTION_HINT
      });
    }
    const text = await response.text();
    if (!response.ok) {
      throw new FlowDriverError(
        "PROTOCOL_CHANGED",
        `Flow batchexecute ${rpcId} returned HTTP ${response.status}.`,
        { details: { rpcId, status: response.status } }
      );
    }
    const parsed = parseBatchexecuteResponse(text);
    const found = findBatchPayload(parsed, rpcId);
    const rpcError = findBatchRpcError(parsed, rpcId);
    pageState.lastBatch = {
      rpcId,
      status: response.status,
      payloadFound: found !== void 0 && found !== null,
      ...rpcError ? {
        rpcError: {
          grpcCode: rpcError.grpcCode ?? null,
          reasons: rpcError.reasons
        }
      } : {}
    };
    if ((found === null || found === void 0) && rpcError) {
      throw buildBatchRpcError(rpcId, rpcError);
    }
    if (found === void 0) {
      if (parsed.errors.length > 0) {
        throw new FlowDriverError("PROTOCOL_CHANGED", `Flow RPC ${rpcId} returned an error frame.`, {
          details: { rpcId, status: response.status, errorFrameCount: parsed.errors.length }
        });
      }
      return null;
    }
    return found;
  }
  function requireChannelSeed() {
    const seed = pageState.channelSeed;
    if (!seed || Object.keys(seed.httpHeaders).length === 0) {
      throw new FlowDriverError(
        "FLOW_TAB_NOT_READY",
        "No Flow creation-agent WebChannel headers observed yet on this tab.",
        {
          userAction: "Open a Flow project page (https://flow.google.com/project/...) and wait for it to finish loading \u2014 the page opens the channel on its own.",
          details: { observedChannelRequests: pageState.observedChannelRequests }
        }
      );
    }
    return seed;
  }
  async function postChannel(url, body, signal, timeoutMs = 45e3) {
    throwIfAborted(signal, "Flow WebChannel request");
    const attempts = [
      { contentType: "application/x-www-form-urlencoded;charset=utf-8", credentials: "include" },
      { contentType: "application/x-www-form-urlencoded", credentials: "include" },
      { contentType: "text/plain;charset=UTF-8", credentials: "include" }
    ];
    let lastError = null;
    let lastResult = null;
    for (let i = 0; i < attempts.length; i++) {
      throwIfAborted(signal, "Flow WebChannel request");
      const attempt = attempts[i];
      const combined = combineAbortSignals(signal, timeoutMs);
      try {
        const response = await fetch(url, {
          method: "POST",
          credentials: attempt.credentials,
          headers: { "content-type": attempt.contentType },
          body,
          signal: combined.signal
        });
        lastResult = { response, contentType: attempt.contentType, credentials: attempt.credentials };
        if ((response.status === 400 || response.status === 415) && i < attempts.length - 1) {
          lastError = new Error(`HTTP ${response.status}`);
          continue;
        }
        return lastResult;
      } catch (err) {
        if (isAbortOrTimeoutError(err, combined.signal) || signal?.aborted) {
          throw new FlowDriverError(
            "TIMEOUT",
            `Flow WebChannel request timed out or was cancelled: ${errorMessage(err)}`
          );
        }
        lastError = err;
      } finally {
        combined.cleanup();
      }
    }
    if (lastResult) return lastResult;
    throw new FlowDriverError(
      "PROTOCOL_CHANGED",
      `Flow WebChannel request failed: ${errorMessage(lastError)}`,
      { userAction: USER_ACTION_HINT }
    );
  }
  function extractControlFrameSessionId(text) {
    let found = null;
    const { frames } = parseWebChannelFrames(text, true);
    for (const frame of frames) {
      walkJson(frame, (node) => {
        if (Array.isArray(node) && node[0] === "c" && typeof node[1] === "string" && node[1]) {
          found = node[1];
          return false;
        }
        return void 0;
      });
      if (found) break;
    }
    return found;
  }
  function readDocumentCookie() {
    try {
      return typeof document.cookie === "string" ? document.cookie : "";
    } catch {
      return "";
    }
  }
  function sanitizeChannelDiagnostics(diag) {
    if (!diag) return null;
    return {
      createStatus: diag.createStatus,
      createContentType: diag.createContentType,
      hasGsessionId: diag.gsessionIdLength > 0,
      gsessionIdLength: diag.gsessionIdLength,
      ...diag.gsessionIdSource ? { gsessionIdSource: diag.gsessionIdSource } : {},
      hasSid: diag.sidLength > 0,
      sidLength: diag.sidLength,
      sidSource: diag.sidSource,
      rid: diag.rid,
      ...diag.authRefreshed !== void 0 ? { authRefreshed: diag.authRefreshed } : {},
      ...diag.authSchemes ? { authSchemes: diag.authSchemes } : {},
      ...diag.authTimestampAgeSec !== void 0 ? { authTimestampAgeSec: diag.authTimestampAgeSec } : {},
      ...diag.authHeaderLength !== void 0 ? { authHeaderLength: diag.authHeaderLength } : {},
      ...diag.serverTokenLength !== void 0 ? { serverTokenLength: diag.serverTokenLength } : {},
      ...diag.sendStatus !== void 0 ? { sendStatus: diag.sendStatus } : {},
      ...diag.sendContentType ? { sendContentType: diag.sendContentType } : {},
      ...diag.sendBodyLength !== void 0 ? { sendBodyLength: diag.sendBodyLength } : {}
    };
  }
  function summarizeLastBatch() {
    if (!pageState.lastBatch) return null;
    return {
      rpcId: pageState.lastBatch.rpcId,
      status: pageState.lastBatch.status,
      payloadFound: pageState.lastBatch.payloadFound,
      ...pageState.lastBatch.rpcError ? { rpcError: pageState.lastBatch.rpcError } : {}
    };
  }
  async function openFlowChannel(seed, signal) {
    throwIfAborted(signal, "Flow channel handshake");
    const httpHeaders = { ...seed.httpHeaders };
    const nowSec = Math.floor(Date.now() / 1e3);
    let authRefreshed = false;
    let authSchemes = [];
    let authTimestampSec = extractSapisidHashTimestamp(httpHeaders.Authorization);
    if (isSapisidAuthorization(httpHeaders.Authorization)) {
      try {
        const refreshed = await refreshSapisidAuthorization({
          cookieHeader: readDocumentCookie(),
          origin: window.location.origin,
          nowSec,
          existingAuthorization: httpHeaders.Authorization
        });
        if (refreshed.refreshed && refreshed.authorization) {
          httpHeaders.Authorization = refreshed.authorization;
          authRefreshed = true;
          authSchemes = refreshed.schemes;
        }
        authTimestampSec = refreshed.timestampSec;
      } catch {
      }
    }
    throwIfAborted(signal, "Flow channel handshake");
    const effectiveSeed = { ...seed, httpHeaders };
    const authTimestampAgeSec = authTimestampSec !== null ? Math.max(0, nowSec - authTimestampSec) : null;
    const authHeaderLength = httpHeaders.Authorization?.length ?? 0;
    const serverTokenLength = httpHeaders["X-Server-Token"]?.length ?? 0;
    const rid = 4e4 + Math.floor(Math.random() * 9e3);
    const url = buildFlowChannelCreateUrl(effectiveSeed, rid, randomZx());
    const { response, contentType } = await postChannel(url, FLOW_CHANNEL_CREATE_BODY, signal);
    const text = await response.text();
    const responseHeaders = {};
    response.headers.forEach((value, key) => {
      responseHeaders[key] = value;
    });
    const frameId = extractControlFrameSessionId(text);
    const headerSessionId = responseHeaders["x-http-session-id"] ?? responseHeaders["x-http-sessionid"] ?? null;
    const gsessionId = headerSessionId ?? frameId ?? parseWebChannelSessionId(text, responseHeaders) ?? null;
    const gsessionIdSource = headerSessionId ? "header" : frameId ? "control-frame" : "none";
    let sidSource = "random";
    let sid = makeSid();
    if (frameId && headerSessionId && frameId !== headerSessionId) {
      sid = frameId;
      sidSource = "control-frame";
    }
    pageState.lastChannel = {
      createStatus: response.status,
      createContentType: contentType,
      gsessionIdLength: gsessionId?.length ?? 0,
      gsessionIdSource,
      sidLength: sid.length,
      sidSource,
      rid,
      authRefreshed,
      authSchemes,
      authTimestampAgeSec,
      authHeaderLength,
      serverTokenLength
    };
    if (!response.ok) {
      throw new FlowDriverError(
        response.status === 401 || response.status === 403 ? "AUTH_REQUIRED" : "PROTOCOL_CHANGED",
        `Flow channel handshake failed (HTTP ${response.status}).`,
        {
          userAction: USER_ACTION_HINT,
          details: {
            status: response.status,
            lastChannel: sanitizeChannelDiagnostics(pageState.lastChannel)
          }
        }
      );
    }
    if (!gsessionId) {
      throw new FlowDriverError(
        "PROTOCOL_CHANGED",
        "Flow channel handshake did not return a gsessionid.",
        {
          details: {
            status: response.status,
            lastChannel: sanitizeChannelDiagnostics(pageState.lastChannel)
          }
        }
      );
    }
    return { seed: effectiveSeed, gsessionId, sid, rid: rid + 1 };
  }
  function findErrorFrames(frames) {
    const errors = [];
    for (const frame of frames) {
      const stack = [frame];
      while (stack.length > 0) {
        const node = stack.pop();
        if (Array.isArray(node)) {
          const head = node[0];
          if (head === "e" || head === "error" || head === "er") {
            errors.push(node);
            continue;
          }
          for (const child of node) stack.push(child);
        }
      }
    }
    return errors;
  }
  async function sendFlowChannelPayload(channel, payload, signal) {
    throwIfAborted(signal, "Flow creation-agent submit");
    const url = buildFlowChannelSendUrl(channel.seed, {
      gsessionId: channel.gsessionId,
      sid: channel.sid,
      rid: channel.rid++,
      zx: randomZx()
    });
    const body = buildFlowChannelSendBody(payload);
    const { response, contentType } = await postChannel(url, body, signal);
    const text = await response.text();
    const previous = pageState.lastChannel;
    pageState.lastChannel = {
      ...previous ?? {
        createStatus: 0,
        createContentType: "",
        gsessionIdLength: channel.gsessionId.length,
        sidLength: channel.sid.length,
        sidSource: "random",
        rid: channel.rid - 1
      },
      sendStatus: response.status,
      sendContentType: contentType,
      sendBodyLength: body.length
    };
    if (!response.ok) {
      throw new FlowDriverError(
        "PROTOCOL_CHANGED",
        `Flow creation-agent submit failed (HTTP ${response.status}).`,
        {
          details: {
            status: response.status,
            lastChannel: sanitizeChannelDiagnostics(pageState.lastChannel)
          }
        }
      );
    }
    const { frames } = parseWebChannelFrames(text, true);
    const errors = findErrorFrames(frames);
    if (errors.length > 0) {
      throw new FlowDriverError("PROTOCOL_CHANGED", "Flow creation-agent rejected the turn payload.", {
        details: {
          status: response.status,
          errorFrameCount: errors.length,
          lastChannel: sanitizeChannelDiagnostics(pageState.lastChannel)
        }
      });
    }
    return frames;
  }
  function maxFrameSequenceId(frames) {
    let maxId = 0;
    for (const frame of frames) {
      if (!Array.isArray(frame)) continue;
      for (const entry of frame) {
        if (Array.isArray(entry) && typeof entry[0] === "number" && Number.isInteger(entry[0]) && entry[0] > maxId) {
          maxId = entry[0];
        }
      }
    }
    return maxId;
  }
  async function pollFlowChannelStream(options) {
    let lastAid = 0;
    while (!options.signal.aborted && Date.now() < options.deadline) {
      const iterStartedAt = Date.now();
      let carry = "";
      let firstChunk = true;
      const url = buildFlowChannelPollUrl(options.channel.seed, {
        gsessionId: options.channel.gsessionId,
        sid: options.channel.sid,
        zx: randomZx(),
        aid: lastAid
      });
      const controller = new AbortController();
      const abort = () => controller.abort();
      options.signal.addEventListener("abort", abort, { once: true });
      const budget = Math.max(1e3, options.deadline - Date.now());
      const timer = window.setTimeout(abort, budget);
      let receivedBytes = 0;
      try {
        let response = null;
        try {
          response = await fetch(url, {
            method: "GET",
            credentials: "include",
            cache: "no-store",
            signal: controller.signal
          });
        } catch {
          pageState.poll.requests++;
          if (pageState.poll.statuses.length < 8) pageState.poll.statuses.push(0);
          if (options.signal.aborted) break;
          await sleep(1e3, options.signal).catch(() => {
          });
          continue;
        }
        pageState.poll.requests++;
        if (pageState.poll.statuses.length < 8) pageState.poll.statuses.push(response.status);
        if (!response.ok || !response.body) {
          if (options.signal.aborted) break;
          await sleep(1e3, options.signal).catch(() => {
          });
          continue;
        }
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          if (value && value.byteLength > 0) {
            receivedBytes += value.byteLength;
            carry += decoder.decode(value, { stream: true });
            const { frames, rest } = parseWebChannelFrames(carry, firstChunk);
            firstChunk = false;
            carry = rest;
            if (frames.length > 0) {
              const frameMaxAid = maxFrameSequenceId(frames);
              if (frameMaxAid > lastAid) lastAid = frameMaxAid;
              pageState.poll.frames += frames.length;
              options.onFrames(frames);
              if (options.signal.aborted) {
                void reader.cancel().catch(() => {
                });
                break;
              }
            }
          }
        }
      } catch {
      } finally {
        window.clearTimeout(timer);
        options.signal.removeEventListener("abort", abort);
      }
      if (!options.signal.aborted) {
        if (receivedBytes === 0) {
          await sleep(500, options.signal).catch(() => {
          });
        } else if (Date.now() - iterStartedAt < 50) {
          await sleep(50, options.signal).catch(() => {
          });
        }
      }
    }
  }
  function mediaArea(record) {
    return (record.width ?? 0) * (record.height ?? 0);
  }
  function mergeMediaRecord(base, incoming) {
    const bigger = mediaArea(incoming) > mediaArea(base) ? incoming : base;
    const mergedUrls = Array.from(
      /* @__PURE__ */ new Set([...bigger.urls ?? [], ...base.urls ?? [], ...incoming.urls ?? []])
    );
    const width = Math.max(base.width ?? 0, incoming.width ?? 0) || void 0;
    const height = Math.max(base.height ?? 0, incoming.height ?? 0) || void 0;
    const bytes = Math.max(base.bytes ?? 0, incoming.bytes ?? 0) || void 0;
    return {
      ...base,
      ...bigger,
      mediaId: base.mediaId || incoming.mediaId,
      ...base.projectId || incoming.projectId ? { projectId: base.projectId ?? incoming.projectId } : {},
      ...base.turnId || incoming.turnId ? { turnId: base.turnId ?? incoming.turnId } : {},
      ...bigger.mimeType || base.mimeType || incoming.mimeType ? { mimeType: bigger.mimeType ?? base.mimeType ?? incoming.mimeType } : {},
      ...width !== void 0 ? { width } : {},
      ...height !== void 0 ? { height } : {},
      ...bytes !== void 0 ? { bytes } : {},
      urls: mergedUrls,
      url: bigger.url ?? mergedUrls[0]
    };
  }
  function finalizeMediaRecordUrls(record) {
    const ranked = buildFlowDownloadCandidates(record);
    if (ranked.length === 0) return record;
    return {
      ...record,
      urls: ranked,
      url: ranked[0]
    };
  }
  async function enrichMediaRecord(record, signal) {
    if (!record.mediaId) return finalizeMediaRecordUrls(record);
    let best = record;
    let primaryReturnedUrl = false;
    try {
      const primary = await batchRpc(FLOW_RPC.getMedia, [record.mediaId], { signal });
      const others = collectMediaRecords(primary);
      const merge = others.find((r) => r.mediaId === record.mediaId) ?? others[0];
      if (merge) {
        best = mergeMediaRecord(best, merge);
        if (merge.urls.length > 0) primaryReturnedUrl = true;
      }
    } catch (err) {
      if (signal?.aborted) throw err;
    }
    if (!primaryReturnedUrl) {
      try {
        const fallback = await batchRpc(FLOW_RPC.getMedia, [record.mediaId, null, [1]], { signal });
        const others = collectMediaRecords(fallback);
        const merge = others.find((r) => r.mediaId === record.mediaId) ?? others[0];
        if (merge) {
          best = mergeMediaRecord(best, merge);
        }
      } catch (err) {
        if (signal?.aborted) throw err;
      }
    }
    return finalizeMediaRecordUrls(best);
  }
  async function mediaForCandidate(id, excludedIds, signal) {
    throwIfAborted(signal, "Flow media lookup");
    const byTurn = await batchRpc(FLOW_RPC.getMediaByTurn, [null, [id], [1]], { signal });
    let records = collectMediaRecords(byTurn).filter((r) => !excludedIds.has(r.mediaId));
    let alreadyEnrichedFromPrimary = false;
    if (records.length === 0) {
      try {
        const byMediaPrimary = await batchRpc(FLOW_RPC.getMedia, [id], { signal });
        records = collectMediaRecords(byMediaPrimary).filter((r) => !excludedIds.has(r.mediaId));
        if (records.length > 0) alreadyEnrichedFromPrimary = true;
      } catch (err) {
        if (signal?.aborted) throw err;
      }
    }
    if (records.length === 0) {
      const byMediaFallback = await batchRpc(FLOW_RPC.getMedia, [id, null, [1]], { signal });
      records = collectMediaRecords(byMediaFallback).filter((r) => !excludedIds.has(r.mediaId));
    }
    const enriched = [];
    for (const record of records) {
      throwIfAborted(signal, "Flow media lookup");
      if (alreadyEnrichedFromPrimary && record.urls.some((u) => u.startsWith("https://flow-content.google/"))) {
        enriched.push(finalizeMediaRecordUrls(record));
      } else {
        enriched.push(await enrichMediaRecord(record, signal));
      }
    }
    return enriched.filter((r) => !excludedIds.has(r.mediaId));
  }
  async function uploadRef(params, signal) {
    throwIfAborted(signal, "Flow reference upload");
    if (!params.projectId) {
      throw new FlowDriverError("INVALID_ARGS", "uploadRef requires a projectId.");
    }
    if (!params.base64Data) {
      throw new FlowDriverError("INVALID_ARGS", "uploadRef requires non-empty base64Data.");
    }
    if (!params.mimeType) {
      throw new FlowDriverError("INVALID_ARGS", "uploadRef requires a mimeType.");
    }
    const payload = buildUploadRefPayload({
      projectId: params.projectId,
      base64Data: params.base64Data,
      mimeType: params.mimeType,
      filename: params.filename?.trim() || "reference.png",
      uuid1: newUuid(),
      uuid2: newUuid()
    });
    const response = await batchRpc(FLOW_RPC.uploadRef, payload, { timeoutMs: 6e4, signal });
    const parsed = parseUploadRefResult(response);
    if (!parsed || !parsed.mediaId) {
      throw new FlowDriverError(
        "PROTOCOL_CHANGED",
        "Flow reference upload (maseQ) did not return a mediaId.",
        { details: { lastBatch: summarizeLastBatch() } }
      );
    }
    return parsed;
  }
  async function setImageDefaults(params, signal) {
    throwIfAborted(signal, "Flow setImageDefaults");
    if (!params.projectId) {
      throw new FlowDriverError("INVALID_ARGS", "setImageDefaults requires a projectId.");
    }
    const aspectEnum = typeof params.aspectRatio === "number" ? Object.values(FLOW_ASPECT_RATIO_ENUM).includes(params.aspectRatio) ? params.aspectRatio : null : resolveFlowAspectRatioEnum(String(params.aspectRatio ?? ""));
    if (aspectEnum === null) {
      throw new FlowDriverError(
        "INVALID_ARGS",
        `Unsupported Flow aspect ratio "${String(params.aspectRatio)}". Supported values: ${Object.keys(FLOW_ASPECT_RATIO_ENUM).join(", ")}.`
      );
    }
    const count = typeof params.count === "number" && Number.isInteger(params.count) && params.count >= 1 ? params.count : 1;
    const modelKey = typeof params.modelKey === "string" && params.modelKey.trim().length > 0 ? params.modelKey.trim() : FLOW_DEFAULT_IMAGE_MODEL_KEY;
    const payload = buildSetImageDefaultsPayload({
      projectId: params.projectId,
      aspectRatio: aspectEnum,
      count,
      modelKey,
      ...typeof params.thinkingEnum === "number" ? { thinkingEnum: params.thinkingEnum } : {}
    });
    await batchRpc(FLOW_RPC.setImageDefaults, payload, { signal });
    return {
      projectId: params.projectId.replace(/^projects\//, ""),
      aspectRatioEnum: aspectEnum,
      count,
      modelKey
    };
  }
  async function upscaleImage(params, signal) {
    throwIfAborted(signal, "Flow upscale");
    if (!params.mediaId) {
      throw new FlowDriverError("INVALID_ARGS", "upscaleImage requires a mediaId.");
    }
    if (!params.projectId) {
      throw new FlowDriverError("INVALID_ARGS", "upscaleImage requires a projectId.");
    }
    let normalizedRes;
    try {
      normalizedRes = normalizeImageResolution(params.resolution);
    } catch (err) {
      throw new FlowDriverError("INVALID_ARGS", errorMessage(err));
    }
    if (normalizedRes !== "4k" && normalizedRes !== "8k") {
      throw new FlowDriverError(
        "INVALID_ARGS",
        `upscaleImage only supports "4k" or "8k" (got "${params.resolution}").`
      );
    }
    const resolution = normalizedRes;
    const tier = FLOW_UPSCALE_TIER_ENUM[resolution];
    const startedAt = Date.now();
    const timeoutMs = Math.min(6e5, Math.max(5e3, params.timeoutMs ?? 18e4));
    const pollIntervalMs = Math.min(
      15e3,
      Math.max(20, typeof params.pollIntervalMs === "number" ? params.pollIntervalMs : 3e3)
    );
    const deadline = startedAt + timeoutMs;
    const recaptchaActionUsed = FLOW_UPSCALE_RECAPTCHA_ACTION;
    const augmentUpscaleError = (err, extra) => {
      if (err instanceof FlowDriverError) {
        return new FlowDriverError(err.code, err.message, {
          ...err.userAction ? { userAction: err.userAction } : {},
          details: {
            ...err.details ?? {},
            recaptchaActionUsed,
            sourceMediaId: params.mediaId,
            resolution,
            ...extra ?? {}
          }
        });
      }
      return new FlowDriverError("INTERNAL_ERROR", errorMessage(err), {
        details: {
          recaptchaActionUsed,
          sourceMediaId: params.mediaId,
          resolution,
          ...extra ?? {}
        }
      });
    };
    let recaptcha;
    try {
      recaptcha = await mintRecaptchaToken({ action: recaptchaActionUsed, signal });
    } catch (err) {
      throw augmentUpscaleError(err);
    }
    throwIfAborted(signal, "Flow upscale");
    const submitPayload = buildUpscalePayload({
      mediaId: params.mediaId,
      projectId: params.projectId,
      tier,
      recaptchaToken: recaptcha.token
    });
    let submitRes;
    try {
      submitRes = await batchRpc(FLOW_RPC.upscaleImage, submitPayload, {
        timeoutMs: 45e3,
        signal,
        extraHeaders: { ...FLOW_UPSCALE_EXTRA_HEADERS }
      });
    } catch (err) {
      throw augmentUpscaleError(err);
    }
    const upscaledMediaId = parseUpscaleSubmitMediaId(submitRes);
    if (!upscaledMediaId) {
      throw new FlowDriverError(
        "PROTOCOL_CHANGED",
        `Flow ${resolution.toUpperCase()} upscale submit (LcEY2c) did not return an upscaled mediaId.`,
        {
          details: {
            recaptchaActionUsed,
            sourceMediaId: params.mediaId,
            resolution,
            lastBatch: summarizeLastBatch()
          }
        }
      );
    }
    let lastStatus = null;
    let lastStatusCode = null;
    let polls = 0;
    while (Date.now() < deadline) {
      throwIfAborted(signal, `Flow ${resolution.toUpperCase()} upscale`);
      polls++;
      let pollRes;
      try {
        pollRes = await batchRpc(FLOW_RPC.pollUpscale, [[upscaledMediaId], null, null, [1]], {
          timeoutMs: Math.min(3e4, Math.max(5e3, deadline - Date.now())),
          signal
        });
      } catch (err) {
        if (signal?.aborted) {
          throw augmentUpscaleError(err, { upscaledMediaId, polls });
        }
        if (err instanceof FlowDriverError && (err.code === "AUTH_REQUIRED" || err.code === "CAPTCHA_REQUIRED" || err.code === "QUOTA_EXCEEDED")) {
          throw augmentUpscaleError(err, { upscaledMediaId, polls });
        }
        await sleep(Math.min(pollIntervalMs, Math.max(50, deadline - Date.now())), signal);
        continue;
      }
      const parsed = parseUpscalePollResult(pollRes, upscaledMediaId);
      lastStatus = parsed.status;
      lastStatusCode = parsed.statusCode ?? null;
      if (parsed.status === "failed") {
        throw new FlowDriverError(
          "PROTOCOL_CHANGED",
          `Flow ${resolution.toUpperCase()} upscale failed (statusCode=${parsed.statusCode ?? "unknown"})${parsed.errorMessage ? `: ${parsed.errorMessage}` : "."}`,
          {
            details: {
              recaptchaActionUsed,
              sourceMediaId: params.mediaId,
              upscaledMediaId,
              resolution,
              statusCode: parsed.statusCode ?? null,
              errorMessage: parsed.errorMessage ?? null,
              polls
            }
          }
        );
      }
      if (parsed.status === "completed") {
        const baseRecord = parsed.record ?? {
          mediaId: upscaledMediaId,
          projectId: params.projectId.replace(/^projects\//, ""),
          urls: []
        };
        const enriched = await enrichMediaRecord(baseRecord, signal);
        if (enriched.urls.length > 0) {
          return {
            sourceMediaId: params.mediaId,
            upscaledMediaId,
            resolution,
            record: enriched,
            elapsedMs: Date.now() - startedAt
          };
        }
      }
      const remaining = deadline - Date.now();
      if (remaining <= 0) break;
      await sleep(Math.min(pollIntervalMs, remaining), signal);
    }
    throw new FlowDriverError(
      "TIMEOUT",
      `Flow ${resolution.toUpperCase()} upscale did not complete within ${Math.round(timeoutMs / 1e3)}s.`,
      {
        userAction: "Retry with a longer --timeout or check the Flow tab for the upscale job status.",
        details: {
          recaptchaActionUsed,
          sourceMediaId: params.mediaId,
          upscaledMediaId,
          resolution,
          lastStatus,
          lastStatusCode,
          polls
        }
      }
    );
  }
  function isNoopOnlyFrame(frame) {
    if (!Array.isArray(frame) || frame.length === 0) return true;
    return frame.every((entry) => {
      if (!Array.isArray(entry) || entry.length < 2) return false;
      const payload = entry[1];
      if (payload === "noop") return true;
      return Array.isArray(payload) && payload.length === 1 && payload[0] === "noop";
    });
  }
  function isTransportControlFrame(frame) {
    if (isNoopOnlyFrame(frame)) return true;
    if (!Array.isArray(frame)) return false;
    return frame.every((entry) => {
      if (!Array.isArray(entry) || entry.length < 2) return true;
      const payload = entry[1];
      if (payload === "noop" || payload === "stop" || payload === "close") return true;
      if (Array.isArray(payload) && payload.length >= 1) {
        const tag = payload[0];
        if (tag === "noop" || tag === "c" || tag === "stop" || tag === "close") return true;
      }
      return false;
    });
  }
  function summarizeFrameKind(frame) {
    if (!Array.isArray(frame) || frame.length === 0) return "empty";
    const first = frame[0];
    if (!Array.isArray(first) || first.length < 2) return `len:${frame.length}`;
    const payload = first[1];
    if (typeof payload === "string") return payload.slice(0, 16);
    if (Array.isArray(payload)) {
      const head = payload[0];
      if (typeof head === "string") return `${head.slice(0, 16)}[${payload.length}]`;
      return `arr[${payload.length}]`;
    }
    return typeof payload;
  }
  async function submitCreationTurn(params, signal) {
    throwIfAborted(signal, "Flow submitTurn");
    if (!params.prompt || typeof params.prompt !== "string") {
      throw new FlowDriverError("INVALID_ARGS", "submitTurn requires a non-empty prompt.");
    }
    if (!params.projectId) {
      throw new FlowDriverError("INVALID_ARGS", "submitTurn requires a projectId.");
    }
    const timeoutMs = Math.min(6e5, Math.max(5e3, params.timeoutMs ?? 18e4));
    const noopTimeoutMs = Math.min(
      timeoutMs,
      Math.max(100, typeof params.noopTimeoutMs === "number" ? params.noopTimeoutMs : 15e3)
    );
    const startedAt = Date.now();
    const deadline = startedAt + timeoutMs;
    const seed = requireChannelSeed();
    const chatId = params.chatId ?? newUuid();
    const refMediaIds = (params.refMediaIds ?? []).filter(
      (id) => typeof id === "string" && id.length > 0
    );
    const excludedIds = /* @__PURE__ */ new Set([
      ...refMediaIds,
      ...(params.excludedMediaIds ?? []).filter(
        (id) => typeof id === "string" && id.length > 0
      )
    ]);
    const recaptcha = await mintRecaptchaToken({
      action: pageState.recaptchaHint?.action ?? FLOW_CHAT_RECAPTCHA_ACTION,
      signal
    });
    throwIfAborted(signal, "Flow submitTurn");
    const payload = buildCreationAgentPayload({
      prompt: params.prompt,
      projectId: params.projectId,
      chatId,
      recaptchaToken: recaptcha.token,
      ...refMediaIds.length > 0 ? { refMediaIds } : {}
    });
    pageState.poll = {
      requests: 0,
      statuses: [],
      frames: 0,
      noopFrames: 0,
      nonNoopFrames: 0,
      creationFrames: 0,
      frameKinds: []
    };
    const channel = await openFlowChannel(seed, signal);
    const mediaFromFrames = [];
    const candidates = [];
    const seen = /* @__PURE__ */ new Set([chatId, ...excludedIds]);
    let noopFramesCount = 0;
    let nonNoopFramesCount = 0;
    let creationFramesCount = 0;
    const collect = (frames, source) => {
      for (const frame of frames) {
        if (source === "poll") {
          if (pageState.poll.frameKinds.length < 12) {
            pageState.poll.frameKinds.push(summarizeFrameKind(frame));
          }
          if (isNoopOnlyFrame(frame)) {
            noopFramesCount++;
            pageState.poll.noopFrames++;
          } else {
            nonNoopFramesCount++;
            pageState.poll.nonNoopFrames++;
            if (!isTransportControlFrame(frame)) {
              creationFramesCount++;
              pageState.poll.creationFrames++;
            }
          }
        }
        const direct = collectMediaRecords(frame).filter((r) => !excludedIds.has(r.mediaId));
        if (direct.length > 0) mediaFromFrames.push(...direct);
        for (const id of collectUuids(frame)) {
          if (!seen.has(id)) {
            seen.add(id);
            candidates.push(id);
          }
        }
      }
    };
    const abort = new AbortController();
    const onCallerAbort = () => abort.abort(signal?.reason ?? "Cancelled");
    if (signal) {
      if (signal.aborted) {
        abort.abort(signal.reason ?? "Cancelled");
      } else {
        signal.addEventListener("abort", onCallerAbort, { once: true });
      }
    }
    const pollPromise = pollFlowChannelStream({
      channel,
      deadline,
      signal: abort.signal,
      onFrames: (frames) => collect(frames, "poll")
    }).catch(() => {
    });
    let resolved = [];
    let candidatesTried = 0;
    let stalledNoopOnly = false;
    let lookupStartedAt = Date.now();
    const nextAttemptAt = /* @__PURE__ */ new Map();
    try {
      const ackFrames = await sendFlowChannelPayload(channel, payload, signal);
      collect(ackFrames, "ack");
      lookupStartedAt = Date.now();
      while (Date.now() < deadline) {
        throwIfAborted(signal, "Flow submitTurn");
        if (mediaFromFrames.length > 0) {
          const enrichedDirect = [];
          for (const record of mediaFromFrames) {
            throwIfAborted(signal, "Flow submitTurn");
            if (excludedIds.has(record.mediaId)) continue;
            const enrichScoped = combineAbortSignals(signal, Math.min(20e3, Math.max(1500, deadline - Date.now())));
            try {
              enrichedDirect.push(await enrichMediaRecord(record, enrichScoped.signal));
            } catch (err) {
              if (signal?.aborted) throw err;
              enrichedDirect.push(finalizeMediaRecordUrls(record));
            } finally {
              enrichScoped.cleanup();
            }
          }
          const usableDirect = enrichedDirect.filter(
            (record) => Boolean(record.url) && !excludedIds.has(record.mediaId)
          );
          if (usableDirect.length > 0) {
            resolved = usableDirect;
            break;
          }
        }
        const now = Date.now();
        const elapsedSinceLookup = now - lookupStartedAt;
        const staleNoCreation =
          elapsedSinceLookup >= noopTimeoutMs &&
          candidates.length === 0 &&
          mediaFromFrames.length === 0 &&
          noopFramesCount > 0 &&
          creationFramesCount === 0;
        const staleSingleFrameNoCandidates =
          elapsedSinceLookup >= Math.max(noopTimeoutMs, 22e3) &&
          candidates.length === 0 &&
          mediaFromFrames.length === 0 &&
          noopFramesCount >= 2 &&
          creationFramesCount <= 1;
        if (staleNoCreation || staleSingleFrameNoCandidates) {
          stalledNoopOnly = true;
          break;
        }
        const retryIntervalMs = elapsedSinceLookup < 4e4 ? 4e3 : 8e3;
        for (const candidate of candidates.slice(-6)) {
          throwIfAborted(signal, "Flow submitTurn");
          if (Date.now() >= deadline) break;
          if (excludedIds.has(candidate)) continue;
          if ((nextAttemptAt.get(candidate) ?? 0) > now) continue;
          nextAttemptAt.set(candidate, now + retryIntervalMs);
          candidatesTried++;
          const candScoped = combineAbortSignals(signal, Math.min(20e3, Math.max(1500, deadline - Date.now())));
          try {
            const records = await mediaForCandidate(candidate, excludedIds, candScoped.signal);
            const usable = records.filter(
              (record) => Boolean(record.url) && !excludedIds.has(record.mediaId)
            );
            if (usable.length > 0) {
              resolved = usable;
              break;
            }
          } catch (err) {
            if (signal?.aborted) throw err;
          } finally {
            candScoped.cleanup();
          }
        }
        if (resolved.length > 0) break;
        await sleep(Math.min(2e3, Math.max(100, deadline - Date.now())), signal);
      }
    } finally {
      signal?.removeEventListener("abort", onCallerAbort);
      abort.abort();
      await Promise.race([pollPromise, sleep(1e3).catch(() => {
      })]);
    }
    throwIfAborted(signal, "Flow submitTurn");
    if (stalledNoopOnly) {
      pageState.channelSeed = null;
      pageState.seedSource = null;
      try {
        window.postMessage({ channel: BRIDGE_CHANNEL, type: "flow_channel_seed_invalidated" }, window.location.origin);
      } catch {
      }
      throw new FlowDriverError(
        "AUTH_REQUIRED",
        `Flow WebChannel returned only keepalive/control frames without generation candidates (${noopFramesCount} noop, ${creationFramesCount} creation, 0 candidates) for ${Math.round((Date.now() - lookupStartedAt) / 1e3)}s.`,
        {
          userAction: "Flow WebChannel credentials (X-Server-Token or page session) appear expired. Reload the https://flow.google.com/ project tab and submit one manual generation to refresh the channel credentials, then retry.",
          details: {
            chatId,
            noopFrames: noopFramesCount,
            nonNoopFrames: nonNoopFramesCount,
            creationFrames: creationFramesCount,
            candidatesTried,
            poll: { ...pageState.poll },
            lastChannel: sanitizeChannelDiagnostics(pageState.lastChannel)
          }
        }
      );
    }
    if (resolved.length === 0) {
      throw new FlowDriverError(
        "TIMEOUT",
        `Flow accepted the prompt but no media appeared within ${Math.round(timeoutMs / 1e3)}s.`,
        {
          userAction: "Check the Flow tab: the creation agent may have replied with a clarifying question instead of generating, or the prompt needs to be more explicit.",
          details: {
            chatId,
            candidates,
            candidatesTried,
            mediaFromFrames: mediaFromFrames.length,
            poll: { ...pageState.poll },
            lastBatch: summarizeLastBatch(),
            lastChannel: sanitizeChannelDiagnostics(pageState.lastChannel)
          }
        }
      );
    }
    return {
      chatId,
      gsessionId: channel.gsessionId,
      media: resolved,
      recaptcha: { siteKey: recaptcha.siteKey, action: recaptcha.action ?? null },
      candidatesTried,
      elapsedMs: Date.now() - startedAt
    };
  }
  async function pingAgentChannel(params, signal) {
    throwIfAborted(signal, "Flow pingAgentChannel");
    const prompt = typeof params.prompt === "string" && params.prompt.trim().length > 0 ? params.prompt.trim() : "hi";
    if (!params.projectId) {
      throw new FlowDriverError("INVALID_ARGS", "pingAgentChannel requires a projectId.");
    }
    const timeoutMs = Math.min(6e4, Math.max(5e3, params.timeoutMs ?? 22e3));
    const noopTimeoutMs = Math.min(
      timeoutMs,
      Math.max(3e3, typeof params.noopTimeoutMs === "number" ? params.noopTimeoutMs : 12e3)
    );
    const startedAt = Date.now();
    const deadline = startedAt + timeoutMs;
    const seed = requireChannelSeed();
    const chatId = typeof params.chatId === "string" && params.chatId.trim().length > 0 ? params.chatId.trim() : newUuid();
    const requestedAction =
      typeof params.action === "string" && params.action.trim().length > 0
        ? params.action.trim()
        : pageState.recaptchaHint?.action ?? FLOW_CHAT_RECAPTCHA_ACTION;
    const recaptcha = await mintRecaptchaToken({ action: requestedAction, signal });
    throwIfAborted(signal, "Flow pingAgentChannel");
    const payload = buildCreationAgentPayload({
      prompt,
      projectId: params.projectId,
      chatId,
      recaptchaToken: recaptcha.token
    });
    pageState.poll = {
      requests: 0,
      statuses: [],
      frames: 0,
      noopFrames: 0,
      nonNoopFrames: 0,
      creationFrames: 0,
      frameKinds: []
    };
    const channel = await openFlowChannel(seed, signal);
    let noopFramesCount = 0;
    let nonNoopFramesCount = 0;
    let creationFramesCount = 0;
    let replied = false;
    let firstReplyAt = 0;
    let serverErrorText = null;
    const replyTextParts = [];
    const seenReplyParts = /* @__PURE__ */ new Set();
    const SERVER_ERROR_TEXT_RE =
      /reCAPTCHA evaluation failed|PUBLIC_ERROR_|UNAUTHENTICATED|PERMISSION_DENIED|FAILED_PRECONDITION|RESOURCE_EXHAUSTED|QUOTA_EXCEEDED/i;
    const extractReplyTexts = (frame) => {
      walkJson(frame, (node) => {
        if (typeof node !== "string") return void 0;
        const t = node.replace(/\s+/g, " ").trim();
        if (t.length < 2 || t.length > 400) return void 0;
        if (SERVER_ERROR_TEXT_RE.test(t) && !serverErrorText) {
          serverErrorText = t.slice(0, 180);
        }
        if (isUuidLike(t) || URL_RE.test(t) || t.startsWith("projects/") || t.startsWith("models/")) return void 0;
        if (/^[A-Za-z0-9_./:-]{24,}$/.test(t) && !/\s/.test(t)) return void 0;
        if (t === prompt || t === "noop" || t === "stop" || t === "close") return void 0;
        if (!/[A-Za-z\u4e00-\u9fff]/.test(t)) return void 0;
        if (!seenReplyParts.has(t)) {
          seenReplyParts.add(t);
          replyTextParts.push(t);
        }
        return void 0;
      });
    };
    const abort = new AbortController();
    const onCallerAbort = () => abort.abort(signal?.reason ?? "Cancelled");
    if (signal) {
      if (signal.aborted) {
        abort.abort(signal.reason ?? "Cancelled");
      } else {
        signal.addEventListener("abort", onCallerAbort, { once: true });
      }
    }
    const collect = (frames, source) => {
      for (const frame of frames) {
        if (source === "poll") {
          if (pageState.poll.frameKinds.length < 12) {
            pageState.poll.frameKinds.push(summarizeFrameKind(frame));
          }
          if (isNoopOnlyFrame(frame)) {
            noopFramesCount++;
            pageState.poll.noopFrames++;
          } else {
            nonNoopFramesCount++;
            pageState.poll.nonNoopFrames++;
            if (!isTransportControlFrame(frame)) {
              creationFramesCount++;
              pageState.poll.creationFrames++;
              extractReplyTexts(frame);
              if (serverErrorText) {
                abort.abort("server_error");
                return;
              }
              if (!replied) {
                replied = true;
                firstReplyAt = Date.now();
              }
              if (replyTextParts.join(" ").length >= 40) {
                abort.abort("replied");
              }
            }
          }
        } else if (!isTransportControlFrame(frame)) {
          creationFramesCount++;
          extractReplyTexts(frame);
          if (serverErrorText) {
            abort.abort("server_error");
            return;
          }
          if (!replied) {
            replied = true;
            firstReplyAt = Date.now();
          }
        }
      }
    };
    const pollPromise = pollFlowChannelStream({
      channel,
      deadline,
      signal: abort.signal,
      onFrames: (frames) => collect(frames, "poll")
    }).catch(() => {
    });
    let stalledNoopOnly = false;
    let lookupStartedAt = Date.now();
    try {
      const ackFrames = await sendFlowChannelPayload(channel, payload, signal);
      collect(ackFrames, "ack");
      lookupStartedAt = Date.now();
      while (Date.now() < deadline) {
        throwIfAborted(signal, "Flow pingAgentChannel");
        if (serverErrorText) break;
        if (replied) {
          const previewLen = replyTextParts.join(" ").length;
          if (previewLen >= 40 || Date.now() - firstReplyAt >= 1800) {
            abort.abort("replied");
            break;
          }
        }
        const elapsedSinceLookup = Date.now() - lookupStartedAt;
        if (!replied && elapsedSinceLookup >= noopTimeoutMs && noopFramesCount > 0 && creationFramesCount === 0) {
          stalledNoopOnly = true;
          break;
        }
        await sleep(Math.min(250, Math.max(50, deadline - Date.now())), signal);
      }
    } finally {
      signal?.removeEventListener("abort", onCallerAbort);
      abort.abort();
      await Promise.race([pollPromise, sleep(1e3).catch(() => {
      })]);
    }
    throwIfAborted(signal, "Flow pingAgentChannel");
    if (serverErrorText) {
      const isCaptcha = /recaptcha|captcha|unusual_activity/i.test(serverErrorText);
      const isAuth = /unauthenticated|permission_denied/i.test(serverErrorText);
      const isQuota = /quota|resource_exhausted/i.test(serverErrorText);
      const code = isCaptcha
        ? "CAPTCHA_REQUIRED"
        : isAuth
          ? "AUTH_REQUIRED"
          : isQuota
            ? "QUOTA_EXCEEDED"
            : "PROTOCOL_CHANGED";
      throw new FlowDriverError(
        code,
        `Flow Agent 拒绝了 API 保活请求：${serverErrorText}`,
        {
          details: {
            chatId,
            serverMessage: serverErrorText,
            recaptchaActionUsed: recaptcha.action ?? null,
            seenRecaptchaActions: [...pageState.seenRecaptchaActions],
            creationFrames: creationFramesCount,
            noopFrames: noopFramesCount,
            poll: { ...pageState.poll },
            lastChannel: sanitizeChannelDiagnostics(pageState.lastChannel)
          }
        }
      );
    }
    if (replied) {
      const replyPreview = replyTextParts.join(" ").replace(/\s+/g, " ").trim().slice(0, 120) || null;
      return {
        ok: true,
        method: "api",
        chatId,
        gsessionId: channel.gsessionId,
        recaptchaActionUsed: recaptcha.action ?? null,
        creationFrames: creationFramesCount,
        noopFrames: noopFramesCount,
        nonNoopFrames: nonNoopFramesCount,
        replyPreview,
        elapsedMs: Date.now() - startedAt
      };
    }
    if (stalledNoopOnly) {
      pageState.channelSeed = null;
      pageState.seedSource = null;
      try {
        window.postMessage({ channel: BRIDGE_CHANNEL, type: "flow_channel_seed_invalidated" }, window.location.origin);
      } catch {
      }
      throw new FlowDriverError(
        "AUTH_REQUIRED",
        `Flow WebChannel keepalive ping returned only noop frames (${noopFramesCount} noop, 0 creation) for ${Math.round((Date.now() - lookupStartedAt) / 1e3)}s; X-Server-Token appears expired.`,
        {
          details: {
            chatId,
            staleChannel: true,
            noopFrames: noopFramesCount,
            nonNoopFrames: nonNoopFramesCount,
            creationFrames: creationFramesCount,
            poll: { ...pageState.poll },
            lastChannel: sanitizeChannelDiagnostics(pageState.lastChannel)
          }
        }
      );
    }
    throw new FlowDriverError(
      "TIMEOUT",
      `Flow Agent did not reply to keepalive "${prompt}" within ${Math.round(timeoutMs / 1e3)}s.`,
      {
        details: {
          chatId,
          noopFrames: noopFramesCount,
          nonNoopFrames: nonNoopFramesCount,
          creationFrames: creationFramesCount,
          poll: { ...pageState.poll },
          lastChannel: sanitizeChannelDiagnostics(pageState.lastChannel)
        }
      }
    );
  }
  async function listProjects(signal) {
    const payload = await batchRpc(
      FLOW_RPC.listProjects,
      ["projects/*", 21, null, 3, null, null, [1]],
      { signal }
    );
    return collectProjects(payload);
  }
  async function ensureProject(params, signal) {
    const title = params.title;
    const existing = await listProjects(signal);
    const hit = existing.find((project) => project.title === title);
    if (hit) return { ...hit, created: false };
    const created = await batchRpc(
      FLOW_RPC.createProject,
      ["projects/*", [null, [title]], [null, 22]],
      { signal }
    );
    const createdList = collectProjects(created);
    if (createdList.length > 0 && createdList[0]) {
      return { ...createdList[0], created: true };
    }
    const after = await listProjects(signal);
    const again = after.find((project) => project.title === title);
    if (again) return { ...again, created: true };
    throw new FlowDriverError("PROTOCOL_CHANGED", `Flow project "${title}" could not be resolved or created.`, {
      details: { projectsSeen: after.length }
    });
  }
  function probe() {
    const seed = pageState.channelSeed;
    const recaptcha = window.grecaptcha;
    return {
      url: sanitizeUrl(window.location.href).url,
      isFlowPage: isFlowPage(),
      hasChannelSeed: Boolean(seed && Object.keys(seed.httpHeaders).length > 0),
      seedSource: pageState.seedSource,
      channelHeaderNames: seed ? Object.keys(seed.httpHeaders) : [],
      channelHeaderLengths: seed ? Object.fromEntries(
        Object.entries(seed.httpHeaders).map(([name, value]) => [name, value.length])
      ) : {},
      observedChannelRequests: pageState.observedChannelRequests,
      observedBatchexecuteRequests: pageState.observedBatchexecuteRequests,
      hasBatchexecuteTemplate: Boolean(pageState.batchexecuteUrlTemplate),
      hasAtToken: Boolean(getAtToken()),
      atTokenSource: (() => {
        try {
          const wiz = window.WIZ_global_data;
          if (typeof wiz?.SNlM0e === "string") return "WIZ_global_data";
        } catch {
        }
        if (pageState.harvestedAtToken) return "observed_request";
        return extractAtTokenFromPageSource(pageSource()) ? "page_source" : null;
      })(),
      buildLabel: getBuildLabel(),
      lastBatch: summarizeLastBatch(),
      lastChannel: sanitizeChannelDiagnostics(pageState.lastChannel),
      poll: { ...pageState.poll },
      grecaptcha: {
        available: Boolean(recaptcha),
        enterprise: Boolean(recaptcha?.enterprise),
        executeAvailable: typeof (recaptcha?.enterprise ?? recaptcha)?.execute === "function",
        siteKey: pageState.recaptchaHint?.siteKey ?? findRecaptchaSiteKeyInDom(),
        action: pageState.recaptchaHint?.action ?? null,
        seenRecaptchaActions: [...pageState.seenRecaptchaActions],
        wrapped: Boolean(
          recaptcha?.enterprise?.execute?.__wabWrapped ?? recaptcha?.execute?.__wabWrapped
        )
      }
    };
  }
  function describeError(err) {
    if (err instanceof FlowDriverError) {
      return {
        code: err.code,
        message: err.message,
        ...err.userAction ? { userAction: err.userAction } : {},
        ...err.details ? { details: sanitizeErrorDetails(err.details) } : {}
      };
    }
    return { code: "INTERNAL_ERROR", message: errorMessage(err) };
  }
  function queryAllDeep(root, selector) {
    const out = [];
    const seen = /* @__PURE__ */ new Set();
    const visit = (node) => {
      if (!node || typeof node.querySelectorAll !== "function") return;
      try {
        for (const el of node.querySelectorAll(selector)) {
          if (!seen.has(el)) {
            seen.add(el);
            out.push(el);
          }
        }
        for (const el of node.querySelectorAll("*")) {
          if (el.shadowRoot) visit(el.shadowRoot);
        }
      } catch {
      }
    };
    visit(root);
    return out;
  }
  function isVisibleElement(el) {
    if (!el || !(el instanceof HTMLElement)) return false;
    const style = window.getComputedStyle(el);
    if (style.display === "none" || style.visibility === "hidden" || Number(style.opacity) === 0) return false;
    const rect = el.getBoundingClientRect();
    return rect.width >= 16 && rect.height >= 16;
  }
  function isButtonDisabled(btn) {
    if (!btn) return true;
    if (btn.disabled === true || btn.hasAttribute("disabled")) return true;
    if (btn.getAttribute("aria-disabled") === "true" || btn.getAttribute("data-disabled") === "true") return true;
    try {
      const style = window.getComputedStyle(btn);
      if (style.pointerEvents === "none") return true;
    } catch {
    }
    return false;
  }
  function rectEdgeDistance(a, b) {
    const dx = Math.max(0, a.left - b.right, b.left - a.right);
    const dy = Math.max(0, a.top - b.bottom, b.top - a.bottom);
    return Math.hypot(dx, dy);
  }
  function getParentAcrossShadow(el) {
    if (!el) return null;
    if (el.parentElement) return el.parentElement;
    const root = el.getRootNode?.();
    if (root && root instanceof ShadowRoot && root.host instanceof HTMLElement) {
      return root.host;
    }
    return null;
  }
  function findComposerRoots(inputEl) {
    const inputRect = inputEl.getBoundingClientRect();
    const roots = [];
    const form = inputEl.closest?.("form");
    if (form) roots.push(form);
    let cur = getParentAcrossShadow(inputEl);
    let depth = 0;
    while (cur && cur !== document.body && cur !== document.documentElement && depth < 10) {
      const rect = cur.getBoundingClientRect();
      if (
        rect.width >= Math.max(120, inputRect.width - 10) &&
        rect.height <= Math.max(inputRect.height + 240, window.innerHeight * 0.78) &&
        rect.height >= inputRect.height
      ) {
        const btns = queryAllDeep(cur, 'button, [role="button"], input[type="submit"]').filter((b) => isVisibleElement(b));
        if (btns.length >= 1) {
          if (!roots.includes(cur)) roots.push(cur);
          if (btns.length >= 2 && roots.length >= 2) break;
        }
      }
      cur = getParentAcrossShadow(cur);
      depth++;
    }
    return roots.length > 0 ? roots : [document.body];
  }
  function findFlowPromptInput() {
    const selector = 'textarea:not([disabled]):not([readonly]), [contenteditable="true"], [role="textbox"]';
    const candidates = [];
    for (const el of queryAllDeep(document, selector)) {
      if (!isVisibleElement(el)) continue;
      if (el.getAttribute("aria-disabled") === "true" || el.getAttribute("contenteditable") === "false") continue;
      const rect = el.getBoundingClientRect();
      if (rect.width < 100 || rect.height < 18) continue;
      const hint = `${el.getAttribute("placeholder") || ""} ${el.getAttribute("aria-label") || ""} ${el.getAttribute("data-placeholder") || ""} ${el.getAttribute("data-slate-editor") ? "slate" : ""}`.toLowerCase();
      let score = 0;
      if (/(prompt|describe|create|generate|ask|imagine|what|type|enter|message|输入|提示|描述|创作|想|生成)/i.test(hint)) score += 60;
      if (el.tagName === "TEXTAREA") score += 25;
      if (el.getAttribute("contenteditable") === "true") score += 22;
      if (el.getAttribute("data-slate-editor") === "true") score += 15;
      if (rect.width >= 200) score += 20;
      if (rect.top > window.innerHeight * 0.35) score += 15;
      if (rect.top < 72 && rect.height < 48) score -= 40;
      candidates.push({ el, score });
    }
    candidates.sort((a, b) => b.score - a.score);
    return candidates[0]?.el ?? null;
  }
  function getInputText(inputEl) {
    if (!inputEl) return "";
    if (inputEl.tagName === "TEXTAREA" || inputEl.tagName === "INPUT") {
      return String(inputEl.value ?? "");
    }
    return String(inputEl.innerText ?? inputEl.textContent ?? "");
  }
  function normalizePromptSnippet(text) {
    return String(text ?? "").replace(/\s+/g, " ").trim();
  }
  function selectAllInContentEditable(inputEl) {
    try {
      const sel = window.getSelection();
      if (!sel) return false;
      const range = document.createRange();
      range.selectNodeContents(inputEl);
      sel.removeAllRanges();
      sel.addRange(range);
      return true;
    } catch {
      return false;
    }
  }
  function setNativeTextInputValue(inputEl, text) {
    inputEl.focus();
    try {
      inputEl.dispatchEvent(new FocusEvent("focusin", { bubbles: true, composed: true }));
    } catch {
    }
    const proto = inputEl.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
    const prevValue = inputEl.value;
    try {
      inputEl.dispatchEvent(new InputEvent("beforeinput", {
        bubbles: true,
        cancelable: true,
        composed: true,
        data: text,
        inputType: text.length > 0 ? "insertText" : "deleteContentBackward"
      }));
    } catch {
    }
    if (setter) setter.call(inputEl, text);
    else inputEl.value = text;
    try {
      const tracker = inputEl._valueTracker;
      if (tracker && typeof tracker.setValue === "function") tracker.setValue(prevValue);
    } catch {
    }
    inputEl.dispatchEvent(new InputEvent("input", {
      bubbles: true,
      cancelable: false,
      composed: true,
      data: text,
      inputType: text.length > 0 ? "insertText" : "deleteContentBackward"
    }));
    inputEl.dispatchEvent(new Event("change", { bubbles: true, composed: true }));
    inputEl.dispatchEvent(new KeyboardEvent("keyup", { key: text.length > 0 ? "a" : "Backspace", bubbles: true, composed: true }));
  }
  function clearPromptInput(inputEl) {
    if (!inputEl) return;
    if (inputEl.tagName === "TEXTAREA" || inputEl.tagName === "INPUT") {
      if (String(inputEl.value ?? "").length > 0) {
        setNativeTextInputValue(inputEl, "");
      }
      return;
    }
    if (normalizePromptSnippet(getInputText(inputEl)).length === 0) return;
    inputEl.focus();
    selectAllInContentEditable(inputEl);
    let cleared = false;
    try {
      document.execCommand("selectAll", false);
      cleared = Boolean(document.execCommand("delete", false));
    } catch {
    }
    if (!cleared && normalizePromptSnippet(getInputText(inputEl)).length > 0) {
      try {
        inputEl.dispatchEvent(new InputEvent("beforeinput", {
          bubbles: true,
          cancelable: true,
          composed: true,
          inputType: "deleteContentBackward"
        }));
      } catch {
      }
    }
    const isRichManaged =
      inputEl.getAttribute("data-slate-editor") === "true" ||
      inputEl.classList?.contains("ProseMirror") ||
      inputEl.getAttribute("data-lexical-editor") === "true";
    if (!isRichManaged && normalizePromptSnippet(getInputText(inputEl)).length > 0) {
      inputEl.textContent = "";
      inputEl.dispatchEvent(new InputEvent("input", { bubbles: true, composed: true, inputType: "deleteContentBackward" }));
    }
  }
  function setPromptInputValue(inputEl, promptText, strategy = "primary") {
    inputEl.focus();
    try {
      inputEl.dispatchEvent(new FocusEvent("focusin", { bubbles: true, composed: true }));
    } catch {
    }
    if (inputEl.tagName === "TEXTAREA" || inputEl.tagName === "INPUT") {
      setNativeTextInputValue(inputEl, promptText);
      return "native_value";
    }
    if (strategy === "paste") {
      selectAllInContentEditable(inputEl);
      try {
        const dt = new DataTransfer();
        dt.setData("text/plain", promptText);
        const pasteEvt = new ClipboardEvent("paste", {
          bubbles: true,
          cancelable: true,
          composed: true,
          clipboardData: dt
        });
        inputEl.dispatchEvent(pasteEvt);
        if (normalizePromptSnippet(getInputText(inputEl)).length > 0) {
          return "clipboard_paste";
        }
      } catch {
      }
    }
    if (strategy === "beforeinput") {
      selectAllInContentEditable(inputEl);
      try {
        const biInsert = new InputEvent("beforeinput", {
          bubbles: true,
          cancelable: true,
          composed: true,
          data: promptText,
          inputType: "insertText"
        });
        inputEl.dispatchEvent(biInsert);
        if (normalizePromptSnippet(getInputText(inputEl)).length > 0) {
          inputEl.dispatchEvent(new InputEvent("input", { bubbles: true, composed: true, data: promptText, inputType: "insertText" }));
          return "beforeinput_insertText";
        }
      } catch {
      }
      try {
        const dt = new DataTransfer();
        dt.setData("text/plain", promptText);
        const bi = new InputEvent("beforeinput", {
          bubbles: true,
          cancelable: true,
          composed: true,
          data: promptText,
          dataTransfer: dt,
          inputType: "insertReplacementText"
        });
        inputEl.dispatchEvent(bi);
        if (normalizePromptSnippet(getInputText(inputEl)).length > 0) {
          inputEl.dispatchEvent(new InputEvent("input", { bubbles: true, composed: true, data: promptText, inputType: "insertReplacementText" }));
          return "beforeinput_dt";
        }
      } catch {
      }
      inputEl.textContent = promptText;
      inputEl.dispatchEvent(new InputEvent("input", { bubbles: true, composed: true, data: promptText, inputType: "insertText" }));
      inputEl.dispatchEvent(new Event("change", { bubbles: true, composed: true }));
      inputEl.dispatchEvent(new KeyboardEvent("keyup", { key: "a", bubbles: true, composed: true }));
      return "textContent_fallback";
    }
    // Primary strategy for contenteditable: execCommand("insertText"), then paste fallback if execCommand fails
    selectAllInContentEditable(inputEl);
    try {
      document.execCommand("selectAll", false);
      if (document.execCommand("insertText", false, promptText)) {
        inputEl.dispatchEvent(new InputEvent("input", { bubbles: true, composed: true, data: promptText, inputType: "insertText" }));
        return "execCommand";
      }
    } catch {
    }
    try {
      selectAllInContentEditable(inputEl);
      const dt = new DataTransfer();
      dt.setData("text/plain", promptText);
      const pasteEvt = new ClipboardEvent("paste", {
        bubbles: true,
        cancelable: true,
        composed: true,
        clipboardData: dt
      });
      inputEl.dispatchEvent(pasteEvt);
      if (normalizePromptSnippet(getInputText(inputEl)).length > 0) {
        return "clipboard_paste_auto";
      }
    } catch {
    }
    inputEl.textContent = promptText;
    inputEl.dispatchEvent(new InputEvent("input", { bubbles: true, composed: true, data: promptText, inputType: "insertText" }));
    inputEl.dispatchEvent(new Event("change", { bubbles: true, composed: true }));
    return "textContent_fallback";
  }
  function collectButtonMetadata(btn) {
    const ariaLabel = (btn.getAttribute("aria-label") || "").trim();
    const title = (btn.getAttribute("title") || btn.getAttribute("data-tooltip") || btn.getAttribute("mattooltip") || "").trim();
    const labelledBy = (btn.getAttribute("aria-labelledby") || "")
      .split(/\s+/)
      .map((id) => (id ? document.getElementById(id)?.textContent || "" : ""))
      .join(" ")
      .trim();
    const testId = (btn.getAttribute("data-testid") || btn.getAttribute("data-test-id") || "").trim();
    const text = (btn.innerText || btn.textContent || "").replace(/\s+/g, " ").trim();
    const iconText = Array.from(
      btn.querySelectorAll('i, mat-icon, .google-symbols, .material-icons, .material-symbols-outlined, .material-symbols-rounded, span[aria-hidden="true"]')
    )
      .map((el) => (el.textContent || "").trim())
      .filter(Boolean)
      .join(" ");
    const hasSvg = Boolean(btn.querySelector("svg"));
    const combined = `${ariaLabel} ${title} ${labelledBy} ${testId} ${text} ${iconText}`.replace(/\s+/g, " ").trim().toLowerCase();
    return {
      ariaLabel,
      title,
      labelledBy,
      testId,
      text,
      iconText,
      hasSvg,
      combined,
      hasPopup: Boolean(btn.getAttribute("aria-haspopup") || btn.hasAttribute("aria-expanded")),
      type: (btn.getAttribute("type") || "").toLowerCase(),
      disabled: isButtonDisabled(btn)
    };
  }
  function snapshotComposerButtons(inputEl) {
    const map = /* @__PURE__ */ new Map();
    const roots = findComposerRoots(inputEl);
    const inputRect = inputEl.getBoundingClientRect();
    const candidates = new Set();
    for (const root of roots) {
      for (const btn of queryAllDeep(root, 'button, [role="button"], input[type="submit"]')) {
        if (isVisibleElement(btn)) candidates.add(btn);
      }
    }
    for (const btn of queryAllDeep(document, 'button, [role="button"], input[type="submit"]')) {
      if (!isVisibleElement(btn)) continue;
      if (rectEdgeDistance(btn.getBoundingClientRect(), inputRect) <= 360) {
        candidates.add(btn);
      }
    }
    for (const btn of candidates) {
      map.set(btn, { wasDisabled: isButtonDisabled(btn) });
    }
    return map;
  }
  function findFlowSubmitCandidates(inputEl, preButtonSnapshot = null) {
    const composerRoots = findComposerRoots(inputEl);
    const primaryComposer = composerRoots[0] ?? document.body;
    const composerSet = new Set();
    for (const root of composerRoots) {
      if (root === document.body) continue;
      for (const btn of queryAllDeep(root, 'button, [role="button"], input[type="submit"]')) {
        if (isVisibleElement(btn)) composerSet.add(btn);
      }
    }
    const inputRect = inputEl.getBoundingClientRect();
    const allButtons = new Set(composerSet);
    for (const btn of queryAllDeep(document, 'button, [role="button"], input[type="submit"]')) {
      if (!isVisibleElement(btn)) continue;
      if (rectEdgeDistance(btn.getBoundingClientRect(), inputRect) <= 360) {
        allButtons.add(btn);
      }
    }

    const EXCLUDE_RE =
      /(cancel|close|delete|remove|trash|clear|upload|attach|add_photo|add_circle|aspect|ratio|model|settings|tune|menu|more_vert|more_horiz|sign in|login|help|feedback|share|download|copy|edit|mic|voice|record|stop|expand|collapse|history|arrow_back|home|取消|关闭|删除|清除|上传|添加|附件|参考|比例|画幅|模型|设置|菜单|登录|帮助|反馈|分享|下载|复制|编辑|麦克风|语音|停止|返回|首页)/i;
    const SUBMIT_ICON_RE = /arrow_forward|arrow_upward|arrow_right_alt|send_spark|prompt_submit|\bsend\b/i;
    const EXACT_SUBMIT_LABEL_RE =
      /^(?:开始生成|立即生成|生成|创建|发送|提交|发送消息|send|submit|generate|create|send message|send prompt|start generating)$/i;
    const POSITIVE_EN_RE =
      /(?:^|[^a-z])(create|generate|send|submit|run|go|east|north)(?:$|[^a-z])|arrow_forward|arrow_upward|arrow_right_alt|send_spark|auto_awesome|prompt_submit/i;
    const POSITIVE_CJK_RE = /(开始生成|生成|创建|发送|提交|创作|运行)/;

    const scored = [];
    for (const btn of allButtons) {
      if (btn === inputEl || inputEl.contains(btn)) continue;
      const meta = collectButtonMetadata(btn);
      const rect = btn.getBoundingClientRect();
      const dist = rectEdgeDistance(rect, inputRect);
      const inComposer = composerSet.has(btn);
      if (!inComposer && dist > 360) continue;

      const prev = preButtonSnapshot?.get(btn);
      const transitionedEnabled = Boolean(prev?.wasDisabled && !meta.disabled);
      const visibleWordsText = meta.text.replace(meta.iconText, "").trim();
      const wordCount = visibleWordsText ? visibleWordsText.split(/\s+/).length : 0;
      const hasSubmitIcon = SUBMIT_ICON_RE.test(meta.iconText) || SUBMIT_ICON_RE.test(meta.text);
      const hasExactSubmitLabel =
        EXACT_SUBMIT_LABEL_RE.test(meta.ariaLabel) || EXACT_SUBMIT_LABEL_RE.test(meta.title);
      const isLargeCard = rect.width > 180 || rect.height > 64;
      const hasLongCjkPhrase = /[\u4e00-\u9fff]{4,}/.test(visibleWordsText);
      const isSuggestionChip =
        meta.type !== "submit" &&
        !hasSubmitIcon &&
        !hasExactSubmitLabel &&
        (isLargeCard || visibleWordsText.length > 14 || wordCount >= 3 || hasLongCjkPhrase);
      const excluded =
        EXCLUDE_RE.test(meta.combined) ||
        isSuggestionChip ||
        (meta.hasPopup && !transitionedEnabled);

      let score = 0;
      if (transitionedEnabled) score += 120;
      if (meta.type === "submit") score += 60;
      if (hasExactSubmitLabel) score += 70;
      if (hasSubmitIcon) score += 45;
      if (!isSuggestionChip && (POSITIVE_EN_RE.test(meta.combined) || POSITIVE_CJK_RE.test(meta.combined))) score += 65;
      if (inComposer) score += 25;
      if (dist < 180) score += 25;
      else if (dist <= 320) score += 15;
      const onRightSide = rect.right >= inputRect.right - 90 || rect.left >= inputRect.left + inputRect.width * 0.5;
      if (onRightSide) score += 20;
      const isCompactButton = rect.width <= 72 && rect.height <= 72;
      if (isCompactButton && onRightSide && !meta.hasPopup) score += 20;
      const isIconOnly = (meta.hasSvg || meta.iconText.length > 0) && visibleWordsText.length === 0;
      if (inComposer && onRightSide && isIconOnly && !meta.hasPopup) score += 25;
      if (excluded) score -= 180;

      scored.push({
        btn,
        score,
        dist: Math.round(dist),
        inComposer,
        transitionedEnabled,
        excluded,
        meta,
        rect: {
          left: Math.round(rect.left),
          top: Math.round(rect.top),
          width: Math.round(rect.width),
          height: Math.round(rect.height)
        }
      });
    }

    scored.sort((a, b) => {
      if (a.meta.disabled !== b.meta.disabled) return a.meta.disabled ? 1 : -1;
      if (b.score !== a.score) return b.score - a.score;
      return a.dist - b.dist;
    });
    return {
      composerTag: primaryComposer?.tagName ?? "BODY",
      all: scored,
      enabled: scored.filter((c) => !c.meta.disabled && !c.excluded && c.score >= 45)
    };
  }
  function clickElementReliably(el) {
    try {
      el.scrollIntoView({ block: "nearest", inline: "nearest" });
    } catch {
    }
    try {
      el.focus();
    } catch {
    }
    const rect = el.getBoundingClientRect();
    const clientX = Math.round(rect.left + rect.width / 2);
    const clientY = Math.round(rect.top + rect.height / 2);
    const baseOpts = {
      bubbles: true,
      cancelable: true,
      composed: true,
      view: window,
      clientX,
      clientY,
      button: 0,
      buttons: 1
    };
    try {
      if (typeof PointerEvent === "function") {
        el.dispatchEvent(new PointerEvent("pointerdown", { ...baseOpts, pointerId: 1, pointerType: "mouse", isPrimary: true }));
      }
      el.dispatchEvent(new MouseEvent("mousedown", baseOpts));
      if (typeof PointerEvent === "function") {
        el.dispatchEvent(new PointerEvent("pointerup", { ...baseOpts, buttons: 0, pointerId: 1, pointerType: "mouse", isPrimary: true }));
      }
      el.dispatchEvent(new MouseEvent("mouseup", { ...baseOpts, buttons: 0 }));
    } catch {
    }
    el.click();
  }
  function dispatchEnterKey(inputEl, { ctrlKey = false, metaKey = false } = {}) {
    try {
      inputEl.focus();
    } catch {
    }
    const opts = {
      key: "Enter",
      code: "Enter",
      keyCode: 13,
      which: 13,
      charCode: 13,
      ctrlKey,
      metaKey,
      bubbles: true,
      cancelable: true,
      composed: true
    };
    inputEl.dispatchEvent(new KeyboardEvent("keydown", opts));
    inputEl.dispatchEvent(new KeyboardEvent("keypress", opts));
    inputEl.dispatchEvent(new KeyboardEvent("keyup", opts));
  }
  function summarizeElementStructure(el, ancestorDepth = 3) {
    if (!el || !(el instanceof HTMLElement)) return null;
    const attrs = {};
    for (const name of el.getAttributeNames?.() ?? []) {
      if (/^(?:role|type|contenteditable|disabled|aria-label|aria-disabled|placeholder|jsaction|jscontroller|jsname|data-slate-editor|data-lexical-editor|data-testid|form|ng-reflect-|_ngcontent-|_nghost-)/i.test(name)) {
        attrs[name] = String(el.getAttribute(name) ?? "").slice(0, 80);
      }
    }
    const ancestors = [];
    let cur = getParentAcrossShadow(el);
    let depth = 0;
    while (cur && cur !== document.body && depth < ancestorDepth) {
      ancestors.push({
        tag: cur.tagName,
        className: typeof cur.className === "string" ? cur.className.slice(0, 80) : null,
        jsaction: (cur.getAttribute?.("jsaction") || "").slice(0, 80) || null
      });
      cur = getParentAcrossShadow(cur);
      depth++;
    }
    return {
      tag: el.tagName,
      className: typeof el.className === "string" ? el.className.slice(0, 120) : null,
      attrs,
      ancestors
    };
  }
  function summarizeComposerDiagnostics(inputEl, candidatesResult, insertStrategies, submitAttempts) {
    const rect = inputEl.getBoundingClientRect();
    const primaryBtn = candidatesResult?.enabled?.[0]?.btn ?? null;
    const primaryForm = primaryBtn ? primaryBtn.form || primaryBtn.closest?.("form") : inputEl.closest?.("form");
    const g = window.grecaptcha ?? grecaptchaRef;
    const activeEl = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    return {
      url: sanitizeUrl(window.location.href).url,
      documentHasFocus: Boolean(document.hasFocus?.()),
      visibilityState: document.visibilityState ?? null,
      grecaptchaAvailable: Boolean(g?.enterprise?.execute || g?.execute),
      recaptchaAction: pageState.recaptchaHint?.action ?? null,
      seenRecaptchaActions: [...pageState.seenRecaptchaActions],
      primaryBtnFormFound: Boolean(primaryForm),
      primaryFormTag: primaryForm?.tagName ?? null,
      activeElement: activeEl ? { tag: activeEl.tagName, role: activeEl.getAttribute("role") || null } : null,
      input: {
        ...summarizeElementStructure(inputEl, 4),
        role: inputEl.getAttribute("role") || null,
        contentEditable: inputEl.getAttribute("contenteditable") || null,
        slateEditor: inputEl.getAttribute("data-slate-editor") || null,
        textLength: normalizePromptSnippet(getInputText(inputEl)).length,
        rect: {
          left: Math.round(rect.left),
          top: Math.round(rect.top),
          width: Math.round(rect.width),
          height: Math.round(rect.height)
        }
      },
      primaryBtn: primaryBtn ? summarizeElementStructure(primaryBtn, 3) : null,
      insertStrategies,
      submitAttempts,
      observedChannelRequests: pageState.observedChannelRequests,
      observedBatchexecuteRequests: pageState.observedBatchexecuteRequests,
      nearbyButtons: (candidatesResult?.all ?? []).slice(0, 10).map((c) => ({
        tag: c.btn.tagName,
        type: c.meta.type || null,
        disabled: c.meta.disabled,
        hasPopup: c.meta.hasPopup,
        excluded: c.excluded,
        transitionedEnabled: c.transitionedEnabled,
        inComposer: c.inComposer,
        score: c.score,
        dist: c.dist,
        ariaLabel: c.meta.ariaLabel.slice(0, 60),
        title: c.meta.title.slice(0, 60),
        text: c.meta.text.slice(0, 40),
        iconText: c.meta.iconText.slice(0, 40),
        hasSvg: c.meta.hasSvg,
        rect: c.rect
      }))
    };
  }
  function trySubmitOwningForm(inputEl, submitBtn) {
    const form = submitBtn?.form || submitBtn?.closest?.("form") || inputEl?.closest?.("form") || null;
    if (!form) return false;
    try {
      if (typeof form.requestSubmit === "function") {
        if (submitBtn && (submitBtn.form === form || form.contains(submitBtn)) && !isButtonDisabled(submitBtn)) {
          form.requestSubmit(submitBtn);
        } else {
          form.requestSubmit();
        }
        return true;
      }
    } catch {
      try {
        form.requestSubmit();
        return true;
      } catch {
      }
    }
    try {
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true, composed: true }));
      return true;
    } catch {
      return false;
    }
  }
  function clickDirectOrTouchTarget(el) {
    try {
      el.scrollIntoView({ block: "nearest", inline: "nearest" });
    } catch {
    }
    el.click();
  }
  async function performDomComposerSubmit(options, signal) {
    const {
      inputEl,
      text,
      deadline,
      extraSubmissionCheck,
      contextLabel = "Flow DOM submit"
    } = options;
    throwIfAborted(signal, contextLabel);

    clearPromptInput(inputEl);
    await sleep(150, signal);
    const preButtonSnapshot = snapshotComposerButtons(inputEl);
    const promptSample = normalizePromptSnippet(text).slice(0, 24);
    const insertStrategies = [];
    const submitAttempts = [];

    const waitForReadySubmit = async (maxMs) => {
      const until = Math.min(deadline, Date.now() + maxMs);
      let latest = findFlowSubmitCandidates(inputEl, preButtonSnapshot);
      while (Date.now() < until) {
        const currentText = normalizePromptSnippet(getInputText(inputEl));
        const hasText =
          promptSample.length === 0 ||
          currentText.includes(promptSample) ||
          currentText.length >= Math.min(12, promptSample.length);
        const hasTransitioned = latest.enabled.some((c) => c.transitionedEnabled);
        const hasStrongEnabled = latest.enabled.some((c) => c.score >= 70);
        if (hasText && (hasTransitioned || hasStrongEnabled)) {
          return { ready: true, hasText, candidates: latest };
        }
        await sleep(150, signal);
        latest = findFlowSubmitCandidates(inputEl, preButtonSnapshot);
      }
      const currentText = normalizePromptSnippet(getInputText(inputEl));
      const hasText =
        promptSample.length === 0 ||
        currentText.includes(promptSample) ||
        currentText.length >= Math.min(12, promptSample.length);
      return { ready: hasText && latest.enabled.length > 0, hasText, candidates: latest };
    };

    const insertWithStrategy = async (strat, waitMs) => {
      clearPromptInput(inputEl);
      await sleep(100, signal);
      const used = setPromptInputValue(inputEl, text, strat);
      insertStrategies.push(used);
      const check = await waitForReadySubmit(waitMs);
      return { used, check };
    };

    const isTextInput = inputEl.tagName === "TEXTAREA" || inputEl.tagName === "INPUT";
    const strategiesToTry = isTextInput ? ["primary"] : ["primary", "paste", "beforeinput"];
    let candidateInfo = null;
    for (let i = 0; i < strategiesToTry.length; i++) {
      const strat = strategiesToTry[i];
      if (i > 0) {
        clearPromptInput(inputEl);
        await sleep(100, signal);
      }
      const used = setPromptInputValue(inputEl, text, strat);
      insertStrategies.push(used);
      const check = await waitForReadySubmit(strat === "primary" ? 900 : 750);
      candidateInfo = check.candidates;
      const anyTransitioned = candidateInfo.enabled.some((c) => c.transitionedEnabled);
      const anyDisabledSubmitLooking = candidateInfo.all.some(
        (c) => c.meta.disabled && !c.excluded && c.score >= 55
      );
      if (check.ready && (anyTransitioned || !anyDisabledSubmitLooking)) {
        break;
      }
    }

    const channelBefore = pageState.observedChannelRequests;
    const urlBefore = window.location.href;
    const textLenBefore = normalizePromptSnippet(getInputText(inputEl)).length;

    const didSubmissionStart = () => {
      if (pageState.observedChannelRequests > channelBefore) return "channel_request";
      if (typeof extraSubmissionCheck === "function") {
        const extraReason = extraSubmissionCheck();
        if (extraReason) return extraReason;
      }
      if (window.location.href !== urlBefore) return "url_changed";
      if (!document.contains(inputEl)) return "input_unmounted";
      const curLen = normalizePromptSnippet(getInputText(inputEl)).length;
      if (textLenBefore > 0 && curLen === 0) return "input_cleared";
      if (textLenBefore >= 24 && curLen < textLenBefore * 0.4) return "input_shrunk";
      return null;
    };

    const waitForSubmissionStart = async (maxMs) => {
      const until = Math.min(deadline, Date.now() + maxMs);
      while (Date.now() < until) {
        throwIfAborted(signal, contextLabel);
        const reason = didSubmissionStart();
        if (reason) return reason;
        await sleep(200, signal);
      }
      return didSubmissionStart();
    };

    const runSubmitSequence = async (tagPrefix) => {
      let submitted = null;
      candidateInfo = findFlowSubmitCandidates(inputEl, preButtonSnapshot);
      const primaryBtn = candidateInfo.enabled[0] ?? null;

      if (primaryBtn) {
        submitAttempts.push({
          method: `${tagPrefix}click_direct`,
          score: primaryBtn.score,
          transitionedEnabled: primaryBtn.transitionedEnabled,
          label: primaryBtn.meta.ariaLabel || primaryBtn.meta.text || primaryBtn.meta.iconText || primaryBtn.btn.tagName
        });
        clickDirectOrTouchTarget(primaryBtn.btn);
        submitted = await waitForSubmissionStart(3200);
      }

      if (!submitted && primaryBtn) {
        const formSubmitted = trySubmitOwningForm(inputEl, primaryBtn.btn);
        if (formSubmitted) {
          submitAttempts.push({
            method: `${tagPrefix}form_request_submit`,
            label: primaryBtn.meta.ariaLabel || primaryBtn.meta.text || primaryBtn.btn.tagName
          });
          submitted = await waitForSubmissionStart(2400);
        }
      }

      if (!submitted && primaryBtn) {
        submitAttempts.push({
          method: `${tagPrefix}click_reliable`,
          score: primaryBtn.score,
          transitionedEnabled: primaryBtn.transitionedEnabled,
          label: primaryBtn.meta.ariaLabel || primaryBtn.meta.text || primaryBtn.meta.iconText || primaryBtn.btn.tagName
        });
        clickElementReliably(primaryBtn.btn);
        submitted = await waitForSubmissionStart(2600);
      }

      if (!submitted) {
        submitAttempts.push({ method: `${tagPrefix}enter_key` });
        dispatchEnterKey(inputEl);
        submitted = await waitForSubmissionStart(2200);
      }

      if (!submitted) {
        submitAttempts.push({ method: `${tagPrefix}ctrl_meta_enter` });
        dispatchEnterKey(inputEl, { ctrlKey: true });
        dispatchEnterKey(inputEl, { metaKey: true });
        trySubmitOwningForm(inputEl, primaryBtn?.btn ?? null);
        submitted = await waitForSubmissionStart(1800);
      }

      if (!submitted) {
        candidateInfo = findFlowSubmitCandidates(inputEl, preButtonSnapshot);
        const secondaryBtn = candidateInfo.enabled.find((c) => c.btn !== primaryBtn?.btn && c.score >= 60) ?? null;
        if (secondaryBtn) {
          submitAttempts.push({
            method: `${tagPrefix}click_secondary`,
            score: secondaryBtn.score,
            transitionedEnabled: secondaryBtn.transitionedEnabled,
            label: secondaryBtn.meta.ariaLabel || secondaryBtn.meta.text || secondaryBtn.meta.iconText || secondaryBtn.btn.tagName
          });
          clickElementReliably(secondaryBtn.btn);
          submitted = await waitForSubmissionStart(2200);
        }
      }

      return submitted;
    };

    let submittedVia = await runSubmitSequence("");

    // If execCommand left text in a rich contenteditable editor whose internal state wasn't synced,
    // retry insertion with ClipboardEvent("paste") / InputEvent("beforeinput") and submit again.
    if (!submittedVia && !isTextInput && Date.now() < deadline - 4000) {
      for (const fallbackStrat of ["paste", "beforeinput"]) {
        if (Date.now() >= deadline - 3000) break;
        const alreadyUsed =
          (fallbackStrat === "paste" && insertStrategies.some((s) => s.includes("paste"))) ||
          (fallbackStrat === "beforeinput" && insertStrategies.some((s) => s.includes("beforeinput")));
        if (alreadyUsed) continue;
        const { check } = await insertWithStrategy(fallbackStrat, 900);
        candidateInfo = check.candidates;
        if (check.hasText) {
          submittedVia = await runSubmitSequence(`${fallbackStrat}_`);
          if (submittedVia) break;
        }
      }
    }

    return {
      submittedVia,
      channelBefore,
      insertStrategies,
      submitAttempts,
      latestCandidates: findFlowSubmitCandidates(inputEl, preButtonSnapshot)
    };
  }
  function scanDomAssetImageUrls() {
    const urls = /* @__PURE__ */ new Set();
    for (const img of queryAllDeep(document, "img")) {
      const src = img.currentSrc || img.getAttribute("src") || "";
      if (!src) continue;
      if (
        src.startsWith("https://flow-content.google/") ||
        src.startsWith("https://lh3.googleusercontent.com/") ||
        src.startsWith("https://flow.google.com/asb/") ||
        src.startsWith("https://storage.googleapis.com/")
      ) {
        if (img.complete && (img.naturalWidth >= 256 || img.naturalHeight >= 256)) {
          urls.add(src);
        }
      }
    }
    return urls;
  }
  function extractChatIdFromLocation() {
    const match = /\/chat\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i.exec(window.location.href);
    return match?.[1] ?? null;
  }
  async function domSubmitPrompt(params, signal) {
    throwIfAborted(signal, "Flow DOM warm-up submit");
    if (!params.prompt || typeof params.prompt !== "string") {
      throw new FlowDriverError("INVALID_ARGS", "domSubmitPrompt requires a non-empty prompt.");
    }
    const timeoutMs = Math.min(6e5, Math.max(15e3, params.timeoutMs ?? 18e4));
    const startedAt = Date.now();
    const deadline = startedAt + timeoutMs;
    const excludedIds = new Set(
      (params.excludedMediaIds ?? []).filter((id) => typeof id === "string" && id.length > 0)
    );

    let inputEl = findFlowPromptInput();
    const waitInputDeadline = Math.min(deadline, Date.now() + 12e3);
    while (!inputEl && Date.now() < waitInputDeadline) {
      await sleep(500, signal);
      inputEl = findFlowPromptInput();
    }
    if (!inputEl) {
      throw new FlowDriverError(
        "FLOW_TAB_NOT_READY",
        "未在 Flow 项目页找到可用的提示词输入框，无法自动通过 DOM 激活通道。",
        { userAction: "请在 Google Flow 项目页手动输入任意提示词并点击一次生成以激活通道，随后重试。" }
      );
    }

    const preExistingDomUrls = scanDomAssetImageUrls();
    const capturedRecords = [];
    const capturedCandidates = [];
    const seenMediaIds = new Set(excludedIds);
    const seenCandidateIds = new Set(excludedIds);
    const onDomObserved = ({ records, uuids }) => {
      for (const rec of records ?? []) {
        if (!rec?.mediaId || seenMediaIds.has(rec.mediaId)) continue;
        seenMediaIds.add(rec.mediaId);
        capturedRecords.push(rec);
      }
      for (const id of uuids ?? []) {
        if (!id || seenCandidateIds.has(id)) continue;
        seenCandidateIds.add(id);
        capturedCandidates.push(id);
      }
    };
    domMediaObservers.add(onDomObserved);

    const rawPrompt = params.prompt.trim();
    const aspectHint =
      typeof params.aspectRatio === "string" && params.aspectRatio.trim().length > 0
        ? ` in ${params.aspectRatio.trim()} aspect ratio`
        : "";
    const domPromptText = /^(?:generate|create)\s+(?:one|a|an)\s+.*image/i.test(rawPrompt)
      ? rawPrompt
      : `Generate one still image${aspectHint} immediately without asking clarifying questions: ${rawPrompt}`;

    try {
      const submitOutcome = await performDomComposerSubmit(
        {
          inputEl,
          text: domPromptText,
          deadline,
          contextLabel: "Flow DOM warm-up submit",
          extraSubmissionCheck: () =>
            capturedRecords.length > 0 || capturedCandidates.length > 0 ? "media_observed" : null
        },
        signal
      );
      const { submittedVia, insertStrategies, submitAttempts, latestCandidates } = submitOutcome;

      if (!submittedVia) {
        throw new FlowDriverError(
          "FLOW_TAB_NOT_READY",
          "已向 Flow 输入框写入提示词，但自动触发提交按钮与回车均未发起生成请求。",
          {
            userAction: "请查看浏览器中的 Flow 标签页：可直接手动点击输入框旁的发送/创建按钮完成首次通道激活，或根据 details.nearbyButtons 检查发送按钮状态。",
            details: summarizeComposerDiagnostics(inputEl, latestCandidates, insertStrategies, submitAttempts)
          }
        );
      }

      const nextCandidateAttemptAt = /* @__PURE__ */ new Map();
      let nextChatPollAt = 0;
      while (Date.now() < deadline) {
        throwIfAborted(signal, "Flow DOM warm-up submit");

        // If Flow routed /chat/new -> /chat/<chatId>, poll getTurn + add discovered UUIDs/records
        const activeChatId = extractChatIdFromLocation();
        if (activeChatId && Date.now() >= nextChatPollAt) {
          nextChatPollAt = Date.now() + 4e3;
          if (!seenCandidateIds.has(activeChatId)) {
            seenCandidateIds.add(activeChatId);
            capturedCandidates.push(activeChatId);
          }
          if (params.projectId) {
            const turnScoped = combineAbortSignals(signal, Math.min(15e3, Math.max(1500, deadline - Date.now())));
            try {
              const turnPayload = await batchRpc(
                FLOW_RPC.getTurn,
                [null, params.projectId, [activeChatId]],
                { timeoutMs: Math.min(15e3, Math.max(1500, deadline - Date.now())), signal: turnScoped.signal }
              );
              for (const rec of collectMediaRecords(turnPayload)) {
                if (!rec?.mediaId || seenMediaIds.has(rec.mediaId)) continue;
                seenMediaIds.add(rec.mediaId);
                capturedRecords.push(rec);
              }
              for (const id of collectUuids(turnPayload)) {
                if (!id || id === params.projectId || seenCandidateIds.has(id)) continue;
                seenCandidateIds.add(id);
                capturedCandidates.push(id);
              }
            } catch (err) {
              if (signal?.aborted) throw err;
            } finally {
              turnScoped.cleanup();
            }
          }
        }

        if (capturedRecords.length > 0) {
          const enriched = [];
          for (const rec of capturedRecords) {
            throwIfAborted(signal, "Flow DOM warm-up submit");
            const enrichScoped = combineAbortSignals(signal, Math.min(15e3, Math.max(1500, deadline - Date.now())));
            try {
              enriched.push(await enrichMediaRecord(rec, enrichScoped.signal));
            } catch (err) {
              if (signal?.aborted) throw err;
              enriched.push(finalizeMediaRecordUrls(rec));
            } finally {
              enrichScoped.cleanup();
            }
          }
          const usable = enriched.filter((r) => Boolean(r.url) && !excludedIds.has(r.mediaId));
          if (usable.length > 0) {
            return {
              chatId: activeChatId ?? `dom_${newUuid()}`,
              media: usable,
              domWarmup: true,
              submittedVia,
              hasChannelSeed: Boolean(pageState.channelSeed),
              elapsedMs: Date.now() - startedAt
            };
          }
        }

        const now = Date.now();
        for (const candidate of capturedCandidates.slice(-6)) {
          throwIfAborted(signal, "Flow DOM warm-up submit");
          if (Date.now() >= deadline) break;
          if (excludedIds.has(candidate)) continue;
          if ((nextCandidateAttemptAt.get(candidate) ?? 0) > now) continue;
          nextCandidateAttemptAt.set(candidate, now + 4e3);
          const candScoped = combineAbortSignals(signal, Math.min(15e3, Math.max(1500, deadline - Date.now())));
          try {
            const records = await mediaForCandidate(candidate, excludedIds, candScoped.signal);
            const usable = records.filter((r) => Boolean(r.url) && !excludedIds.has(r.mediaId));
            if (usable.length > 0) {
              return {
                chatId: activeChatId ?? `dom_${newUuid()}`,
                media: usable,
                domWarmup: true,
                submittedVia,
                hasChannelSeed: Boolean(pageState.channelSeed),
                elapsedMs: Date.now() - startedAt
              };
            }
          } catch (err) {
            if (signal?.aborted) throw err;
          } finally {
            candScoped.cleanup();
          }
        }

        if (Date.now() - startedAt >= 4e3) {
          const currentUrls = scanDomAssetImageUrls();
          const freshUrls = [];
          for (const u of currentUrls) {
            if (!preExistingDomUrls.has(u)) freshUrls.push(u);
          }
          if (freshUrls.length > 0) {
            const ranked = buildFlowDownloadCandidates(freshUrls);
            if (ranked.length > 0) {
              return {
                chatId: activeChatId ?? `dom_${newUuid()}`,
                media: [{ mediaId: newUuid(), urls: ranked, url: ranked[0] }],
                domWarmup: true,
                submittedVia,
                hasChannelSeed: Boolean(pageState.channelSeed),
                elapsedMs: Date.now() - startedAt
              };
            }
          }
        }

        await sleep(Math.min(1500, Math.max(100, deadline - Date.now())), signal);
      }

      throw new FlowDriverError(
        "TIMEOUT",
        `已通过 Flow 页面提交提示词（${submittedVia}），但 ${Math.round(timeoutMs / 1e3)}s 内未捕获到生成图像。`,
        {
          userAction: "请查看浏览器中的 Flow 标签页是否已完成生成或出现验证弹窗。",
          details: {
            submittedVia,
            insertStrategies,
            submitAttempts,
            observedChannelRequests: pageState.observedChannelRequests,
            observedBatchexecuteRequests: pageState.observedBatchexecuteRequests,
            capturedCandidatesCount: capturedCandidates.length,
            hasChannelSeed: Boolean(pageState.channelSeed)
          }
        }
      );
    } finally {
      domMediaObservers.delete(onDomObserved);
    }
  }
  async function domSendChatMessage(params, signal) {
    throwIfAborted(signal, "Flow DOM chat message");
    const rawText = typeof params.text === "string" && params.text.trim().length > 0 ? params.text.trim() : "hi";
    const timeoutMs = Math.min(6e4, Math.max(10e3, params.timeoutMs ?? 25e3));
    const startedAt = Date.now();
    const deadline = startedAt + timeoutMs;

    let inputEl = findFlowPromptInput();
    const waitInputDeadline = Math.min(deadline, Date.now() + 10e3);
    while (!inputEl && Date.now() < waitInputDeadline) {
      await sleep(400, signal);
      inputEl = findFlowPromptInput();
    }
    if (!inputEl) {
      throw new FlowDriverError(
        "FLOW_TAB_NOT_READY",
        "未在 Flow 对话页找到可用的输入框，无法通过 DOM 发送保活消息。",
        { userAction: "请确认 Flow 标签页已加载完成且处于项目对话界面。" }
      );
    }

    const submitOutcome = await performDomComposerSubmit(
      {
        inputEl,
        text: rawText,
        deadline,
        contextLabel: "Flow DOM chat message"
      },
      signal
    );
    const { submittedVia, channelBefore, insertStrategies, submitAttempts, latestCandidates } = submitOutcome;

    if (!submittedVia) {
      throw new FlowDriverError(
        "FLOW_TAB_NOT_READY",
        `已向 Flow 输入框写入 "${rawText}"，但自动触发提交按钮与回车均未发出请求。`,
        {
          userAction: "请查看浏览器中的 Flow 标签页，检查发送按钮状态或是否出现人机验证。",
          details: summarizeComposerDiagnostics(inputEl, latestCandidates, insertStrategies, submitAttempts)
        }
      );
    }

    // Briefly wait for the frontend WebChannel request & /chat/<id> route update so credentials + chatId are captured.
    const settleStart = Date.now();
    const settleUntil = Math.min(deadline, settleStart + 5e3);
    while (Date.now() < settleUntil) {
      const hasNewChannel = pageState.observedChannelRequests > channelBefore;
      const hasChatId = Boolean(extractChatIdFromLocation());
      if (hasNewChannel && pageState.channelSeed && (hasChatId || Date.now() - settleStart >= 1500)) {
        break;
      }
      await sleep(250, signal);
    }

    return {
      ok: true,
      method: "dom",
      chatId: extractChatIdFromLocation(),
      submittedVia,
      hasChannelSeed: Boolean(pageState.channelSeed),
      observedChannelRequests: Math.max(0, pageState.observedChannelRequests - channelBefore),
      insertStrategies,
      submitAttempts,
      elapsedMs: Date.now() - startedAt
    };
  }
  async function handleRpc(method, params, signal) {
    switch (method) {
      case "probe":
        return probe();
      case "listProjects":
        return listProjects(signal);
      case "ensureProject":
        return ensureProject({ title: String(params.title ?? "Agent Bridge") }, signal);
      case "domSubmitPrompt":
        return domSubmitPrompt(params, signal);
      case "domSendChatMessage":
        return domSendChatMessage(params, signal);
      case "pingAgentChannel":
        return pingAgentChannel(params, signal);
      case "uploadRef":
        return uploadRef(
          {
            projectId: String(params.projectId ?? ""),
            base64Data: String(params.base64Data ?? ""),
            mimeType: String(params.mimeType ?? "image/png"),
            ...typeof params.filename === "string" ? { filename: params.filename } : {}
          },
          signal
        );
      case "setImageDefaults":
        return setImageDefaults(
          {
            projectId: String(params.projectId ?? ""),
            aspectRatio: typeof params.aspectRatio === "number" ? params.aspectRatio : String(params.aspectRatio ?? ""),
            ...typeof params.count === "number" ? { count: params.count } : {},
            ...typeof params.modelKey === "string" ? { modelKey: params.modelKey } : {},
            ...typeof params.thinkingEnum === "number" ? { thinkingEnum: params.thinkingEnum } : {}
          },
          signal
        );
      case "upscaleImage":
        return upscaleImage(
          {
            mediaId: String(params.mediaId ?? ""),
            projectId: String(params.projectId ?? ""),
            resolution: String(params.resolution ?? ""),
            ...typeof params.timeoutMs === "number" ? { timeoutMs: params.timeoutMs } : {},
            ...typeof params.pollIntervalMs === "number" ? { pollIntervalMs: params.pollIntervalMs } : {}
          },
          signal
        );
      case "submitTurn":
        return submitCreationTurn(
          {
            projectId: String(params.projectId ?? ""),
            prompt: String(params.prompt ?? ""),
            ...typeof params.chatId === "string" ? { chatId: params.chatId } : {},
            ...typeof params.timeoutMs === "number" ? { timeoutMs: params.timeoutMs } : {},
            ...typeof params.noopTimeoutMs === "number" ? { noopTimeoutMs: params.noopTimeoutMs } : {},
            ...Array.isArray(params.refMediaIds) ? {
              refMediaIds: params.refMediaIds.filter(
                (id) => typeof id === "string" && id.length > 0
              )
            } : {},
            ...Array.isArray(params.excludedMediaIds) ? {
              excludedMediaIds: params.excludedMediaIds.filter(
                (id) => typeof id === "string" && id.length > 0
              )
            } : {}
          },
          signal
        );
      case "mintRecaptcha":
        return mintRecaptchaToken({
          ...typeof params.action === "string" ? { action: params.action } : {},
          signal
        });
      case "batchRpc":
        return batchRpc(String(params.rpcId ?? ""), params.payload ?? null, { signal });
      default:
        throw new FlowDriverError("INVALID_ARGS", `Unknown Flow driver method: ${method}`);
    }
  }
  function applyRestoredSeed(raw) {
    if (!raw || typeof raw !== "object") return;
    const candidate = raw;
    if (typeof candidate.baseUrl !== "string" || candidate.baseUrl !== EXPECTED_FLOW_SEED_BASE_URL) {
      return;
    }
    const headers = candidate.httpHeaders;
    if (!headers || typeof headers !== "object") return;
    const names = Object.keys(headers);
    if (names.length === 0 || !names.every((name) => typeof headers[name] === "string")) {
      return;
    }
    if (pageState.channelSeed && Object.keys(pageState.channelSeed.httpHeaders).length > 0 && pageState.seedSource === "harvested" && !candidate.force) return;
    pageState.channelSeed = {
      baseUrl: candidate.baseUrl,
      httpHeaders: headers,
      ...typeof candidate.cver === "string" ? { cver: candidate.cver } : {},
      ...typeof candidate.ver === "string" ? { ver: candidate.ver } : {},
      ...typeof candidate.gsessionId === "string" ? { gsessionId: candidate.gsessionId } : {},
      ...typeof candidate.sid === "string" ? { sid: candidate.sid } : {},
      observedUrl: "restored-from-session-storage"
    };
    pageState.seedSource = "restored";
  }
  const onBridgeMessage = (event) => {
    if (event.source !== window) return;
    const seedMessage = event.data;
    if (seedMessage && seedMessage.channel === BRIDGE_CHANNEL && seedMessage.type === "restore_channel_seed") {
      try {
        applyRestoredSeed(seedMessage.seed);
      } catch {
      }
      return;
    }
    if (seedMessage && seedMessage.channel === BRIDGE_CHANNEL && seedMessage.type === "restore_recaptcha_hint") {
      try {
        const h = seedMessage.hint;
        if (h && typeof h === "object" && !pageState.recaptchaHint?.action) {
          pageState.recaptchaHint = {
            ...(typeof h.siteKey === "string" ? { siteKey: h.siteKey } : {}),
            ...(typeof h.action === "string" ? { action: h.action } : {}),
            seenAt: typeof h.seenAt === "number" ? h.seenAt : Date.now()
          };
          window.__wabFlowRecaptchaHint = pageState.recaptchaHint;
        }
      } catch {
      }
      return;
    }
    if (seedMessage && seedMessage.channel === BRIDGE_CHANNEL && seedMessage.type === "clear_channel_seed") {
      pageState.channelSeed = null;
      pageState.seedSource = null;
      return;
    }
    if (seedMessage && seedMessage.channel === BRIDGE_CHANNEL && seedMessage.type === "bridge_ready") {
      try {
        if (pageState.channelSeed && Object.keys(pageState.channelSeed.httpHeaders).length > 0) {
          window.postMessage(
            {
              channel: BRIDGE_CHANNEL,
              type: "flow_channel_seed",
              seed: {
                baseUrl: pageState.channelSeed.baseUrl,
                httpHeaders: pageState.channelSeed.httpHeaders,
                ...(pageState.channelSeed.cver ? { cver: pageState.channelSeed.cver } : {}),
                ...(pageState.channelSeed.ver ? { ver: pageState.channelSeed.ver } : {})
              }
            },
            window.location.origin
          );
        } else {
          window.postMessage({ channel: BRIDGE_CHANNEL, type: "flow_need_seed" }, window.location.origin);
        }
      } catch {
      }
      return;
    }
    const data = event.data;
    if (!data || data.channel !== BRIDGE_CHANNEL) return;
    if (data.type === "flow_rpc_cancel_v2" || (!hasLegacyDriver && data.type === "flow_rpc_cancel")) {
      const cancelId = typeof data.id === "string" ? data.id : "";
      const controller2 = cancelId ? activeRpcControllers.get(cancelId) : void 0;
      if (controller2) {
        controller2.abort(typeof data.reason === "string" ? data.reason : "Cancelled");
      }
      return;
    }
    const isV2Rpc = data.type === "flow_rpc_v2";
    const isLegacyRpc = !hasLegacyDriver && data.type === "flow_rpc";
    if (!isV2Rpc && !isLegacyRpc) return;
    const replyType = isV2Rpc ? "flow_rpc_result_v2" : "flow_rpc_result";
    const id = typeof data.id === "string" ? data.id : "";
    const method = typeof data.method === "string" ? data.method : "";
    const params = data.params ?? {};
    if (!id || !method) return;
    const controller = new AbortController();
    activeRpcControllers.set(id, controller);
    void handleRpc(method, params, controller.signal).then((result) => {
      window.postMessage(
        { channel: BRIDGE_CHANNEL, type: replyType, id, ok: true, result },
        window.location.origin
      );
    }).catch((err) => {
      window.postMessage(
        { channel: BRIDGE_CHANNEL, type: replyType, id, ok: false, error: describeError(err) },
        window.location.origin
      );
    }).finally(() => {
      activeRpcControllers.delete(id);
    });
  };
  window.addEventListener("message", onBridgeMessage);
  window.__wabFlowDriverTeardown = () => {
    try {
      window.removeEventListener("message", onBridgeMessage);
    } catch {
    }
    for (const controller of activeRpcControllers.values()) {
      try {
        controller.abort("Flow driver hot-reloaded");
      } catch {
      }
    }
    activeRpcControllers.clear();
  };
  try {
    installHarvestHooks();
  } catch {
  }
  try {
    installGrecaptchaHook();
  } catch {
  }
  try {
    observeUrl(window.location.href);
  } catch {
  }
  try {
    window.postMessage({ channel: BRIDGE_CHANNEL, type: "flow_driver_ready" }, window.location.origin);
    window.postMessage({ channel: BRIDGE_CHANNEL, type: "flow_need_seed" }, window.location.origin);
  } catch {
  }
})();

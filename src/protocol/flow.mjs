export const FLOW_ORIGIN = "https://flow.google.com";
export const FLOW_WEBCHANNEL_ORIGIN = "https://aisandbox-pa-webchannel.clients6.google.com";
export const FLOW_BATCHEXECUTE_PATH = "/_/AiSandboxAngularFrontend/data/batchexecute";
export const FLOW_WEBCHANNEL_PATH = "/v1/flowCreationAgent/streamCreationAgentChat/channel";
export const FLOW_WEBCHANNEL_URL = `${FLOW_WEBCHANNEL_ORIGIN}${FLOW_WEBCHANNEL_PATH}`;
export const FLOW_DEFAULT_BUILD_LABEL = "boq_labs-ai-sandbox-frontend_20261216.12_p0";

export const FLOW_RPC = Object.freeze({
  listProjects: "UpteDb",
  createProject: "jHPbke",
  uploadRef: "maseQ",
  getTurn: "vrrFtb",
  getMediaByTurn: "bOKtO",
  getMedia: "as29s",
  setImageDefaults: "Kcr7Ub",
  upscaleImage: "LcEY2c",
  pollUpscale: "iFxMud",
  models: "HTrJv"
});

export const FLOW_UPSCALE_EXTRA_HEADERS = Object.freeze({
  "x-goog-ext-353267353-jspb": "[null,null,null,376118]"
});

export const FLOW_CHAT_RECAPTCHA_ACTION = "CHAT_GENERATION";
export const FLOW_UPSCALE_RECAPTCHA_ACTION = "IMAGE_GENERATION";
export const FLOW_IMAGE_RESOLUTIONS = Object.freeze(["1k", "2k", "4k", "8k"]);
export const FLOW_UPSCALE_TIER_ENUM = Object.freeze({ "4k": 2, "8k": 3 });
export const FLOW_DEFAULT_IMAGE_MODEL_KEY = "paper_volcano";
export const FLOW_ASPECT_RATIO_ENUM = Object.freeze({
  "1:1": 1,
  "9:16": 2,
  "16:9": 3,
  "3:4": 4,
  "4:3": 5
});
export const FLOW_CHANNEL_CREATE_BODY = "count=0";

const WEBCHANNEL_AUTH_HEADER_NAMES = [
  "Authorization",
  "X-Goog-Api-Key",
  "X-Goog-AuthUser",
  "X-Server-Token",
  "X-WebChannel-Content-Type"
];

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const URL_RE = /^https?:\/\/[^\s"'<>]+$/i;
const MIME_RE = /^(image|video|audio)\/[a-z0-9.+-]+$/i;
const ASB_URL_RE =
  /^https:\/\/(?:lh3\.googleusercontent\.com|flow\.google\.com)\/asb\/([^=?#/]+)(?:=[^?#]*)?(?:[?#].*)?$/i;

export function isUuidLike(value) {
  return typeof value === "string" && UUID_RE.test(value);
}

export function normalizeImageResolution(raw) {
  if (typeof raw !== "string") {
    throw new Error(
      `Unsupported image resolution "${String(raw)}". Supported values: ${FLOW_IMAGE_RESOLUTIONS.join(", ")}.`
    );
  }
  const normalized = raw.trim().toLowerCase();
  if (FLOW_IMAGE_RESOLUTIONS.includes(normalized)) return normalized;
  throw new Error(
    `Unsupported image resolution "${raw}". Supported values: ${FLOW_IMAGE_RESOLUTIONS.join(", ")}.`
  );
}

export function resolveFlowAspectRatioEnum(raw) {
  if (typeof raw !== "string") return null;
  const normalized = raw.trim().toLowerCase().replace(/\s*:\s*/g, ":");
  if (Object.prototype.hasOwnProperty.call(FLOW_ASPECT_RATIO_ENUM, normalized)) {
    return FLOW_ASPECT_RATIO_ENUM[normalized];
  }
  return null;
}

export function normalizeFlowProjectId(raw) {
  if (typeof raw !== "string") {
    throw new Error("Invalid Flow projectId: expected a UUID string (or projects/<uuid>).");
  }
  const bare = raw.trim().replace(/^projects\//i, "");
  if (!isUuidLike(bare)) {
    throw new Error(
      `Invalid Flow projectId "${raw}". Expected a standard UUID (e.g. 00000000-0000-0000-0000-000000000000) or projects/<uuid>.`
    );
  }
  return bare;
}

export function tryParseJson(text) {
  const trimmed = text.trim();
  if (trimmed.length < 2) return { ok: false };
  const first = trimmed[0];
  const last = trimmed[trimmed.length - 1];
  if (!((first === "[" && last === "]") || (first === "{" && last === "}"))) {
    return { ok: false };
  }
  try {
    return { ok: true, value: JSON.parse(trimmed) };
  } catch {
    return { ok: false };
  }
}

export function walkJson(value, visit) {
  const stack = [value];
  while (stack.length > 0) {
    const node = stack.pop();
    if (visit(node) === false) return;
    if (Array.isArray(node)) {
      for (let i = node.length - 1; i >= 0; i--) stack.push(node[i]);
    } else if (node && typeof node === "object") {
      const values = Object.values(node);
      for (let i = values.length - 1; i >= 0; i--) stack.push(values[i]);
    }
  }
}

export function buildUpscalePayload(input) {
  const tierEnum = typeof input.tier === "number" ? input.tier : FLOW_UPSCALE_TIER_ENUM[input.tier];
  if (tierEnum !== 2 && tierEnum !== 3) {
    throw new Error(
      `Unsupported Flow upscale tier "${String(input.tier)}". Expected 2 (4k) or 3 (8k).`
    );
  }
  const bareProjectId = input.projectId.replace(/^projects\//, "");
  return [
    input.mediaId,
    tierEnum,
    [null, 22, null, null, null, bareProjectId, null, null, null, null, [input.recaptchaToken, 1]]
  ];
}

export function parseUpscaleSubmitMediaId(payload) {
  if (Array.isArray(payload)) {
    if (Array.isArray(payload[0]) && isUuidLike(payload[0][0])) return payload[0][0];
    if (isUuidLike(payload[0])) return payload[0];
  }
  return collectUuids(payload)[0] ?? null;
}

function findUpscaleItemNode(payload, mediaId) {
  let found = null;
  let fallback = null;
  walkJson(payload, (node) => {
    if (!Array.isArray(node) || !isUuidLike(node[0])) return undefined;
    if (mediaId) {
      if (node[0] === mediaId) {
        found = node;
        return false;
      }
      return undefined;
    }
    if (!fallback) {
      fallback = node;
      return false;
    }
    return undefined;
  });
  return mediaId ? found : fallback;
}

function extractUpscaleStatusCode(item) {
  if (!item) return undefined;
  const meta = item[5];
  if (!Array.isArray(meta)) return undefined;
  const statusSlot = meta[8];
  if (Array.isArray(statusSlot) && typeof statusSlot[0] === "number" && Number.isInteger(statusSlot[0])) {
    return statusSlot[0];
  }
  if (typeof statusSlot === "number" && Number.isInteger(statusSlot)) {
    return statusSlot;
  }
  return undefined;
}

function extractUpscaleErrorMessage(item) {
  if (!item) return undefined;
  const meta = item[5];
  if (!Array.isArray(meta)) return undefined;
  const statusSlot = meta[8];
  if (Array.isArray(statusSlot)) {
    for (let i = 1; i < statusSlot.length; i++) {
      const candidate = statusSlot[i];
      if (typeof candidate === "string" && candidate.trim().length > 0) return candidate.trim();
    }
  }
  if (typeof meta[9] === "string" && meta[9].trim().length > 0) return meta[9].trim();
  return undefined;
}

export function parseUpscalePollResult(payload, mediaId) {
  const item = findUpscaleItemNode(payload, mediaId);
  const records = mediaId
    ? item
      ? collectMediaRecords(item)
      : []
    : collectMediaRecords(item ?? payload);
  const record = mediaId ? records.find((r) => r.mediaId === mediaId) : records[0];
  const statusCode = extractUpscaleStatusCode(item);
  const errorMessage = extractUpscaleErrorMessage(item);

  let status;
  if (statusCode === 3) status = "completed";
  else if (statusCode === 6 || statusCode === 1) status = "queued";
  else if (statusCode === 2) status = "running";
  else if (statusCode !== undefined) status = "failed";
  else if (errorMessage) status = "failed";
  else if (record && record.urls.length > 0) status = "completed";
  else status = "running";

  return {
    status,
    ...(statusCode !== undefined ? { statusCode } : {}),
    ...(record ? { record } : {}),
    ...(errorMessage ? { errorMessage } : {})
  };
}

export function buildSetImageDefaultsPayload(input) {
  const aspectEnum =
    typeof input.aspectRatio === "number"
      ? Object.values(FLOW_ASPECT_RATIO_ENUM).includes(input.aspectRatio)
        ? input.aspectRatio
        : null
      : resolveFlowAspectRatioEnum(input.aspectRatio);
  if (aspectEnum === null) {
    throw new Error(
      `Unsupported Flow aspect ratio "${String(input.aspectRatio)}". Supported values: ${Object.keys(FLOW_ASPECT_RATIO_ENUM).join(", ")}.`
    );
  }
  const project = input.projectId.startsWith("projects/")
    ? input.projectId
    : `projects/${input.projectId}`;
  const count = input.count ?? 1;
  const modelKey = input.modelKey ?? FLOW_DEFAULT_IMAGE_MODEL_KEY;
  const entry =
    input.thinkingEnum !== undefined
      ? [null, aspectEnum, count, modelKey, null, input.thinkingEnum]
      : [null, aspectEnum, count, modelKey];
  return [project, [null, null, [entry]], [["default_generation_settings.image_defaults"]]];
}

export function buildUploadRefPayload(input) {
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

export function parseUploadRefResult(payload) {
  if (Array.isArray(payload) && Array.isArray(payload[0]) && isUuidLike(payload[0][0])) {
    const primary = payload[0];
    const mediaId = primary[0];
    const projectId = isUuidLike(primary[1]) ? primary[1] : undefined;
    let assetId;
    if (isUuidLike(primary[2])) {
      assetId = primary[2];
    } else if (Array.isArray(payload[1]) && isUuidLike(payload[1][0])) {
      assetId = payload[1][0];
    } else if (
      typeof primary[2] === "string" &&
      primary[2].length > 0 &&
      primary[2] !== mediaId &&
      primary[2] !== projectId
    ) {
      assetId = primary[2];
    } else if (Array.isArray(payload[1]) && typeof payload[1][0] === "string" && payload[1][0].length > 0) {
      assetId = payload[1][0];
    }
    return {
      mediaId,
      ...(assetId ? { assetId } : {}),
      ...(projectId ? { projectId } : {})
    };
  }
  const uuids = collectUuids(payload);
  if (uuids.length === 0) return null;
  return {
    mediaId: uuids[0],
    ...(uuids.length >= 3 ? { assetId: uuids[2] } : {}),
    ...(uuids.length >= 2 ? { projectId: uuids[1] } : {})
  };
}

function canonicalHeaderName(name) {
  const lower = name.toLowerCase();
  const known = WEBCHANNEL_AUTH_HEADER_NAMES.find((h) => h.toLowerCase() === lower);
  if (known) return known;
  return lower
    .split("-")
    .map((part) => (part ? part[0].toUpperCase() + part.slice(1) : part))
    .join("-");
}

export function parseHttpHeadersParam(rawValue) {
  const out = {};
  for (const rawLine of rawValue.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const idx = line.indexOf(":");
    if (idx <= 0) continue;
    const name = line.slice(0, idx).trim();
    const value = line.slice(idx + 1).trim();
    if (name) out[canonicalHeaderName(name)] = value;
  }
  return out;
}

export function serializeHttpHeadersParam(headers) {
  return Object.entries(headers)
    .filter(([name, value]) => name && typeof value === "string" && value.length > 0)
    .map(([name, value]) => `${name}: ${value}`)
    .join("\r\n");
}

const SAPISID_COOKIE_SCHEMES = [
  { scheme: "SAPISIDHASH", cookieName: "SAPISID" },
  { scheme: "SAPISID1PHASH", cookieName: "__Secure-1PAPISID" },
  { scheme: "SAPISID3PHASH", cookieName: "__Secure-3PAPISID" }
];

export function parseCookieHeader(cookieHeader) {
  const out = {};
  if (!cookieHeader) return out;
  for (const rawPart of cookieHeader.split(";")) {
    const part = rawPart.trim();
    if (!part) continue;
    const eqIdx = part.indexOf("=");
    if (eqIdx <= 0) continue;
    const name = part.slice(0, eqIdx).trim();
    const value = part.slice(eqIdx + 1).trim();
    if (name && value) out[name] = value;
  }
  return out;
}

export function isSapisidAuthorization(authHeader) {
  return typeof authHeader === "string" && /\bSAPISID(?:1P|3P)?HASH\b/.test(authHeader);
}

export function extractSapisidHashTimestamp(authHeader) {
  if (typeof authHeader !== "string") return null;
  const match = /\bSAPISID(?:1P|3P)?HASH\s+(\d{9,11})_[0-9a-f]{40}\b/i.exec(authHeader);
  if (!match || !match[1]) return null;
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

export async function refreshSapisidAuthorization(input) {
  const cookies = parseCookieHeader(input.cookieHeader);
  const unixSec = Math.floor(input.nowSec ?? Date.now() / 1e3);
  const parts = [];
  const schemes = [];
  for (const { scheme, cookieName } of SAPISID_COOKIE_SCHEMES) {
    const cookieVal = cookies[cookieName];
    if (!cookieVal) continue;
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

export function parseFlowChannelUrl(rawUrl) {
  let url;
  try {
    url = new URL(rawUrl, FLOW_ORIGIN);
  } catch {
    return null;
  }
  if (url.origin !== FLOW_WEBCHANNEL_ORIGIN || url.pathname !== FLOW_WEBCHANNEL_PATH) {
    return null;
  }
  const headerParam =
    url.searchParams.get("$httpHeaders") ?? url.searchParams.get("%24httpHeaders");
  const httpHeaders = headerParam ? parseHttpHeadersParam(headerParam) : {};
  const seed = {
    baseUrl: `${url.origin}${url.pathname}`,
    httpHeaders,
    observedUrl: url.href
  };
  const gsessionId = url.searchParams.get("gsessionid");
  if (gsessionId) seed.gsessionId = gsessionId;
  const sid = url.searchParams.get("SID");
  if (sid) seed.sid = sid;
  const cver = url.searchParams.get("CVER");
  if (cver) seed.cver = cver;
  const ver = url.searchParams.get("VER");
  if (ver) seed.ver = ver;
  return seed;
}

export function isFlowChannelUrl(rawUrl) {
  try {
    const url = new URL(rawUrl, FLOW_ORIGIN);
    return url.origin === FLOW_WEBCHANNEL_ORIGIN && url.pathname === FLOW_WEBCHANNEL_PATH;
  } catch {
    return false;
  }
}

export function randomZx(random = Math.random) {
  const alphabet = "abcdefghijklmnopqrstuvwxyz0123456789";
  let out = "";
  for (let i = 0; i < 13; i++) {
    out += alphabet[Math.floor(random() * alphabet.length) % alphabet.length];
  }
  return out;
}

export function buildFlowChannelCreateUrl(seed, rid, zx) {
  const params = new URLSearchParams();
  params.set("VER", seed.ver ?? "8");
  params.set("RID", String(rid));
  params.set("CVER", seed.cver ?? "22");
  params.set("X-HTTP-Session-Id", "gsessionid");
  const headerParam = serializeHttpHeadersParam(seed.httpHeaders);
  if (headerParam) params.set("$httpHeaders", headerParam);
  params.set("zx", zx);
  params.set("t", "1");
  return `${seed.baseUrl}?${params.toString()}`;
}

export function buildFlowChannelSendUrl(seed, target) {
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

export function buildFlowChannelPollUrl(seed, target) {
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

export function buildFlowChannelSendBody(payload, requestIndex = 0) {
  const params = new URLSearchParams();
  params.set("count", "1");
  params.set("ofs", "0");
  params.set(`req${requestIndex}___data__`, JSON.stringify(payload));
  return params.toString();
}

function scanJsonValueEnd(text, start) {
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === "[" || ch === "{") depth++;
    else if (ch === "]" || ch === "}") {
      depth--;
      if (depth === 0) return i + 1;
      if (depth < 0) return -1;
    }
  }
  return -1;
}

export function splitFramedChunks(raw, isFirstChunk = false) {
  const text = isFirstChunk ? raw.replace(/^\)\]\}'\s*\n?/, "") : raw;
  const chunks = [];
  const lengthRe = /\d+\r?\n/y;
  let cursor = 0;
  while (cursor < text.length) {
    let probe = cursor;
    while (probe < text.length && /\s/.test(text[probe])) probe++;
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
    chunks.push({ value: value.value, declaredLength, text: text.slice(payloadStart, end) });
    cursor = end;
  }
  return { chunks, rest: text.slice(cursor) };
}

export function parseWebChannelFrames(raw, isFirstChunk = false) {
  const { chunks, rest } = splitFramedChunks(raw, isFirstChunk);
  const frames = chunks.map((chunk) => chunk.value);
  if (frames.length === 0 && rest.trim().length > 0) {
    const whole = tryParseJson(isFirstChunk ? raw.replace(/^\)\]\}'\s*\n?/, "") : raw);
    if (whole.ok) return { frames: [whole.value], rest: "" };
  }
  return { frames, rest };
}

export function parseWebChannelSessionId(text, responseHeaders) {
  if (responseHeaders) {
    for (const [key, value] of Object.entries(responseHeaders)) {
      if ((key.toLowerCase() === "x-http-session-id" || key.toLowerCase() === "x-http-sessionid") && value) {
        return value;
      }
    }
  }
  const control = /\["c"\s*,\s*"([^"\s]+)"/.exec(text);
  if (control) return control[1] ?? null;
  const direct = /gsessionid=([A-Za-z0-9_-]{8,})/.exec(text);
  if (direct) return direct[1] ?? null;
  const { frames } = parseWebChannelFrames(text, true);
  for (const frame of frames) {
    let found = null;
    walkJson(frame, (node) => {
      if (Array.isArray(node) && node[0] === "c" && typeof node[1] === "string") {
        found = node[1];
        return false;
      }
      return undefined;
    });
    if (found) return found;
  }
  return null;
}

export function buildCreationAgentPayload(input) {
  const project = input.projectId.startsWith("projects/")
    ? input.projectId
    : `projects/${input.projectId}`;
  const refIds = (input.refMediaIds ?? []).filter((id) => typeof id === "string" && id.length > 0);
  const contentSlot =
    refIds.length > 0 ? [[[[input.prompt]]], refIds.map((id) => [id])] : [[[[input.prompt]]]];
  return [
    [input.chatId, contentSlot, null, null, null, 1],
    null,
    null,
    null,
    null,
    [project, null, [input.recaptchaToken, 1], null, null, 1]
  ];
}

export function collectUuids(value) {
  const out = [];
  const seen = new Set();
  walkJson(value, (node) => {
    if (isUuidLike(node) && !seen.has(node)) {
      seen.add(node);
      out.push(node);
    }
    return undefined;
  });
  return out;
}

export function collectUrls(value) {
  const out = [];
  const seen = new Set();
  walkJson(value, (node) => {
    if (typeof node === "string" && node.length <= 2048 && URL_RE.test(node) && !seen.has(node)) {
      seen.add(node);
      out.push(node);
    }
    return undefined;
  });
  return out;
}

export function flowAsbDownloadUrl(url) {
  const match = ASB_URL_RE.exec(url);
  if (!match || !match[1]) return null;
  return `https://flow.google.com/asb/${match[1]}=d`;
}

export function lh3OriginalUrl(url) {
  const asbMatch = ASB_URL_RE.exec(url);
  if (asbMatch && asbMatch[1]) {
    return `https://lh3.googleusercontent.com/asb/${asbMatch[1]}=s0`;
  }
  if (!url.startsWith("https://lh3.googleusercontent.com/")) return null;
  const match = /^(https:\/\/lh3\.googleusercontent\.com\/[^=?#]+)(?:=[^?#]*)?$/i.exec(url);
  if (!match || !match[1]) return null;
  return `${match[1]}=s0`;
}

export function buildFlowDownloadCandidates(input) {
  const urls = (
    Array.isArray(input)
      ? input
      : input.urls?.length
        ? input.urls
        : input.url
          ? [input.url]
          : []
  ).filter((url) => typeof url === "string" && url.length > 0);
  if (urls.length === 0) return [];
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
    if (asbDownload) tier2FlowAsbDownload.push(asbDownload);
    const lh3Orig = lh3OriginalUrl(url);
    if (lh3Orig) tier3Lh3Original.push(lh3Orig);
    tier4Fallbacks.push(url);
  }
  return Array.from(
    new Set([...tier1FlowContent, ...tier2FlowAsbDownload, ...tier3Lh3Original, ...tier4Fallbacks])
  );
}

function asAssetImageUrl(url) {
  return (
    url.startsWith("https://lh3.googleusercontent.com/") ||
    url.startsWith("https://flow-content.google/") ||
    url.startsWith("https://flow.google.com/asb/")
  );
}

function isTimestampPair(node) {
  if (!Array.isArray(node) || node.length !== 2) return false;
  const secRaw = node[0];
  const nanos = node[1];
  const sec =
    typeof secRaw === "number"
      ? secRaw
      : typeof secRaw === "string" && /^\d{10}$/.test(secRaw)
        ? Number(secRaw)
        : NaN;
  if (!Number.isInteger(sec) || sec < 1e9 || sec > 4102444800) return false;
  return typeof nanos === "number" && Number.isInteger(nanos) && nanos >= 0 && nanos < 1e9;
}

function isDimensionPair(node) {
  if (!Array.isArray(node) || node.length !== 2) return false;
  const [w, h] = node;
  if (typeof w !== "number" || typeof h !== "number" || !Number.isInteger(w) || !Number.isInteger(h)) {
    return false;
  }
  if (w < 64 || w > 16384 || h < 64 || h > 16384) return false;
  return Math.max(w, h) / Math.min(w, h) <= 8;
}

function extractBestDimensionsAndBytes(root) {
  let bestWidth;
  let bestHeight;
  let bestArea = 0;
  let bestBytes;
  const stack = [root];
  while (stack.length > 0) {
    const cur = stack.pop();
    if (isTimestampPair(cur)) continue;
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
      if (bestBytes === undefined || cur > bestBytes) bestBytes = cur;
      continue;
    }
    if (Array.isArray(cur)) {
      for (let i = cur.length - 1; i >= 0; i--) stack.push(cur[i]);
    } else if (cur && typeof cur === "object") {
      const values = Object.values(cur);
      for (let i = values.length - 1; i >= 0; i--) stack.push(values[i]);
    }
  }
  return {
    ...(bestWidth !== undefined && bestHeight !== undefined
      ? { width: bestWidth, height: bestHeight }
      : {}),
    ...(bestBytes !== undefined ? { bytes: bestBytes } : {})
  };
}

function findMime(value) {
  let mime;
  walkJson(value, (node) => {
    if (typeof node === "string" && MIME_RE.test(node)) {
      mime = node;
      return false;
    }
    return undefined;
  });
  return mime;
}

export function collectMediaRecords(value) {
  const out = [];
  const seen = new Set();
  walkJson(value, (node) => {
    if (!Array.isArray(node)) return undefined;
    const head = node[0];
    if (!isUuidLike(head) || seen.has(head)) return undefined;
    const rawUrls = collectUrls(node).filter(asAssetImageUrl);
    if (rawUrls.length === 0) return undefined;
    const urls = [
      ...rawUrls.filter((u) => u.startsWith("https://flow-content.google/")),
      ...rawUrls.filter((u) => !u.startsWith("https://flow-content.google/"))
    ];
    const record = { mediaId: head, urls, url: urls[0] };
    if (isUuidLike(node[1])) record.projectId = node[1];
    if (isUuidLike(node[2])) record.turnId = node[2];
    const extracted = extractBestDimensionsAndBytes(node);
    if (extracted.width !== undefined && extracted.height !== undefined) {
      record.width = extracted.width;
      record.height = extracted.height;
    }
    if (extracted.bytes !== undefined) record.bytes = extracted.bytes;
    const mime = findMime(node);
    if (mime) record.mimeType = mime;
    seen.add(head);
    out.push(record);
    return undefined;
  });
  return out;
}

export function collectProjects(value) {
  const out = [];
  const seen = new Set();
  walkJson(value, (node) => {
    if (!Array.isArray(node)) return undefined;
    if (!isUuidLike(node[0]) || seen.has(node[0])) return undefined;
    const meta = node[1];
    if (!Array.isArray(meta) || typeof meta[0] !== "string") return undefined;
    seen.add(node[0]);
    out.push({ projectId: node[0], title: meta[0] });
    return undefined;
  });
  return out;
}

export function buildBatchexecuteRequest(input) {
  let url;
  try {
    url = input.urlTemplate
      ? new URL(input.urlTemplate)
      : new URL(`${FLOW_BATCHEXECUTE_PATH}?rpcids=x`, FLOW_ORIGIN);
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
  if (!url.searchParams.get("hl")) url.searchParams.set("hl", input.locale ?? "en");
  url.searchParams.set("_reqid", String(input.reqId ?? Math.floor(1e5 + Math.random() * 8999999)));
  if (!url.searchParams.get("rt")) url.searchParams.set("rt", "c");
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
  if (raw === null || raw === undefined) return null;
  let grpcCode;
  if (Array.isArray(raw) && typeof raw[0] === "number" && Number.isInteger(raw[0])) {
    grpcCode = raw[0];
  } else if (typeof raw === "number" && Number.isInteger(raw)) {
    grpcCode = raw;
  }
  const reasons = [];
  const seen = new Set();
  const addReason = (value) => {
    if (typeof value !== "string") return;
    const trimmed = value.trim();
    if (!trimmed || seen.has(trimmed)) return;
    seen.add(trimmed);
    reasons.push(trimmed);
  };
  walkJson(raw, (node) => {
    if (!Array.isArray(node) || node.length < 2) return undefined;
    if (typeof node[0] === "string" && node[0].includes("ErrorInfo")) {
      const detail = node[1];
      if (typeof detail === "string") addReason(detail);
      else if (Array.isArray(detail)) {
        for (const item of detail) {
          if (typeof item === "string") addReason(item);
          else if (Array.isArray(item)) {
            for (const nested of item) addReason(nested);
          }
        }
      }
    }
    return undefined;
  });
  if (reasons.length === 0 && Array.isArray(raw) && typeof raw[1] === "string") {
    addReason(raw[1]);
  }
  return { rpcId, ...(grpcCode !== undefined ? { grpcCode } : {}), reasons, raw };
}

export function parseBatchexecuteResponse(rawText) {
  const stripped = rawText.replace(/^\)\]\}'\s*\n?/, "");
  const chunks = [];
  const { frames } = parseWebChannelFrames(stripped, true);
  chunks.push(...frames);
  if (chunks.length === 0) {
    const whole = tryParseJson(stripped);
    if (whole.ok) chunks.push(whole.value);
  }
  const payloads = [];
  const rpcErrors = [];
  const errors = [];
  for (const chunk of chunks) {
    walkJson(chunk, (node) => {
      if (!Array.isArray(node)) return undefined;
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
        if (rpcError) rpcErrors.push(rpcError);
      } else if (node[0] === "e") {
        errors.push(node);
      }
      return undefined;
    });
  }
  return { payloads, rpcErrors, errors, chunks };
}

export function findBatchPayload(response, rpcId) {
  const hit = response.payloads.find((entry) => entry.rpcId === rpcId);
  return hit ? hit.payload : undefined;
}

export function findBatchRpcError(response, rpcId) {
  return response.rpcErrors.find((entry) => entry.rpcId === rpcId);
}

export function extractAtTokenFromPageSource(source) {
  const direct = /"SNlM0e"\s*:\s*"([^"\\]+)"/.exec(source);
  if (direct) return direct[1] ?? null;
  const alt = /'SNlM0e'\s*:\s*'([^'\\]+)'/.exec(source);
  return alt ? alt[1] ?? null : null;
}

export function extractBuildLabelFromPageSource(source) {
  const direct = /"cfb2h"\s*:\s*"([^"\\]+)"/.exec(source);
  return direct ? direct[1] ?? null : null;
}

export function extractRecaptchaSiteKeyFromSrc(src) {
  if (!/recaptcha\/(enterprise|api)\.js/i.test(src)) return null;
  try {
    const url = new URL(src, FLOW_ORIGIN);
    const key = url.searchParams.get("render") ?? url.searchParams.get("k");
    return key && key.length > 8 ? key : null;
  } catch {
    return null;
  }
}

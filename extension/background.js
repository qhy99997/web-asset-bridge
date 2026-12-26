import { FlowSiteAdapter } from "./adapters/flow.js";
import { FlowMusicSiteAdapter } from "./adapters/flowmusic.js";
import { SiteAdapterRegistry } from "./adapters/registry.js";
import { ensureTabReadyForMessaging, reinjectSiteScripts } from "./adapters/tab-utils.js";
import {
  computeNextIdleKeepaliveMs,
  FLOW_KEEPALIVE_MESSAGE,
  IDLE_KEEPALIVE_MAX_MINUTES,
  IDLE_KEEPALIVE_MIN_MINUTES,
  NATIVE_HOST_NAME,
  PROTOCOL_VERSION
} from "./shared/constants.js";
import { createErrorPayload, ErrorCode, WabError } from "./shared/errors.js";
import {
  FLOW_ORIGIN,
  FLOW_WEBCHANNEL_ORIGIN,
  FLOW_WEBCHANNEL_PATH,
  parseFlowChannelUrl
} from "./shared/flow.js";
import { FLOWMUSIC_ORIGIN } from "./shared/flowmusic.js";
import {
  parseAndSanitizeBodyText,
  sanitizeCaptureEvent,
  sanitizeErrorDetails,
  sanitizeJsonValue
} from "./shared/sanitize.js";
import { isDaemonMessage } from "./shared/ws.js";

const DEFAULT_CONFIG = {
  host: "127.0.0.1",
  port: 18923,
  token: "",
  pairingMode: "unconfigured",
  captureMode: false,
  captures: [],
  lastError: null,
  idleKeepalive: true,
  lastKeepaliveAt: null,
  nextKeepaliveAt: null,
  lastKeepaliveStatus: null,
  lastKeepaliveMethod: null,
  lastKeepaliveDetail: null,
  lastKeepaliveDiagnostics: null
};

const MAX_LOCAL_CAPTURES = 200;
const KEEPALIVE_ALARM_NAME = "wab-keepalive";
const IDLE_KEEPALIVE_ALARM_NAME = "wab-idle-keepalive";
const RECONNECT_BACKOFF_MS = [1000, 2000, 3000, 5000];
const HEARTBEAT_INTERVAL_MS = 15_000;
const HEARTBEAT_TIMEOUT_MS = 38_000;
const CONNECTING_TIMEOUT_MS = 8_000;
const NATIVE_BOOTSTRAP_COOLDOWN_MS = 8_000;

const CAPTURE_TAB_URLS = [
  "https://flow.google.com/*",
  "https://labs.google/*",
  "https://www.flowmusic.app/*",
  "https://flowmusic.app/*"
];

const WEB_REQUEST_URLS = [
  "https://flow.google.com/*",
  "https://labs.google/*",
  "https://*.labs.google/*",
  "https://www.flowmusic.app/*",
  "https://flowmusic.app/*",
  "https://*.clients6.google.com/*",
  "https://*.googleapis.com/*",
  "https://*.google.com/*",
  "https://lh3.googleusercontent.com/*"
];

const AUDIO_EXT_RE = /\.(?:wav|mp3|m4a|ogg|flac)(?:$|\?)/i;
const STATIC_EXT_RE =
  /\.(?:js|mjs|cjs|css|map|woff2?|ttf|otf|eot|svg|png|jpe?g|webp|gif|ico|avif|mp4|webm|wasm)(?:$|\?)/i;
const WEB_REQUEST_NOISE_HOSTS = new Set([
  "fonts.googleapis.com",
  "firebaselogging-pa.googleapis.com",
  "firebaselogging.googleapis.com",
  "clientservices.googleapis.com",
  "optimizationguide-pa.googleapis.com",
  "firebaseinstallations.googleapis.com",
  "content-autofill.googleapis.com",
  "safebrowsing.googleapis.com",
  "update.googleapis.com",
  "play.googleapis.com",
  "play.google.com",
  "accounts.google.com",
  "www.google-analytics.com",
  "analytics.google.com",
  "region1.google-analytics.com",
  "www.googletagmanager.com",
  "www.gstatic.com",
  "fonts.gstatic.com",
  "ssl.gstatic.com",
  "csp.withgoogle.com",
  "ogads-pa.clients6.google.com",
  "waa-pa.clients6.google.com",
  "signaler-pa.clients6.google.com",
  "jnn-pa.googleapis.com"
]);

const FLOW_SEED_SESSION_KEY = "flowChannelSeed";
const FLOW_RECAPTCHA_HINT_SESSION_KEY = "flowRecaptchaHint";
const FLOWMUSIC_AUTH_SESSION_KEY = "flowMusicAuthSeed";
const EXPECTED_FLOW_SEED_BASE_URL = `${FLOW_WEBCHANNEL_ORIGIN}${FLOW_WEBCHANNEL_PATH}`;
const PENDING_WR_TTL_MS = 120_000;
const MAX_WR_RAW_BODY_BYTES = 25 * 1024 * 1024;

const flowTabIds = new Map();
const pendingWebRequests = new Map();
const activeJobs = new Map();
const siteRefreshTimers = new Map();
const inFlightSiteRefreshes = new Map();
const lastTabUpdatedRefreshAt = new Map();
let idleKeepaliveSchedulePromise = null;

let config = { ...DEFAULT_CONFIG };
let configLoaded = false;
let configLoadPromise = null;
let captureMutationQueue = Promise.resolve();
let ws = null;
let wsState = "disconnected";
let wsConnectStartedAt = 0;
let lastWsActivityAt = 0;
let reconnectAttempt = 0;
let reconnectTimer = null;
let heartbeatTimer = null;
let lastNativeBootstrapAt = 0;
let nativeHostState = { available: null, lastError: null, lastSyncAt: null };
let latestSiteStatuses = [];
let lastStatusCheckAt = 0;

const registry = new SiteAdapterRegistry();
registry.register(
  new FlowSiteAdapter({
    getChannelSeed: () => loadFlowSeed(),
    clearChannelSeed: () => clearFlowSeed()
  })
);
registry.register(
  new FlowMusicSiteAdapter({
    getAuthSeed: () => loadFlowMusicAuthSeed(),
    clearAuthSeed: () => clearFlowMusicAuthSeed()
  })
);

function getDaemonBaseUrl() {
  return `http://${config.host}:${config.port}`;
}

function getWsUrl() {
  return `ws://${config.host}:${config.port}/ws?token=${encodeURIComponent(config.token)}`;
}

async function loadConfigFromStorage() {
  const stored = await chrome.storage.local.get([
    "host",
    "port",
    "token",
    "pairingMode",
    "captureMode",
    "captures",
    "lastError",
    "idleKeepalive",
    "lastKeepaliveAt",
    "nextKeepaliveAt",
    "lastKeepaliveStatus",
    "lastKeepaliveMethod",
    "lastKeepaliveDetail",
    "lastKeepaliveDiagnostics"
  ]);
  config = {
    host: typeof stored.host === "string" && stored.host.trim() ? stored.host.trim() : "127.0.0.1",
    port:
      typeof stored.port === "number" && Number.isInteger(stored.port) && stored.port > 0
        ? stored.port
        : 18923,
    token: typeof stored.token === "string" ? stored.token.trim() : "",
    pairingMode:
      typeof stored.pairingMode === "string"
        ? stored.pairingMode
        : stored.token
          ? "manual"
          : "unconfigured",
    captureMode: Boolean(stored.captureMode),
    captures: Array.isArray(stored.captures) ? stored.captures : [],
    lastError: typeof stored.lastError === "string" ? stored.lastError : null,
    idleKeepalive: typeof stored.idleKeepalive === "boolean" ? stored.idleKeepalive : true,
    lastKeepaliveAt: typeof stored.lastKeepaliveAt === "string" ? stored.lastKeepaliveAt : null,
    nextKeepaliveAt: typeof stored.nextKeepaliveAt === "string" ? stored.nextKeepaliveAt : null,
    lastKeepaliveStatus: typeof stored.lastKeepaliveStatus === "string" ? stored.lastKeepaliveStatus : null,
    lastKeepaliveMethod: typeof stored.lastKeepaliveMethod === "string" ? stored.lastKeepaliveMethod : null,
    lastKeepaliveDetail: typeof stored.lastKeepaliveDetail === "string" ? stored.lastKeepaliveDetail : null,
    lastKeepaliveDiagnostics:
      stored.lastKeepaliveDiagnostics && typeof stored.lastKeepaliveDiagnostics === "object"
        ? stored.lastKeepaliveDiagnostics
        : null
  };
  configLoaded = true;
  return config;
}

function ensureConfigLoaded() {
  if (configLoaded) return Promise.resolve(config);
  if (!configLoadPromise) {
    configLoadPromise = loadConfigFromStorage().finally(() => {
      configLoadPromise = null;
    });
  }
  return configLoadPromise;
}

function enqueueCaptureMutation(fn) {
  const next = captureMutationQueue.then(fn, fn);
  captureMutationQueue = next.then(
    () => undefined,
    () => undefined
  );
  return next;
}

async function savePartialConfig(patch) {
  config = { ...config, ...patch };
  await chrome.storage.local.set(patch);
}

function setLastError(errMsg) {
  config.lastError = errMsg;
  void chrome.storage.local.set({ lastError: errMsg });
  void updateBadge();
}

async function updateBadge() {
  try {
    let text = "OFF";
    let color = "#6b7280";
    if (config.captureMode) {
      text = "REC";
      color = "#2563eb";
    } else if (wsState === "connected") {
      const anyReady = latestSiteStatuses.some((s) => s.ready);
      text = anyReady ? "OK" : "WAIT";
      color = anyReady ? "#16a34a" : "#d97706";
    } else if (wsState === "connecting") {
      text = "WAIT";
      color = "#d97706";
    } else if (config.lastError && config.token) {
      text = "ERR";
      color = "#dc2626";
    }
    await chrome.action.setBadgeText({ text });
    await chrome.action.setBadgeBackgroundColor({ color });
  } catch {
  }
}

function sendWs(message) {
  if (!ws || ws.readyState !== WebSocket.OPEN) return false;
  try {
    ws.send(JSON.stringify(message));
    return true;
  } catch {
    return false;
  }
}

// =========================================================================
// Native Messaging Auto-Pairing & Daemon Auto-Launch
// =========================================================================

async function bootstrapViaNativeHost(options = {}) {
  const force = Boolean(options.force);
  const startDaemon = options.startDaemon !== false;
  if (!force && Date.now() - lastNativeBootstrapAt < NATIVE_BOOTSTRAP_COOLDOWN_MS) {
    return { ok: false, skipped: true };
  }
  lastNativeBootstrapAt = Date.now();

  if (typeof chrome.runtime.sendNativeMessage !== "function") {
    nativeHostState = { available: false, lastError: "Native Messaging API unavailable.", lastSyncAt: null };
    return { ok: false, error: nativeHostState.lastError };
  }

  try {
    const reply = await chrome.runtime.sendNativeMessage(NATIVE_HOST_NAME, {
      type: "bootstrap",
      startDaemon
    });
    if (reply?.ok && typeof reply.token === "string" && reply.token.length >= 32) {
      const host = reply.host === "127.0.0.1" ? "127.0.0.1" : "127.0.0.1";
      const port =
        typeof reply.port === "number" && Number.isInteger(reply.port) && reply.port > 0
          ? reply.port
          : 18923;
      const changed =
        config.host !== host ||
        config.port !== port ||
        config.token !== reply.token ||
        config.pairingMode !== "native";
      if (changed) {
        await savePartialConfig({
          host,
          port,
          token: reply.token,
          pairingMode: "native",
          lastError: null
        });
      }
      nativeHostState = {
        available: true,
        lastError: null,
        lastSyncAt: new Date().toISOString()
      };
      return { ok: true, changed, reply };
    }
    const errMsg = reply?.error || "Native Messaging host returned invalid bootstrap payload.";
    nativeHostState = { available: false, lastError: errMsg, lastSyncAt: null };
    return { ok: false, error: errMsg };
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    nativeHostState = { available: false, lastError: errMsg, lastSyncAt: null };
    return { ok: false, error: errMsg };
  }
}

// =========================================================================
// Credential Session Storage (RAM-only chrome.storage.session)
// =========================================================================

function isValidStoredFlowSeed(value) {
  if (!value || typeof value !== "object") return false;
  if (typeof value.baseUrl !== "string" || value.baseUrl !== EXPECTED_FLOW_SEED_BASE_URL) return false;
  if (!value.httpHeaders || typeof value.httpHeaders !== "object") return false;
  const names = Object.keys(value.httpHeaders);
  return names.length > 0 && names.every((name) => typeof value.httpHeaders[name] === "string");
}

function isTrustedFlowTopFrameSender(sender) {
  if (sender.frameId !== 0) return false;
  try {
    return new URL(sender.url ?? "").origin === FLOW_ORIGIN;
  } catch {
    return false;
  }
}

async function saveFlowSeed(seed) {
  if (!isValidStoredFlowSeed(seed)) return false;
  try {
    const stored = {
      baseUrl: seed.baseUrl,
      httpHeaders: seed.httpHeaders,
      ...(typeof seed.cver === "string" ? { cver: seed.cver } : {}),
      ...(typeof seed.ver === "string" ? { ver: seed.ver } : {}),
      savedAt: Date.now()
    };
    await chrome.storage.session.set({ [FLOW_SEED_SESSION_KEY]: stored });
    return true;
  } catch {
    return false;
  }
}

async function loadFlowSeed() {
  try {
    const stored = await chrome.storage.session.get([FLOW_SEED_SESSION_KEY]);
    const value = stored[FLOW_SEED_SESSION_KEY];
    return isValidStoredFlowSeed(value) ? value : null;
  } catch {
    return null;
  }
}

async function clearFlowSeed() {
  try {
    await chrome.storage.session.remove([FLOW_SEED_SESSION_KEY]);
  } catch {
  }
}

async function saveFlowRecaptchaHint(rawHint) {
  if (!rawHint || typeof rawHint !== "object") return false;
  const siteKey = typeof rawHint.siteKey === "string" && rawHint.siteKey.trim().length > 8 ? rawHint.siteKey.trim() : null;
  const action = typeof rawHint.action === "string" && rawHint.action.trim().length > 0 ? rawHint.action.trim() : null;
  if (!siteKey && !action) return false;
  const prev = await loadFlowRecaptchaHint();
  const next = {
    siteKey: siteKey ?? prev?.siteKey ?? null,
    action: action ?? prev?.action ?? null,
    seenAt: Date.now()
  };
  try {
    await chrome.storage.session.set({ [FLOW_RECAPTCHA_HINT_SESSION_KEY]: next });
    return true;
  } catch {
    return false;
  }
}

async function loadFlowRecaptchaHint() {
  try {
    const stored = await chrome.storage.session.get([FLOW_RECAPTCHA_HINT_SESSION_KEY]);
    const val = stored[FLOW_RECAPTCHA_HINT_SESSION_KEY];
    return val && typeof val === "object" ? val : null;
  } catch {
    return null;
  }
}

function isValidStoredFlowMusicAuthSeed(value) {
  if (!value || typeof value !== "object") return false;
  return (
    value.origin === FLOWMUSIC_ORIGIN &&
    typeof value.authorization === "string" &&
    value.authorization.trim().length > 0
  );
}

function isTrustedFlowMusicTopFrameSender(sender) {
  if (sender.frameId !== 0) return false;
  try {
    return new URL(sender.url ?? "").origin === FLOWMUSIC_ORIGIN;
  } catch {
    return false;
  }
}

async function saveFlowMusicAuthSeed(seed) {
  if (!isValidStoredFlowMusicAuthSeed(seed)) return false;
  try {
    const existing = await loadFlowMusicAuthSeed();
    const trimmed = seed.authorization.trim();
    const changed = existing?.authorization !== trimmed;
    await chrome.storage.session.set({
      [FLOWMUSIC_AUTH_SESSION_KEY]: {
        origin: FLOWMUSIC_ORIGIN,
        authorization: trimmed,
        savedAt: Date.now()
      }
    });
    return changed;
  } catch {
    return false;
  }
}

async function loadFlowMusicAuthSeed() {
  try {
    const stored = await chrome.storage.session.get([FLOWMUSIC_AUTH_SESSION_KEY]);
    const value = stored[FLOWMUSIC_AUTH_SESSION_KEY];
    return isValidStoredFlowMusicAuthSeed(value) ? value : null;
  } catch {
    return null;
  }
}

async function clearFlowMusicAuthSeed() {
  try {
    await chrome.storage.session.remove([FLOWMUSIC_AUTH_SESSION_KEY]);
  } catch {
  }
}

async function pushFlowSeedToTabs(seed) {
  try {
    const tabs = await chrome.tabs.query({ url: ["https://flow.google.com/*"] });
    await Promise.all(
      tabs.map((tab) =>
        tab.id !== undefined
          ? chrome.tabs.sendMessage(tab.id, { type: "flow:push_seed", seed }, { frameId: 0 }).catch(() => {})
          : Promise.resolve()
      )
    );
  } catch {
  }
}

async function pushFlowMusicAuthToTabs(seed) {
  try {
    const tabs = await chrome.tabs.query({ url: ["https://www.flowmusic.app/*"] });
    await Promise.all(
      tabs.map((tab) =>
        tab.id !== undefined
          ? chrome.tabs.sendMessage(tab.id, { type: "flowmusic:push_auth", seed }, { frameId: 0 }).catch(() => {})
          : Promise.resolve()
      )
    );
  } catch {
  }
}

// =========================================================================
// Site Readiness & Tab Self-Healing
// =========================================================================

function detectSiteFromUrl(rawUrl) {
  if (!rawUrl) return "flow";
  try {
    const host = new URL(rawUrl).hostname.toLowerCase();
    if (host === "flowmusic.app" || host.endsWith(".flowmusic.app")) return "flowmusic";
  } catch {
  }
  return "flow";
}

function isCaptureTabUrl(url) {
  return (
    url.startsWith("https://flow.google.com/") ||
    url.startsWith("https://labs.google/") ||
    url.startsWith("https://www.flowmusic.app/") ||
    url.startsWith("https://flowmusic.app/")
  );
}

async function broadcastCaptureModeToTabs(enabled) {
  try {
    const tabs = await chrome.tabs.query({ url: CAPTURE_TAB_URLS });
    await Promise.all(
      tabs.map((tab) =>
        tab.id !== undefined
          ? chrome.tabs.sendMessage(tab.id, { type: "flow:set_capture_mode", enabled }).catch(() => {})
          : Promise.resolve()
      )
    );
  } catch {
  }
}

async function reinjectAllOpenSiteTabs() {
  try {
    const tabs = await chrome.tabs.query({ url: CAPTURE_TAB_URLS });
    await Promise.all(
      tabs.map(async (tab) => {
        if (tab.id === undefined || tab.discarded || !tab.url) return;
        await reinjectSiteScripts(tab.id, tab.url);
      })
    );
  } catch {
  }
}

async function refreshSiteStatuses(options = {}) {
  const key = `${options.site ?? "__all__"}:${options.autoRecover ? 1 : 0}:${options.autoOpen ? 1 : 0}:${options.allowReload ? 1 : 0}`;
  const existing = inFlightSiteRefreshes.get(key);
  if (existing) return existing;

  const task = (async () => {
    const checked = await registry.checkAllReadiness(options);
    if (options.site) {
      const bySite = new Map();
      for (const existingItem of latestSiteStatuses) bySite.set(existingItem.site, existingItem);
      for (const updated of checked) bySite.set(updated.site, updated);
      const ordered = [];
      for (const adapter of registry.list()) {
        const entry = bySite.get(adapter.siteId);
        if (entry) {
          ordered.push(entry);
          bySite.delete(adapter.siteId);
        }
      }
      for (const extra of bySite.values()) ordered.push(extra);
      latestSiteStatuses = ordered;
    } else {
      latestSiteStatuses = checked;
    }
    lastStatusCheckAt = Date.now();
    void updateBadge();
    return latestSiteStatuses;
  })().finally(() => {
    if (inFlightSiteRefreshes.get(key) === task) {
      inFlightSiteRefreshes.delete(key);
    }
  });
  inFlightSiteRefreshes.set(key, task);
  return task;
}

function enrichSitesWithKeepalive(sites) {
  return (sites ?? []).map((s) => {
    if (s.site !== "flow") return s;
    return {
      ...s,
      keepalive: {
        enabled: Boolean(config.idleKeepalive),
        rangeMinutes: [IDLE_KEEPALIVE_MIN_MINUTES, IDLE_KEEPALIVE_MAX_MINUTES],
        lastAt: config.lastKeepaliveAt ?? null,
        nextAt: config.nextKeepaliveAt ?? null,
        status: config.lastKeepaliveStatus ?? null,
        method: config.lastKeepaliveMethod ?? null,
        detail: config.lastKeepaliveDetail ?? null,
        ...(config.lastKeepaliveDiagnostics ? { diagnostics: config.lastKeepaliveDiagnostics } : {})
      }
    };
  });
}

async function sendStatusSnapshot(verifyAuth = true, site, extraOptions = {}) {
  const sites = await refreshSiteStatuses({
    ...(site ? { site } : {}),
    verifyAuth,
    autoRecover: extraOptions.autoRecover,
    autoOpen: extraOptions.autoOpen,
    allowReload: extraOptions.allowReload
  });
  const enrichedSites = enrichSitesWithKeepalive(sites);
  sendWs({
    type: "ext:status",
    protocolVersion: PROTOCOL_VERSION,
    captureMode: config.captureMode,
    sites: enrichedSites
  });
  return enrichedSites;
}

function scheduleSiteStatusRefresh(site, delayMs = 350) {
  const key = site ?? "__all__";
  const prev = siteRefreshTimers.get(key);
  if (prev) clearTimeout(prev);
  const timer = setTimeout(() => {
    siteRefreshTimers.delete(key);
    void ensureConfigLoaded().then(() => sendStatusSnapshot(true, site));
  }, delayMs);
  siteRefreshTimers.set(key, timer);
}

async function runFullRepair(options = {}) {
  await ensureConfigLoaded();
  const site = options.site;
  const autoOpen = options.autoOpen === true;

  // 1. Ensure daemon is alive & token synced via Native Messaging
  if (wsState !== "connected" || options.forceNativeSync) {
    await bootstrapViaNativeHost({ force: true, startDaemon: true });
    reconnectAttempt = 0;
    await connectWebSocket(wsState !== "connected");
    await new Promise((r) => setTimeout(r, 450));
  }

  // 2. Re-inject scripts into all existing Flow / Flow Music tabs
  await reinjectAllOpenSiteTabs();
  await new Promise((r) => setTimeout(r, 250));

  // 3. Re-probe & auto-recover (waking discarded tabs and optionally opening missing tabs)
  const sites = await sendStatusSnapshot(true, site, {
    autoRecover: true,
    autoOpen,
    allowReload: true
  });
  return sites;
}

// =========================================================================
// WebSocket Connection & Bidirectional Heartbeat Watchdog
// =========================================================================

function clearReconnectTimer() {
  if (reconnectTimer !== null) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
}

function scheduleReconnect() {
  clearReconnectTimer();
  if (!config.token) return;
  const idx = Math.min(reconnectAttempt, RECONNECT_BACKOFF_MS.length - 1);
  const delayMs = RECONNECT_BACKOFF_MS[idx] ?? 5000;
  reconnectAttempt++;
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    void connectWebSocket();
  }, delayMs);
}

function startHeartbeat() {
  if (heartbeatTimer !== null) clearInterval(heartbeatTimer);
  heartbeatTimer = setInterval(() => {
    const now = Date.now();
    if (ws && ws.readyState === WebSocket.CONNECTING) {
      if (wsConnectStartedAt > 0 && now - wsConnectStartedAt > CONNECTING_TIMEOUT_MS) {
        try {
          ws.close();
        } catch {
        }
        ws = null;
        wsState = "disconnected";
        setLastError("Connection handshake timed out; retrying...");
        scheduleReconnect();
      }
      return;
    }

    if (ws && ws.readyState === WebSocket.OPEN) {
      if (lastWsActivityAt > 0 && now - lastWsActivityAt > HEARTBEAT_TIMEOUT_MS) {
        try {
          ws.close(4001, "Heartbeat timeout");
        } catch {
        }
        ws = null;
        wsState = "disconnected";
        setLastError("Daemon heartbeat timed out; reconnecting...");
        void updateBadge();
        scheduleReconnect();
        return;
      }
      sendWs({ type: "ext:ping", protocolVersion: PROTOCOL_VERSION, ts: now });
      return;
    }

    if (config.token && wsState === "disconnected") {
      void connectWebSocket();
    }
  }, HEARTBEAT_INTERVAL_MS);
}

async function connectWebSocket(forceReset = false) {
  await ensureConfigLoaded();

  if (!config.token) {
    const boot = await bootstrapViaNativeHost({ startDaemon: true });
    if (!boot.ok || !config.token) {
      wsState = "disconnected";
      await updateBadge();
      return;
    }
  }

  if (forceReset && ws) {
    const old = ws;
    ws = null;
    wsState = "disconnected";
    try {
      old.close(1000, "Reconnecting");
    } catch {
    }
  }

  if (ws) {
    if (ws.readyState === WebSocket.OPEN) return;
    if (ws.readyState === WebSocket.CONNECTING) {
      if (Date.now() - wsConnectStartedAt < CONNECTING_TIMEOUT_MS) return;
      try {
        ws.close();
      } catch {
      }
      ws = null;
    }
  }

  clearReconnectTimer();
  wsState = "connecting";
  wsConnectStartedAt = Date.now();
  await updateBadge();
  startHeartbeat();

  let socket;
  try {
    socket = new WebSocket(getWsUrl());
  } catch (err) {
    wsState = "disconnected";
    setLastError(err instanceof Error ? err.message : "Invalid WebSocket URL");
    scheduleReconnect();
    return;
  }

  ws = socket;

  socket.addEventListener("open", () => {
    if (ws !== socket) return;
    wsState = "connected";
    lastWsActivityAt = Date.now();
    reconnectAttempt = 0;
    setLastError(null);
    startHeartbeat();

    // Send ext:hello IMMEDIATELY so daemon handshake never blocks on tab probes!
    const manifest = chrome.runtime.getManifest();
    sendWs({
      type: "ext:hello",
      protocolVersion: PROTOCOL_VERSION,
      extensionId: chrome.runtime.id,
      extensionVersion: manifest.version,
      userAgent: navigator.userAgent,
      captureMode: config.captureMode,
      sites: latestSiteStatuses
    });
    void updateBadge();

    // Stream live site statuses asynchronously right after hello
    void sendStatusSnapshot(true);
  });

  socket.addEventListener("message", (event) => {
    if (ws !== socket) return;
    lastWsActivityAt = Date.now();
    const rawText = typeof event.data === "string" ? event.data : "";
    if (rawText) void handleDaemonMessage(rawText);
  });

  socket.addEventListener("close", (event) => {
    if (ws !== socket) return;
    ws = null;
    wsState = "disconnected";
    if (event.code !== 1000 && event.code !== 4000) {
      setLastError(`守护进程连接已断开 (code ${event.code})，正在自动重连...`);
      // On failure, try native host bootstrap (auto-starts daemon or picks up rotated token)
      void bootstrapViaNativeHost({ startDaemon: true }).then((res) => {
        if (res.ok && res.changed) {
          reconnectAttempt = 0;
          void connectWebSocket();
        } else {
          scheduleReconnect();
        }
      });
    } else {
      scheduleReconnect();
    }
    void updateBadge();
  });

  socket.addEventListener("error", () => {
    if (ws !== socket) return;
    if (wsState !== "connected") {
      setLastError(`无法连接本地守护进程 ${config.host}:${config.port}，正在尝试自动拉起并重连...`);
    }
  });
}

async function handleDaemonMessage(rawText) {
  let parsed;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return;
  }
  if (!isDaemonMessage(parsed)) return;

  switch (parsed.type) {
    case "daemon:welcome": {
      if (parsed.captureMode !== config.captureMode) {
        await savePartialConfig({ captureMode: parsed.captureMode });
        await broadcastCaptureModeToTabs(parsed.captureMode);
        await updateBadge();
      }
      break;
    }
    case "daemon:ping": {
      sendWs({ type: "ext:pong", protocolVersion: PROTOCOL_VERSION, ts: parsed.ts });
      break;
    }
    case "daemon:pong":
      break;
    case "daemon:request_status": {
      const sites = enrichSitesWithKeepalive(
        await refreshSiteStatuses({
          site: parsed.site,
          verifyAuth: parsed.verifyAuth ?? true,
          autoRecover: true
        })
      );
      sendWs({
        type: "ext:status",
        protocolVersion: PROTOCOL_VERSION,
        captureMode: config.captureMode,
        sites
      });
      break;
    }
    case "daemon:repair": {
      await runFullRepair({
        site: parsed.site,
        autoOpen: parsed.autoOpen !== false
      });
      break;
    }
    case "daemon:set_capture_mode": {
      await ensureConfigLoaded();
      await savePartialConfig({ captureMode: parsed.enabled });
      if (parsed.enabled) await refreshFlowTabIndex();
      await broadcastCaptureModeToTabs(parsed.enabled);
      await updateBadge();
      await sendStatusSnapshot(false);
      break;
    }
    case "daemon:cancel_job": {
      const controller = activeJobs.get(parsed.jobId);
      if (controller) {
        controller.abort(parsed.reason ?? "Cancelled by daemon");
        activeJobs.delete(parsed.jobId);
      }
      break;
    }
    case "daemon:dispatch_job": {
      void executeDispatchedJob(parsed.job);
      break;
    }
  }
}

async function executeDispatchedJob(job) {
  const adapter = registry.get(job.site);
  if (!adapter) {
    sendWs({
      type: "ext:job_failed",
      protocolVersion: PROTOCOL_VERSION,
      jobId: job.id,
      error: createErrorPayload(
        ErrorCode.SITE_NOT_SUPPORTED,
        `No extension adapter registered for site "${job.site}".`
      )
    });
    return;
  }

  const controller = new AbortController();
  activeJobs.set(job.id, controller);
  const daemonBaseUrl = getDaemonBaseUrl();
  const token = config.token;

  try {
    const result = await adapter.executeJob(job, {
      daemonBaseUrl,
      token,
      signal: controller.signal,
      reportProgress: (stage, message, completedCount, totalCount) => {
        sendWs({
          type: "ext:job_progress",
          protocolVersion: PROTOCOL_VERSION,
          jobId: job.id,
          stage,
          ...(message ? { message } : {}),
          ...(completedCount !== undefined ? { completedCount } : {}),
          ...(totalCount !== undefined ? { totalCount } : {})
        });
      },
      fetchRefBytes: async (jobId, index) => {
        const res = await fetch(
          `${daemonBaseUrl}/internal/jobs/${encodeURIComponent(jobId)}/refs/${index}`,
          { method: "GET", headers: { Authorization: `Bearer ${token}` }, signal: controller.signal }
        );
        if (!res.ok) {
          throw new WabError(
            createErrorPayload(
              ErrorCode.INTERNAL_ERROR,
              `Failed to fetch reference ${index} from daemon (HTTP ${res.status}).`
            )
          );
        }
        return {
          bytes: new Uint8Array(await res.arrayBuffer()),
          mimeType: res.headers.get("content-type") ?? "application/octet-stream",
          filename: decodeURIComponent(res.headers.get("x-original-filename") ?? `ref-${index}.bin`)
        };
      },
      uploadArtifact: async (jobId, index, bytes, mimeType) => {
        const bodyCopy = new Uint8Array(bytes.byteLength);
        bodyCopy.set(bytes);
        const res = await fetch(
          `${daemonBaseUrl}/internal/jobs/${encodeURIComponent(jobId)}/artifacts?index=${index}`,
          {
            method: "POST",
            headers: {
              Authorization: `Bearer ${token}`,
              "Content-Type": mimeType ?? "application/octet-stream",
              "X-Artifact-Index": String(index)
            },
            body: bodyCopy,
            signal: controller.signal
          }
        );
        if (!res.ok) {
          throw new WabError(
            createErrorPayload(
              ErrorCode.INTERNAL_ERROR,
              `Failed to upload artifact ${index} to daemon (HTTP ${res.status}).`
            )
          );
        }
        return (await res.json()).artifact;
      }
    });

    setLastError(null);
    sendWs({
      type: "ext:job_complete",
      protocolVersion: PROTOCOL_VERSION,
      jobId: job.id,
      artifactCount: result.artifactCount,
      ...(result.metadata ? { metadata: result.metadata } : {})
    });
    scheduleSiteStatusRefresh(job.site, 300);
  } catch (err) {
    const wabErr = WabError.fromUnknown(err);
    const errorPayload = wabErr.toPayload();
    if (errorPayload.details !== undefined) {
      errorPayload.details = sanitizeErrorDetails(errorPayload.details);
    }
    const rawRetryAfter =
      errorPayload.details && typeof errorPayload.details.retryAfterMs === "number"
        ? errorPayload.details.retryAfterMs
        : undefined;
    const retryAfterMs =
      rawRetryAfter !== undefined && Number.isFinite(rawRetryAfter) && rawRetryAfter > 0
        ? Math.floor(rawRetryAfter)
        : undefined;
    setLastError(`[${errorPayload.code}] ${errorPayload.message}`);
    sendWs({
      type: "ext:job_failed",
      protocolVersion: PROTOCOL_VERSION,
      jobId: job.id,
      error: errorPayload,
      ...(retryAfterMs !== undefined ? { retryAfterMs } : {})
    });
  } finally {
    activeJobs.delete(job.id);
  }
}

// =========================================================================
// Passive Capture & Network-Layer Credential Harvesting
// =========================================================================

function handleIncomingCaptureEvent(rawEvent) {
  return enqueueCaptureMutation(async () => {
    await ensureConfigLoaded();
    if (!config.captureMode) return;
    const sanitized = sanitizeCaptureEvent(rawEvent);
    const updated = [sanitized, ...config.captures].slice(0, MAX_LOCAL_CAPTURES);
    await savePartialConfig({ captures: updated });
    const sentViaWs = sendWs({
      type: "ext:capture_event",
      protocolVersion: PROTOCOL_VERSION,
      event: sanitized
    });
    if (!sentViaWs && config.token) {
      try {
        await fetch(`${getDaemonBaseUrl()}/v1/captures`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${config.token}`,
            "Content-Type": "application/json"
          },
          body: JSON.stringify({ event: sanitized })
        });
      } catch {
      }
    }
  });
}

async function refreshFlowTabIndex() {
  try {
    const tabs = await chrome.tabs.query({ url: CAPTURE_TAB_URLS });
    flowTabIds.clear();
    for (const tab of tabs) {
      if (tab.id !== undefined && tab.url) flowTabIds.set(tab.id, tab.url);
    }
  } catch {
  }
}

function isFlowInitiator(initiator) {
  if (!initiator) return false;
  try {
    const host = new URL(initiator).hostname.toLowerCase();
    return (
      host === "flow.google.com" ||
      host === "labs.google" ||
      host.endsWith(".labs.google") ||
      host === "flowmusic.app" ||
      host.endsWith(".flowmusic.app")
    );
  } catch {
    return false;
  }
}

function shouldCaptureWebRequestUrl(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    const host = parsed.hostname.toLowerCase();
    const pathname = parsed.pathname;
    if (WEB_REQUEST_NOISE_HOSTS.has(host)) return { allowed: false, pathname };
    if (host.startsWith("firebaselogging") && host.endsWith(".googleapis.com")) {
      return { allowed: false, pathname };
    }
    if (host.endsWith(".gstatic.com") || host === "gstatic.com") return { allowed: false, pathname };
    if (pathname.includes("/recaptcha/") || pathname.startsWith("/log")) {
      return { allowed: false, pathname };
    }
    if (!AUDIO_EXT_RE.test(pathname)) {
      if (pathname.startsWith("/_next/static/") || STATIC_EXT_RE.test(pathname)) {
        return { allowed: false, pathname };
      }
    }
    const hostAllowed =
      host === "flow.google.com" ||
      host === "labs.google" ||
      host.endsWith(".labs.google") ||
      host === "flowmusic.app" ||
      host.endsWith(".flowmusic.app") ||
      host.endsWith(".clients6.google.com") ||
      host.endsWith(".googleapis.com") ||
      host.endsWith(".googleusercontent.com") ||
      host.endsWith(".google.com") ||
      (host.endsWith(".google") && host !== "google");
    return { allowed: hostAllowed, pathname };
  } catch {
    return { allowed: false, pathname: "" };
  }
}

function extractWebRequestBody(requestBody) {
  if (!requestBody) return undefined;
  if (requestBody.error) return `[WEBREQUEST_BODY_ERROR:${requestBody.error}]`;
  if (requestBody.formData) {
    const formObj = {};
    for (const [k, values] of Object.entries(requestBody.formData)) {
      formObj[k] = values.length === 1 ? values[0] : values;
    }
    return sanitizeJsonValue(formObj, 0);
  }
  if (requestBody.raw && requestBody.raw.length > 0) {
    let totalBytes = 0;
    const parts = [];
    for (const item of requestBody.raw) {
      if (item.bytes && item.bytes.byteLength > 0) {
        totalBytes += item.bytes.byteLength;
        if (totalBytes <= MAX_WR_RAW_BODY_BYTES) parts.push(new Uint8Array(item.bytes));
      }
    }
    if (totalBytes === 0) return undefined;
    if (totalBytes > MAX_WR_RAW_BODY_BYTES) {
      return `[BINARY_REQUEST_BODY:bytes=${totalBytes}:exceeds_limit]`;
    }
    const merged = new Uint8Array(totalBytes);
    let offset = 0;
    for (const part of parts) {
      merged.set(part, offset);
      offset += part.byteLength;
    }
    try {
      return parseAndSanitizeBodyText(new TextDecoder("utf-8", { fatal: true }).decode(merged));
    } catch {
      return `[BINARY_REQUEST_BODY:bytes=${totalBytes}]`;
    }
  }
  return undefined;
}

function pruneStalePendingWebRequests() {
  const cutoff = Date.now() - PENDING_WR_TTL_MS;
  for (const [reqId, item] of pendingWebRequests.entries()) {
    if (item.startedAt < cutoff) pendingWebRequests.delete(reqId);
  }
}

if (chrome.webRequest) {
  // 1) Network-layer Flow WebChannel credential harvest (immune to page script race!)
  chrome.webRequest.onBeforeRequest.addListener(
    (details) => {
      const seed = parseFlowChannelUrl(details.url);
      if (seed && Object.keys(seed.httpHeaders).length > 0) {
        const cleanSeed = {
          baseUrl: seed.baseUrl,
          httpHeaders: seed.httpHeaders,
          ...(seed.cver ? { cver: seed.cver } : {}),
          ...(seed.ver ? { ver: seed.ver } : {})
        };
        void saveFlowSeed(cleanSeed).then((saved) => {
          if (saved) {
            void pushFlowSeedToTabs(cleanSeed);
            scheduleSiteStatusRefresh("flow", 400);
          }
        });
      }
      return undefined;
    },
    { urls: [`${FLOW_WEBCHANNEL_ORIGIN}${FLOW_WEBCHANNEL_PATH}*`] }
  );

  // 2) Network-layer Flow Music Authorization header harvest (RAM-only, immune to reload race!)
  const handleFlowMusicSendHeaders = (details) => {
    const headers = details.requestHeaders ?? [];
    for (const h of headers) {
      if (h.name?.toLowerCase() === "authorization" && typeof h.value === "string" && h.value.trim()) {
        const seed = { origin: FLOWMUSIC_ORIGIN, authorization: h.value.trim() };
        void saveFlowMusicAuthSeed(seed).then((changed) => {
          void pushFlowMusicAuthToTabs(seed);
          const fmStatus = latestSiteStatuses.find((s) => s.site === "flowmusic");
          if (changed || !fmStatus?.ready) {
            scheduleSiteStatusRefresh("flowmusic", 300);
          }
        });
        break;
      }
    }
  };
  try {
    chrome.webRequest.onSendHeaders.addListener(
      handleFlowMusicSendHeaders,
      { urls: [`${FLOWMUSIC_ORIGIN}/__api/*`] },
      ["requestHeaders", "extraHeaders"]
    );
  } catch {
    chrome.webRequest.onSendHeaders.addListener(
      handleFlowMusicSendHeaders,
      { urls: [`${FLOWMUSIC_ORIGIN}/__api/*`] },
      ["requestHeaders"]
    );
  }

  // 3) Optional sanitized capture logging (only active when captureMode === true)
  const wrFilter = {
    urls: WEB_REQUEST_URLS,
    types: ["xmlhttprequest", "media", "other", "websocket"]
  };
  chrome.webRequest.onBeforeRequest.addListener(
    (details) => {
      if (!config.captureMode) return undefined;
      const fromFlowTab = details.tabId >= 0 && flowTabIds.has(details.tabId);
      const fromFlowWorker = details.tabId === -1 && isFlowInitiator(details.initiator);
      if (!fromFlowTab && !fromFlowWorker) return undefined;
      const check = shouldCaptureWebRequestUrl(details.url);
      if (!check.allowed) return undefined;
      if (pendingWebRequests.size > 200) pruneStalePendingWebRequests();
      pendingWebRequests.set(details.requestId, {
        url: details.url,
        path: check.pathname,
        method: details.method || "GET",
        startedAt: Date.now(),
        requestBody: extractWebRequestBody(details.requestBody),
        pageUrl: fromFlowTab ? flowTabIds.get(details.tabId) : details.initiator,
        tabId: details.tabId,
        resourceType: details.type
      });
      return undefined;
    },
    wrFilter,
    ["requestBody"]
  );
  chrome.webRequest.onCompleted.addListener((details) => {
    const pending = pendingWebRequests.get(details.requestId);
    if (!pending) return;
    pendingWebRequests.delete(details.requestId);
    if (!config.captureMode) return;
    void handleIncomingCaptureEvent({
      recordedAt: new Date(pending.startedAt).toISOString(),
      site: detectSiteFromUrl(pending.pageUrl ?? details.initiator),
      source: "webRequest",
      method: pending.method,
      url: pending.url,
      path: pending.path,
      status: details.statusCode,
      durationMs: Math.max(0, Date.now() - pending.startedAt),
      ...(pending.requestBody !== undefined ? { requestBody: pending.requestBody } : {}),
      ...(pending.pageUrl ? { pageUrl: pending.pageUrl } : {}),
      note: `wr_type=${pending.resourceType},tabId=${pending.tabId}`
    });
  }, wrFilter);
  chrome.webRequest.onErrorOccurred.addListener((details) => {
    const pending = pendingWebRequests.get(details.requestId);
    if (!pending) return;
    pendingWebRequests.delete(details.requestId);
    if (!config.captureMode) return;
    void handleIncomingCaptureEvent({
      recordedAt: new Date(pending.startedAt).toISOString(),
      site: detectSiteFromUrl(pending.pageUrl ?? details.initiator),
      source: "webRequest",
      method: pending.method,
      url: pending.url,
      path: pending.path,
      durationMs: Math.max(0, Date.now() - pending.startedAt),
      ...(pending.requestBody !== undefined ? { requestBody: pending.requestBody } : {}),
      ...(pending.pageUrl ? { pageUrl: pending.pageUrl } : {}),
      note: `wr_error=${details.error},type=${pending.resourceType},tabId=${pending.tabId}`
    });
  }, wrFilter);
}

// =========================================================================
// Popup State Builder (always fresh!)
// =========================================================================

async function fetchDaemonStatusForPopup() {
  if (!config.token) return null;
  try {
    const res = await fetch(`${getDaemonBaseUrl()}/v1/status`, {
      method: "GET",
      headers: { Authorization: `Bearer ${config.token}` },
      signal: AbortSignal.timeout(2500)
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

async function buildPopupState(options = {}) {
  const daemonStatus = await fetchDaemonStatusForPopup();
  const stale = Date.now() - lastStatusCheckAt > 1500;
  let sites = latestSiteStatuses;
  if (options.forceRefresh || stale || sites.length < 2) {
    sites = enrichSitesWithKeepalive(await refreshSiteStatuses({ verifyAuth: true, autoRecover: true }));
    if (wsState === "connected") {
      sendWs({
        type: "ext:status",
        protocolVersion: PROTOCOL_VERSION,
        captureMode: config.captureMode,
        sites
      });
    }
  }

  return {
    ok: true,
    extensionId: chrome.runtime.id,
    host: config.host,
    port: config.port,
    token: config.token,
    pairingMode: config.pairingMode,
    nativeHost: nativeHostState,
    wsState,
    connected: wsState === "connected",
    daemonOnline: Boolean(daemonStatus?.ok),
    daemonVersion: daemonStatus?.version ?? null,
    captureMode: config.captureMode,
    captureCount: config.captures.length,
    idleKeepalive: Boolean(config.idleKeepalive),
    lastKeepaliveAt: config.lastKeepaliveAt ?? null,
    nextKeepaliveAt: config.nextKeepaliveAt ?? null,
    lastKeepaliveStatus: config.lastKeepaliveStatus ?? null,
    lastKeepaliveMethod: config.lastKeepaliveMethod ?? null,
    lastKeepaliveDetail: config.lastKeepaliveDetail ?? null,
    keepaliveMessage: FLOW_KEEPALIVE_MESSAGE,
    idleKeepaliveRangeMinutes: [IDLE_KEEPALIVE_MIN_MINUTES, IDLE_KEEPALIVE_MAX_MINUTES],
    lastError: config.lastError,
    flowStatus: sites.find((s) => s.site === "flow") ?? null,
    flowMusicStatus: sites.find((s) => s.site === "flowmusic") ?? null,
    sites,
    activeJobs: daemonStatus?.activeJobs ?? [],
    queue: daemonStatus?.queue ?? {
      queued: 0,
      running: 0,
      completed: 0,
      failed: 0,
      cancelled: 0,
      total: 0
    }
  };
}

// =========================================================================
// Lifecycle Events & Message Router
// =========================================================================

function setupKeepaliveAlarm() {
  try {
    chrome.alarms.create(KEEPALIVE_ALARM_NAME, { periodInMinutes: 0.5 });
  } catch {
    try {
      chrome.alarms.create(KEEPALIVE_ALARM_NAME, { periodInMinutes: 1 });
    } catch {
    }
  }
}

async function scheduleIdleKeepaliveAlarm(options = {}) {
  if (idleKeepaliveSchedulePromise && !options.force) {
    return idleKeepaliveSchedulePromise;
  }
  const task = (async () => {
    await ensureConfigLoaded();
    if (!config.idleKeepalive) {
      try {
        await chrome.alarms.clear(IDLE_KEEPALIVE_ALARM_NAME);
      } catch {
      }
      if (config.nextKeepaliveAt !== null) {
        await savePartialConfig({ nextKeepaliveAt: null });
      }
      return null;
    }

    if (!options.force) {
      try {
        const existing = await chrome.alarms.get(IDLE_KEEPALIVE_ALARM_NAME);
        if (existing && typeof existing.scheduledTime === "number" && existing.scheduledTime > Date.now() + 5000) {
          const existingIso = new Date(existing.scheduledTime).toISOString();
          if (config.nextKeepaliveAt !== existingIso) {
            await savePartialConfig({ nextKeepaliveAt: existingIso });
          }
          return existingIso;
        }
      } catch {
      }
    }

    const delayMs =
      typeof options.delayMs === "number" && Number.isFinite(options.delayMs) && options.delayMs >= 60_000
        ? Math.round(options.delayMs)
        : computeNextIdleKeepaliveMs(IDLE_KEEPALIVE_MIN_MINUTES, IDLE_KEEPALIVE_MAX_MINUTES);
    const when = Date.now() + delayMs;
    const nextIso = new Date(when).toISOString();
    try {
      chrome.alarms.create(IDLE_KEEPALIVE_ALARM_NAME, { when });
    } catch {
    }
    await savePartialConfig({ nextKeepaliveAt: nextIso });
    return nextIso;
  })().finally(() => {
    if (idleKeepaliveSchedulePromise === task) {
      idleKeepaliveSchedulePromise = null;
    }
  });
  idleKeepaliveSchedulePromise = task;
  return task;
}

async function runIdleKeepaliveTick(options = {}) {
  const manual = Boolean(options.manual);
  const preferDom = Boolean(options.preferDom);
  await ensureConfigLoaded();
  if (!manual && !config.idleKeepalive) {
    await scheduleIdleKeepaliveAlarm();
    return { ok: false, skipped: true, reason: "disabled", message: "保活开关已关闭。" };
  }

  // Always schedule the next 55–65 min randomized slot first so a transient failure never stops keepalive
  if (config.idleKeepalive) {
    await scheduleIdleKeepaliveAlarm({ force: true });
  }

  // Never interfere while jobs are running
  if (activeJobs.size > 0) {
    return { ok: false, skipped: true, reason: "jobs_active", message: "当前有生成任务运行中，本次保活跳过。" };
  }

  let pingResult = null;
  try {
    const tabs = await chrome.tabs.query({
      url: ["https://flow.google.com/*", "https://www.flowmusic.app/*", "https://flowmusic.app/*"]
    });
    for (const tab of tabs) {
      if (tab.id === undefined) continue;
      // Only wake sleeping/frozen background tabs; never disrupt an active tab the user is viewing
      if (!tab.active && (tab.discarded || tab.frozen)) {
        try {
          await ensureTabReadyForMessaging(tab, { allowReload: true });
        } catch {
        }
      }
    }

    const flowAdapter = registry.get("flow");
    if (flowAdapter && typeof flowAdapter.pingFlowAgent === "function") {
      try {
        pingResult = await flowAdapter.pingFlowAgent({
          message: FLOW_KEEPALIVE_MESSAGE,
          manual,
          preferDom
        });
      } catch (err) {
        const wabErr = WabError.fromUnknown(err);
        pingResult = {
          ok: false,
          skipped: false,
          reason: wabErr.code,
          message: wabErr.message,
          details: wabErr.details ?? null
        };
      }
    }

    let musicKeepaliveResult = null;
    const flowMusicAdapter = registry.get("flowmusic");
    if (flowMusicAdapter && typeof flowMusicAdapter.keepaliveFlowMusic === "function") {
      try {
        musicKeepaliveResult = await flowMusicAdapter.keepaliveFlowMusic({ manual });
      } catch (err) {
        const wabErr = WabError.fromUnknown(err);
        musicKeepaliveResult = {
          ok: false,
          skipped: false,
          refreshed: false,
          reason: wabErr.code,
          message: wabErr.message
        };
      }
    }

    if (pingResult?.reason === "tab_active_deferred" && config.idleKeepalive) {
      await scheduleIdleKeepaliveAlarm({ force: true, delayMs: 5 * 60_000 });
    }

    const nowIso = new Date().toISOString();
    const statusTag = pingResult?.ok
      ? `ok_${pingResult.method || "api"}`
      : pingResult?.skipped
        ? `skipped_${pingResult.reason || "idle"}`
        : "failed";
    const musicNote =
      musicKeepaliveResult?.refreshed || (musicKeepaliveResult && !musicKeepaliveResult.ok && !musicKeepaliveResult.skipped)
        ? ` ｜ ${musicKeepaliveResult.message}`
        : "";
    const combinedDetail = `${pingResult?.message ?? "已完成保活检查"}${musicNote}`;
    const diagnostics = pingResult
      ? sanitizeJsonValue({
          ok: Boolean(pingResult.ok),
          skipped: Boolean(pingResult.skipped),
          method: pingResult.method ?? null,
          reason: pingResult.reason ?? null,
          chatId: pingResult.chatId ?? null,
          reusedChat: pingResult.reusedChat ?? null,
          submittedVia: pingResult.submittedVia ?? null,
          replyPreview: pingResult.replyPreview ?? null,
          hasChannelSeed: pingResult.hasChannelSeed ?? null,
          elapsedMs: pingResult.elapsedMs ?? null,
          ...(musicKeepaliveResult ? { flowmusic: musicKeepaliveResult } : {}),
          ...(pingResult.details ? { details: sanitizeErrorDetails(pingResult.details) } : {})
        })
      : null;
    await savePartialConfig({
      lastKeepaliveAt: nowIso,
      lastKeepaliveStatus: statusTag,
      lastKeepaliveMethod: pingResult?.ok ? (pingResult.method ?? null) : null,
      lastKeepaliveDetail: combinedDetail,
      lastKeepaliveDiagnostics: diagnostics
    });
    await sendStatusSnapshot(true, undefined, { autoRecover: true });
    return {
      ...(pingResult ?? { ok: true, skipped: false }),
      message: combinedDetail,
      ...(musicKeepaliveResult ? { flowmusic: musicKeepaliveResult } : {})
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    await savePartialConfig({
      lastKeepaliveAt: new Date().toISOString(),
      lastKeepaliveStatus: "failed",
      lastKeepaliveMethod: null,
      lastKeepaliveDetail: msg,
      lastKeepaliveDiagnostics: sanitizeJsonValue({ ok: false, reason: "internal_error", message: msg })
    });
    await sendStatusSnapshot(false, "flow");
    return { ok: false, skipped: false, reason: "internal_error", message: msg };
  }
}

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === IDLE_KEEPALIVE_ALARM_NAME) {
    void runIdleKeepaliveTick();
    return;
  }
  if (alarm.name !== KEEPALIVE_ALARM_NAME) return;
  void ensureConfigLoaded().then(() => {
    const now = Date.now();
    const stuckConnecting =
      wsState === "connecting" && wsConnectStartedAt > 0 && now - wsConnectStartedAt > CONNECTING_TIMEOUT_MS;
    const silentOpen =
      wsState === "connected" && lastWsActivityAt > 0 && now - lastWsActivityAt > HEARTBEAT_TIMEOUT_MS;
    if (wsState === "disconnected" || stuckConnecting || silentOpen) {
      reconnectAttempt = 0;
      void connectWebSocket(true);
    }
  });
});

chrome.runtime.onInstalled.addListener(() => {
  setupKeepaliveAlarm();
  void ensureConfigLoaded()
    .then(() => scheduleIdleKeepaliveAlarm({ force: true }))
    .then(() => bootstrapViaNativeHost({ force: true, startDaemon: true }))
    .then(() => connectWebSocket(true))
    .then(() => reinjectAllOpenSiteTabs())
    .then(() => sendStatusSnapshot(true));
});

chrome.runtime.onStartup.addListener(() => {
  setupKeepaliveAlarm();
  void ensureConfigLoaded()
    .then(() => scheduleIdleKeepaliveAlarm())
    .then(() => bootstrapViaNativeHost({ force: true, startDaemon: true }))
    .then(() => connectWebSocket(true))
    .then(() => reinjectAllOpenSiteTabs());
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  const url = changeInfo.url ?? tab.url ?? "";
  if (isCaptureTabUrl(url)) flowTabIds.set(tabId, url);
  else if (changeInfo.url) flowTabIds.delete(tabId);

  if (changeInfo.status !== "complete") return;
  if (!isCaptureTabUrl(url)) return;

  const now = Date.now();
  const prevAt = lastTabUpdatedRefreshAt.get(tabId) ?? 0;
  if (now - prevAt < 3000) return;
  lastTabUpdatedRefreshAt.set(tabId, now);

  const site = detectSiteFromUrl(url);
  void ensureConfigLoaded().then(() => {
    void broadcastCaptureModeToTabs(config.captureMode);
    if (wsState !== "connected") {
      reconnectAttempt = 0;
      void connectWebSocket();
    }
    // Wait 650ms for SPA hydration & session credential restore before probing!
    scheduleSiteStatusRefresh(site, 650);
  });
});

chrome.tabs.onRemoved.addListener((tabId) => {
  const prevUrl = flowTabIds.get(tabId);
  flowTabIds.delete(tabId);
  lastTabUpdatedRefreshAt.delete(tabId);
  if (prevUrl) {
    scheduleSiteStatusRefresh(detectSiteFromUrl(prevUrl), 300);
  }
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  const msg = message;
  if (!msg || typeof msg.type !== "string") return false;
  if (msg.type.startsWith("popup:") && sender.tab) {
    sendResponse({ ok: false, error: "Untrusted popup message sender." });
    return false;
  }

  switch (msg.type) {
    case "flow:seed_harvested": {
      if (!isTrustedFlowTopFrameSender(sender)) {
        sendResponse({ ok: false, error: "Untrusted flow seed sender." });
        return false;
      }
      void saveFlowSeed(msg.seed).then(() => {
        scheduleSiteStatusRefresh("flow", 250);
        sendResponse({ ok: true });
      });
      return true;
    }
    case "flow:get_seed": {
      if (!isTrustedFlowTopFrameSender(sender)) {
        sendResponse({ ok: false, seed: null, error: "Untrusted flow seed requester." });
        return false;
      }
      void loadFlowSeed()
        .then((seed) => sendResponse({ ok: true, seed }))
        .catch(() => sendResponse({ ok: false, seed: null }));
      return true;
    }
    case "flow:recaptcha_hint_harvested": {
      if (!isTrustedFlowTopFrameSender(sender)) {
        sendResponse({ ok: false, error: "Untrusted recaptcha hint sender." });
        return false;
      }
      void saveFlowRecaptchaHint(msg.hint).then(() => sendResponse({ ok: true }));
      return true;
    }
    case "flow:get_recaptcha_hint": {
      if (!isTrustedFlowTopFrameSender(sender)) {
        sendResponse({ ok: false, hint: null, error: "Untrusted recaptcha hint requester." });
        return false;
      }
      void loadFlowRecaptchaHint()
        .then((hint) => sendResponse({ ok: true, hint }))
        .catch(() => sendResponse({ ok: false, hint: null }));
      return true;
    }
    case "flow:clear_seed": {
      if (!isTrustedFlowTopFrameSender(sender)) {
        sendResponse({ ok: false, error: "Untrusted flow seed clear sender." });
        return false;
      }
      void clearFlowSeed().then(() => {
        scheduleSiteStatusRefresh("flow", 250);
        sendResponse({ ok: true });
      });
      return true;
    }
    case "flowmusic:auth_harvested": {
      if (!isTrustedFlowMusicTopFrameSender(sender)) {
        sendResponse({ ok: false, error: "Untrusted Flow Music auth sender." });
        return false;
      }
      void saveFlowMusicAuthSeed(msg.seed).then((changed) => {
        const fmStatus = latestSiteStatuses.find((s) => s.site === "flowmusic");
        if (changed || !fmStatus?.ready) {
          scheduleSiteStatusRefresh("flowmusic", 250);
        }
        sendResponse({ ok: true });
      });
      return true;
    }
    case "flowmusic:get_auth": {
      if (!isTrustedFlowMusicTopFrameSender(sender)) {
        sendResponse({ ok: false, seed: null, error: "Untrusted Flow Music auth requester." });
        return false;
      }
      void loadFlowMusicAuthSeed()
        .then((seed) => sendResponse({ ok: true, seed }))
        .catch(() => sendResponse({ ok: false, seed: null }));
      return true;
    }
    case "flowmusic:clear_auth": {
      if (!isTrustedFlowMusicTopFrameSender(sender)) {
        sendResponse({ ok: false, error: "Untrusted Flow Music auth clear sender." });
        return false;
      }
      void clearFlowMusicAuthSeed().then(() => {
        scheduleSiteStatusRefresh("flowmusic", 250);
        sendResponse({ ok: true });
      });
      return true;
    }
    case "tab_heartbeat": {
      if (sender.frameId === 0 && sender.tab?.id !== undefined && typeof msg.url === "string") {
        flowTabIds.set(sender.tab.id, msg.url);
      }
      void ensureConfigLoaded()
        .then(() => {
          if (wsState === "disconnected") {
            reconnectAttempt = 0;
            void connectWebSocket();
          }
          sendResponse({ ok: true, captureMode: config.captureMode });
        })
        .catch(() => sendResponse({ ok: false }));
      return true;
    }
    case "capture_event": {
      if (configLoaded && !config.captureMode) {
        sendResponse({ ok: true, ignored: true });
        return false;
      }
      if (msg.event && typeof msg.event === "object") {
        void handleIncomingCaptureEvent(msg.event)
          .then(() => sendResponse({ ok: true }))
          .catch(() => sendResponse({ ok: false }));
        return true;
      }
      sendResponse({ ok: true });
      return false;
    }
    case "popup:get_state": {
      void ensureConfigLoaded()
        .then(() => captureMutationQueue)
        .then(async () => {
          if (wsState === "disconnected") {
            await bootstrapViaNativeHost({ startDaemon: true });
            await connectWebSocket();
            await new Promise((r) => setTimeout(r, 250));
          }
          return buildPopupState({ forceRefresh: Boolean(msg.forceRefresh) });
        })
        .then((state) => sendResponse(state))
        .catch((err) =>
          sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) })
        );
      return true;
    }
    case "popup:repair_all": {
      void ensureConfigLoaded()
        .then(() =>
          runFullRepair({
            site: typeof msg.site === "string" ? msg.site : undefined,
            autoOpen: Boolean(msg.autoOpen),
            forceNativeSync: true
          })
        )
        .then(() => buildPopupState({ forceRefresh: false }))
        .then((state) => sendResponse(state))
        .catch((err) =>
          sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) })
        );
      return true;
    }
    case "popup:save_config": {
      const host = typeof msg.host === "string" && msg.host.trim() ? msg.host.trim() : "127.0.0.1";
      const port = Number(msg.port);
      const token = typeof msg.token === "string" ? msg.token.trim() : "";
      if (host !== "127.0.0.1") {
        sendResponse({ ok: false, error: "安全限制：守护进程地址必须为 127.0.0.1。" });
        return false;
      }
      if (!Number.isInteger(port) || port < 1 || port > 65535) {
        sendResponse({ ok: false, error: "端口号无效。" });
        return false;
      }
      void ensureConfigLoaded()
        .then(() =>
          savePartialConfig({
            host,
            port,
            token,
            pairingMode: token ? "manual" : "unconfigured",
            lastError: null
          })
        )
        .then(async () => {
          reconnectAttempt = 0;
          await connectWebSocket(true);
          await new Promise((r) => setTimeout(r, 400));
          return buildPopupState({ forceRefresh: true });
        })
        .then((state) => sendResponse(state))
        .catch((err) =>
          sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) })
        );
      return true;
    }
    case "popup:verify_flow": {
      void ensureConfigLoaded()
        .then(() => sendStatusSnapshot(true, "flow", { autoRecover: true }))
        .then(() => buildPopupState({ forceRefresh: false }))
        .then((state) => sendResponse(state))
        .catch((err) =>
          sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) })
        );
      return true;
    }
    case "popup:open_flow": {
      void (async () => {
        try {
          const tabs = await chrome.tabs.query({ url: ["https://flow.google.com/*"] });
          if (tabs.length > 0 && tabs[0]?.id !== undefined) {
            await chrome.tabs.update(tabs[0].id, { active: true });
            if (tabs[0].windowId !== undefined) {
              await chrome.windows.update(tabs[0].windowId, { focused: true });
            }
          } else {
            await chrome.tabs.create({ url: "https://flow.google.com/" });
          }
          sendResponse({ ok: true });
        } catch (err) {
          sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) });
        }
      })();
      return true;
    }
    case "popup:verify_flowmusic": {
      void ensureConfigLoaded()
        .then(() => sendStatusSnapshot(true, "flowmusic", { autoRecover: true }))
        .then(() => buildPopupState({ forceRefresh: false }))
        .then((state) => sendResponse(state))
        .catch((err) =>
          sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) })
        );
      return true;
    }
    case "popup:open_flowmusic": {
      void (async () => {
        try {
          const tabs = await chrome.tabs.query({
            url: ["https://www.flowmusic.app/*", "https://flowmusic.app/*"]
          });
          const sorted = [...tabs].sort((a, b) => {
            const aWww = (a.url ?? "").startsWith(`${FLOWMUSIC_ORIGIN}/`) ? 1 : 0;
            const bWww = (b.url ?? "").startsWith(`${FLOWMUSIC_ORIGIN}/`) ? 1 : 0;
            return bWww - aWww;
          });
          if (sorted.length > 0 && sorted[0]?.id !== undefined) {
            await chrome.tabs.update(sorted[0].id, { active: true });
            if (sorted[0].windowId !== undefined) {
              await chrome.windows.update(sorted[0].windowId, { focused: true });
            }
          } else {
            await chrome.tabs.create({ url: `${FLOWMUSIC_ORIGIN}/` });
          }
          sendResponse({ ok: true });
        } catch (err) {
          sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) });
        }
      })();
      return true;
    }
    case "popup:set_idle_keepalive": {
      const enabled = Boolean(msg.enabled);
      void ensureConfigLoaded()
        .then(() => savePartialConfig({ idleKeepalive: enabled }))
        .then(() => scheduleIdleKeepaliveAlarm({ force: enabled }))
        .then(() => buildPopupState({ forceRefresh: false }))
        .then((state) => sendResponse(state))
        .catch((err) =>
          sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) })
        );
      return true;
    }
    case "popup:trigger_keepalive_now": {
      const preferDom = Boolean(msg.preferDom);
      void runIdleKeepaliveTick({ manual: true, preferDom })
        .then(async (keepaliveResult) => {
          const state = await buildPopupState({ forceRefresh: false });
          return { ...state, keepaliveResult };
        })
        .then((payload) => sendResponse(payload))
        .catch((err) =>
          sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) })
        );
      return true;
    }
    case "popup:set_capture_mode": {
      const enabled = Boolean(msg.enabled);
      void ensureConfigLoaded()
        .then(() => savePartialConfig({ captureMode: enabled }))
        .then(async () => {
          if (enabled) await refreshFlowTabIndex();
          await broadcastCaptureModeToTabs(enabled);
          await updateBadge();
          if (wsState === "connected") {
            await sendStatusSnapshot(false);
          } else if (config.token) {
            try {
              await fetch(`${getDaemonBaseUrl()}/v1/capture-mode`, {
                method: "POST",
                headers: {
                  Authorization: `Bearer ${config.token}`,
                  "Content-Type": "application/json"
                },
                body: JSON.stringify({ enabled })
              });
            } catch {
            }
          }
          return buildPopupState({ forceRefresh: false });
        })
        .then((state) => sendResponse(state))
        .catch((err) =>
          sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) })
        );
      return true;
    }
    case "popup:export_captures": {
      void ensureConfigLoaded()
        .then(() => captureMutationQueue)
        .then(() =>
          sendResponse({
            ok: true,
            exportedAt: new Date().toISOString(),
            count: config.captures.length,
            captures: config.captures
          })
        )
        .catch((err) =>
          sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) })
        );
      return true;
    }
    case "popup:clear_captures": {
      void enqueueCaptureMutation(async () => {
        await ensureConfigLoaded();
        await savePartialConfig({ captures: [] });
        if (config.token) {
          try {
            await fetch(`${getDaemonBaseUrl()}/v1/captures`, {
              method: "DELETE",
              headers: { Authorization: `Bearer ${config.token}` }
            });
          } catch {
          }
        }
        return buildPopupState({ forceRefresh: false });
      })
        .then((state) => sendResponse(state))
        .catch((err) =>
          sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) })
        );
      return true;
    }
    default:
      return false;
  }
});

// Service Worker boot
setupKeepaliveAlarm();
void refreshFlowTabIndex();
void ensureConfigLoaded().then(async () => {
  await scheduleIdleKeepaliveAlarm();
  await updateBadge();
  await bootstrapViaNativeHost({ startDaemon: true });
  await connectWebSocket();
});

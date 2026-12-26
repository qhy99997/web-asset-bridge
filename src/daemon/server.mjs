import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import { URL } from "node:url";
import { BUILTIN_SITE_KINDS, PROTOCOL_VERSION, WAB_VERSION } from "../protocol/constants.mjs";
import { createErrorPayload, ErrorCode, WabError } from "../protocol/errors.mjs";
import { isExtensionMessage } from "../protocol/ws.mjs";
import { CaptureStore } from "./captures.mjs";
import { DEFAULT_HOST, getCapturesDir, getLogFilePath, loadOrCreateConfig } from "./config.mjs";
import { DaemonLogger } from "./logger.mjs";
import { JobScheduler } from "./scheduler.mjs";
import { LoopbackWebSocketServer, WS_OPEN } from "./ws-server.mjs";

const MAX_JSON_BODY_BYTES = 2 * 1024 * 1024;
const MAX_BINARY_BODY_BYTES = 150 * 1024 * 1024;
const DEFAULT_HEARTBEAT_INTERVAL_MS = 15_000;
const DEFAULT_HEARTBEAT_TIMEOUT_MS = 38_000;
const FORBIDDEN_SITE_KEYS = new Set(["__proto__", "constructor", "prototype"]);

class PayloadTooLargeError extends WabError {
  constructor(maxBytes) {
    super(
      createErrorPayload(
        ErrorCode.INVALID_ARGS,
        `Request body exceeds maximum size of ${maxBytes} bytes.`
      )
    );
    this.name = "PayloadTooLargeError";
  }
}

function timingSafeEquals(a, b) {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function isAllowedWsOrigin(originHeader) {
  if (!originHeader || originHeader.trim() === "") return true;
  const normalized = originHeader.trim().toLowerCase();
  return normalized.startsWith("chrome-extension://") || normalized.startsWith("extension://");
}

function readStreamBytes(req, maxBytes) {
  return new Promise((resolve, reject) => {
    const rawContentLength = req.headers["content-length"];
    if (typeof rawContentLength === "string" && rawContentLength.trim().length > 0) {
      const declared = Number(rawContentLength);
      if (Number.isFinite(declared) && declared > maxBytes) {
        reject(new PayloadTooLargeError(maxBytes));
        req.resume();
        return;
      }
    }
    const chunks = [];
    let total = 0;
    req.on("data", (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new PayloadTooLargeError(maxBytes));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", (err) => reject(err));
  });
}

async function readJsonBody(req) {
  const buf = await readStreamBytes(req, MAX_JSON_BODY_BYTES);
  const text = buf.toString("utf8").trim();
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    throw new WabError(createErrorPayload(ErrorCode.INVALID_ARGS, "Invalid JSON request body."));
  }
}

function sendJson(res, statusCode, body) {
  const payload = JSON.stringify(body);
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(payload),
    "Cache-Control": "no-store"
  });
  res.end(payload);
}

function sendError(res, statusCode, err) {
  const wabErr = WabError.fromUnknown(err);
  sendJson(res, statusCode, { ok: false, error: wabErr.toPayload() });
}

export class DaemonServer {
  constructor(options = {}) {
    const loaded = options.config ? { config: options.config } : loadOrCreateConfig(options.wabHome);
    this.config = {
      ...loaded.config,
      host: DEFAULT_HOST,
      port: options.portOverride ?? loaded.config.port
    };
    this.boundPort = this.config.port;
    this.onShutdownRequested = options.onShutdownRequested;
    this.heartbeatIntervalMs = options.heartbeatIntervalMs ?? DEFAULT_HEARTBEAT_INTERVAL_MS;
    this.heartbeatTimeoutMs = options.heartbeatTimeoutMs ?? DEFAULT_HEARTBEAT_TIMEOUT_MS;
    this.startedAt = new Date().toISOString();
    this.startedAtMs = Date.now();
    this.captureMode = false;
    this.captureModeExplicitlySet = false;
    this.extSocket = null;
    this.extHelloReceived = false;
    this.lastExtActivityMs = 0;
    this.extInfo = {
      connected: false,
      captureMode: false,
      sites: Object.create(null)
    };
    this.heartbeatTimer = undefined;
    this.statusRefreshWaiters = new Set();
    this.closing = false;

    this.logger = new DaemonLogger(getLogFilePath(options.wabHome));
    this.captures = new CaptureStore(getCapturesDir(options.wabHome));
    this.scheduler = new JobScheduler({
      maxConcurrency: this.config.maxConcurrency,
      defaultOutDir: this.config.defaultOutDir,
      defaultTimeoutSec: this.config.defaultTimeoutSec,
      rateLimitCooldownMs: options.rateLimitCooldownMs,
      maxRateLimitRetries: options.maxRateLimitRetries,
      logger: this.logger,
      callbacks: {
        isExtensionConnected: () =>
          this.extSocket !== null && this.extSocket.readyState === WS_OPEN,
        isSiteSupported: (site) => this.isSiteSupported(site),
        isSiteKindSupported: (site, kind) => this.isSiteKindSupported(site, kind),
        dispatchJob: (payload) => this.dispatchJobToExtension(payload),
        cancelJobOnExtension: (jobId, reason) =>
          this.sendToExtension({
            type: "daemon:cancel_job",
            protocolVersion: PROTOCOL_VERSION,
            jobId,
            ...(reason ? { reason } : {})
          })
      }
    });

    this.wss = new LoopbackWebSocketServer();
    this.wss.on("connection", (ws) => this.handleWsConnection(ws));
    this.server = http.createServer((req, res) => {
      void this.handleHttpRequest(req, res);
    });
    this.server.on("upgrade", (req, socket, head) => {
      this.handleWsUpgrade(req, socket, head);
    });
  }

  async start() {
    await new Promise((resolve, reject) => {
      const onError = (err) => {
        this.server.off("listening", onListening);
        reject(err);
      };
      const onListening = () => {
        this.server.off("error", onError);
        resolve();
      };
      this.server.once("error", onError);
      this.server.once("listening", onListening);
      this.server.listen(this.config.port, DEFAULT_HOST);
    });

    const address = this.server.address();
    if (address && typeof address === "object") {
      this.boundPort = address.port;
    }

    this.heartbeatTimer = setInterval(() => {
      this.runHeartbeatTick();
    }, this.heartbeatIntervalMs);
    this.heartbeatTimer.unref?.();

    this.logger.info("daemon_started", {
      host: DEFAULT_HOST,
      port: this.boundPort,
      pid: process.pid,
      version: WAB_VERSION
    });
    return { host: DEFAULT_HOST, port: this.boundPort };
  }

  runHeartbeatTick() {
    const ws = this.extSocket;
    if (!ws || ws.readyState !== WS_OPEN) return;

    const silentMs = Date.now() - this.lastExtActivityMs;
    if (this.lastExtActivityMs > 0 && silentMs > this.heartbeatTimeoutMs) {
      this.logger.warn("extension_ws_heartbeat_timeout", {
        silentMs,
        timeoutMs: this.heartbeatTimeoutMs
      });
      ws.terminate();
      return;
    }

    try {
      ws.ping("wab");
    } catch {
    }
    this.sendToExtension({
      type: "daemon:ping",
      protocolVersion: PROTOCOL_VERSION,
      ts: Date.now()
    });
  }

  async stop() {
    if (this.closing) return;
    this.closing = true;
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = undefined;
    }
    this.scheduler.dispose();
    if (this.extSocket) {
      try {
        this.extSocket.close(1001, "Daemon shutting down");
      } catch {
      }
      this.extSocket = null;
    }
    await new Promise((resolve) => this.wss.close(() => resolve()));
    await new Promise((resolve) => this.server.close(() => resolve()));
    this.logger.info("daemon_stopped", { pid: process.pid });
  }

  getPort() {
    return this.boundPort;
  }

  getStatus() {
    const sitesWithCooldown = {};
    for (const [site, status] of Object.entries(this.extInfo.sites)) {
      const cooldownUntil = this.scheduler.getSiteCooldownUntil(site);
      sitesWithCooldown[site] = {
        ...status,
        ...(cooldownUntil ? { cooldownUntil } : {})
      };
    }
    return {
      ok: true,
      version: WAB_VERSION,
      pid: process.pid,
      host: DEFAULT_HOST,
      port: this.boundPort,
      startedAt: this.startedAt,
      uptimeSec: Math.floor((Date.now() - this.startedAtMs) / 1e3),
      maxConcurrency: this.config.maxConcurrency,
      captureMode: this.captureMode,
      queue: this.scheduler.getQueueStats(),
      activeJobs: this.scheduler.getActiveJobsSummary(),
      extension: {
        ...this.extInfo,
        sites: sitesWithCooldown
      }
    };
  }

  isSiteSupported(site) {
    if (Object.prototype.hasOwnProperty.call(BUILTIN_SITE_KINDS, site)) return true;
    return Object.prototype.hasOwnProperty.call(this.extInfo.sites, site);
  }

  isSiteKindSupported(site, kind) {
    const extConnectedWithHello =
      this.extSocket !== null && this.extSocket.readyState === WS_OPEN && this.extHelloReceived;
    if (extConnectedWithHello && Object.prototype.hasOwnProperty.call(this.extInfo.sites, site)) {
      const reported = this.extInfo.sites[site];
      return Boolean(reported && Array.isArray(reported.supportedKinds) && reported.supportedKinds.includes(kind));
    }
    if (Object.prototype.hasOwnProperty.call(this.extInfo.sites, site)) {
      const reported = this.extInfo.sites[site];
      if (reported && Array.isArray(reported.supportedKinds)) {
        return reported.supportedKinds.includes(kind);
      }
    }
    const builtin = BUILTIN_SITE_KINDS[site];
    return builtin ? builtin.includes(kind) : false;
  }

  verifyBearerToken(req) {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith("Bearer ")) return false;
    const token = authHeader.slice("Bearer ".length).trim();
    return Boolean(token) && timingSafeEquals(token, this.config.token);
  }

  handleWsUpgrade(req, socket, head) {
    let parsedUrl;
    try {
      parsedUrl = new URL(req.url ?? "/", `http://${DEFAULT_HOST}:${this.boundPort}`);
    } catch {
      socket.write("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }
    if (parsedUrl.pathname !== "/ws") {
      socket.write("HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }
    const origin = req.headers.origin;
    if (!isAllowedWsOrigin(origin)) {
      this.logger.warn("ws_rejected_origin", { origin });
      socket.write("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }
    const queryToken = parsedUrl.searchParams.get("token") ?? "";
    const authHeader = req.headers.authorization ?? "";
    const bearerToken = authHeader.startsWith("Bearer ") ? authHeader.slice("Bearer ".length).trim() : "";
    const suppliedToken = queryToken || bearerToken;
    if (!suppliedToken || !timingSafeEquals(suppliedToken, this.config.token)) {
      this.logger.warn("ws_rejected_auth", { origin: origin ?? "none" });
      socket.write("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }
    this.wss.handleUpgrade(req, socket, head, (ws) => {
      this.wss.emit("connection", ws, req);
    });
  }

  handleWsConnection(ws) {
    if (this.extSocket && this.extSocket !== ws) {
      const previous = this.extSocket;
      this.extSocket = null;
      try {
        previous.close(4000, "Replaced by new extension connection");
      } catch {
      }
    }
    this.extSocket = ws;
    this.extHelloReceived = false;
    this.lastExtActivityMs = Date.now();
    const now = new Date().toISOString();
    this.extInfo = {
      ...this.extInfo,
      connected: true,
      connectedAt: now,
      lastSeenAt: now
    };
    this.logger.info("extension_ws_connected");

    ws.on("pong", () => {
      if (this.extSocket !== ws) return;
      this.lastExtActivityMs = Date.now();
      this.extInfo.lastSeenAt = new Date().toISOString();
    });

    ws.on("message", (rawData) => {
      const text = typeof rawData === "string" ? rawData : rawData.toString("utf8");
      this.handleWsMessage(ws, text);
    });

    ws.on("close", (code, reason) => {
      if (this.extSocket !== ws) return;
      this.extSocket = null;
      this.extHelloReceived = false;
      this.extInfo = { ...this.extInfo, connected: false };
      this.logger.warn("extension_ws_closed", { code, reason: reason.toString("utf8") });
      this.scheduler.onExtensionDisconnected();
    });

    ws.on("error", (err) => {
      this.logger.warn("extension_ws_error", { message: err.message });
    });

    this.scheduler.onExtensionConnected();
  }

  handleWsMessage(ws, rawText) {
    if (ws !== this.extSocket) return;
    this.lastExtActivityMs = Date.now();
    let parsed;
    try {
      parsed = JSON.parse(rawText);
    } catch {
      this.logger.warn("ws_invalid_json");
      return;
    }
    if (!isExtensionMessage(parsed)) {
      this.logger.warn("ws_unknown_message", {
        type: typeof parsed?.type === "string" ? parsed.type : "unknown"
      });
      return;
    }

    this.extInfo.lastSeenAt = new Date().toISOString();

    switch (parsed.type) {
      case "ext:hello": {
        const sitesMap = Object.create(null);
        for (const s of parsed.sites ?? []) {
          if (!s || typeof s.site !== "string" || FORBIDDEN_SITE_KEYS.has(s.site)) continue;
          sitesMap[s.site] = s;
        }
        this.extHelloReceived = true;
        if (!this.captureModeExplicitlySet && parsed.captureMode) {
          this.captureMode = true;
        }
        this.extInfo = {
          connected: true,
          extensionId: parsed.extensionId,
          extensionVersion: parsed.extensionVersion,
          userAgent: parsed.userAgent,
          connectedAt: this.extInfo.connectedAt ?? new Date().toISOString(),
          lastSeenAt: new Date().toISOString(),
          captureMode: this.captureMode,
          sites: sitesMap
        };
        this.logger.info("extension_hello", {
          extensionId: parsed.extensionId,
          extensionVersion: parsed.extensionVersion,
          captureMode: this.captureMode,
          sites: Object.keys(sitesMap)
        });
        this.sendToExtension({
          type: "daemon:welcome",
          protocolVersion: PROTOCOL_VERSION,
          daemonVersion: WAB_VERSION,
          captureMode: this.captureMode,
          serverTime: new Date().toISOString()
        });
        this.notifyStatusWaiters();
        this.scheduler.onExtensionConnected();
        break;
      }
      case "ext:ping":
        this.sendToExtension({
          type: "daemon:pong",
          protocolVersion: PROTOCOL_VERSION,
          ts: parsed.ts
        });
        break;
      case "ext:pong":
        break;
      case "ext:status": {
        const sitesMap = Object.create(null);
        for (const s of parsed.sites ?? []) {
          if (!s || typeof s.site !== "string" || FORBIDDEN_SITE_KEYS.has(s.site)) continue;
          sitesMap[s.site] = s;
        }
        this.extInfo = {
          ...this.extInfo,
          connected: true,
          captureMode: parsed.captureMode,
          sites: sitesMap,
          lastSeenAt: new Date().toISOString()
        };
        this.captureMode = parsed.captureMode;
        this.notifyStatusWaiters();
        break;
      }
      case "ext:job_progress":
        this.scheduler.onJobProgress(parsed);
        break;
      case "ext:job_complete":
        this.scheduler.onJobComplete(parsed);
        break;
      case "ext:job_failed":
        this.scheduler.onJobFailed(parsed);
        break;
      case "ext:capture_event":
        this.captures.add(parsed.event);
        this.logger.debug("capture_event_saved", {
          site: parsed.event.site,
          method: parsed.event.method,
          path: parsed.event.path
        });
        break;
    }
  }

  notifyStatusWaiters() {
    for (const waiter of Array.from(this.statusRefreshWaiters)) waiter();
  }

  sendToExtension(message) {
    if (!this.extSocket || this.extSocket.readyState !== WS_OPEN) return false;
    try {
      this.extSocket.send(JSON.stringify(message));
      return true;
    } catch (err) {
      this.logger.warn("ws_send_failed", {
        type: message.type,
        error: err instanceof Error ? err.message : String(err)
      });
      return false;
    }
  }

  dispatchJobToExtension(payload) {
    return this.sendToExtension({
      type: "daemon:dispatch_job",
      protocolVersion: PROTOCOL_VERSION,
      job: payload
    });
  }

  async waitForStatusUpdate(timeoutMs) {
    await new Promise((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        this.statusRefreshWaiters.delete(finish);
        resolve();
      };
      const timer = setTimeout(finish, timeoutMs);
      timer.unref?.();
      this.statusRefreshWaiters.add(finish);
    });
  }

  async requestExtensionStatusRefresh(verifyAuth = false, site) {
    if (!this.extSocket || this.extSocket.readyState !== WS_OPEN) return;
    const sent = this.sendToExtension({
      type: "daemon:request_status",
      protocolVersion: PROTOCOL_VERSION,
      verifyAuth,
      ...(site ? { site } : {})
    });
    if (!sent) return;
    await this.waitForStatusUpdate(8000);
  }

  async requestExtensionRepair(options = {}) {
    if (!this.extSocket || this.extSocket.readyState !== WS_OPEN) return false;
    const sent = this.sendToExtension({
      type: "daemon:repair",
      protocolVersion: PROTOCOL_VERSION,
      ...(options.site ? { site: options.site } : {}),
      autoOpen: options.autoOpen !== false
    });
    if (!sent) return false;
    await this.waitForStatusUpdate(12_000);
    return true;
  }

  async handleHttpRequest(req, res) {
    const method = (req.method ?? "GET").toUpperCase();
    let parsedUrl;
    try {
      parsedUrl = new URL(req.url ?? "/", `http://${DEFAULT_HOST}:${this.boundPort}`);
    } catch {
      sendError(res, 400, createErrorPayload(ErrorCode.INVALID_ARGS, "Malformed request URL."));
      return;
    }
    const pathname = parsedUrl.pathname;

    try {
      if (method === "GET" && pathname === "/v1/health") {
        sendJson(res, 200, { ok: true, version: WAB_VERSION, pid: process.pid });
        return;
      }

      if (pathname.startsWith("/v1/") || pathname.startsWith("/internal/")) {
        if (!this.verifyBearerToken(req)) {
          sendError(
            res,
            401,
            createErrorPayload(
              ErrorCode.AUTH_REQUIRED,
              "Missing or invalid Authorization Bearer token.",
              { userAction: "Run 'wab status --show-token' and supply the valid Bearer token." }
            )
          );
          return;
        }
      } else {
        sendError(res, 404, createErrorPayload(ErrorCode.INVALID_ARGS, `Unknown route: ${pathname}`));
        return;
      }

      if (method === "GET" && pathname === "/v1/status") {
        const refresh = parsedUrl.searchParams.get("refresh") === "true";
        const verifyAuth = parsedUrl.searchParams.get("verifyAuth") === "true";
        const site = parsedUrl.searchParams.get("site") || undefined;
        if (refresh) await this.requestExtensionStatusRefresh(verifyAuth, site);
        sendJson(res, 200, this.getStatus());
        return;
      }

      if (method === "POST" && pathname === "/v1/repair") {
        const body = await readJsonBody(req);
        const site = typeof body.site === "string" && body.site.trim() ? body.site.trim() : undefined;
        const autoOpen = body.autoOpen !== false;
        const repaired = await this.requestExtensionRepair({ site, autoOpen });
        sendJson(res, 200, {
          ok: repaired,
          repaired,
          status: this.getStatus()
        });
        return;
      }

      if (method === "POST" && pathname === "/v1/jobs") {
        const body = await readJsonBody(req);
        const record = this.scheduler.createJob(body);
        sendJson(res, 202, { ok: true, job: record });
        return;
      }

      if (method === "GET" && pathname === "/v1/jobs") {
        const jobs = this.scheduler.listJobs();
        sendJson(res, 200, { ok: true, count: jobs.length, jobs });
        return;
      }

      const jobMatch = /^\/v1\/jobs\/([^/]+)$/.exec(pathname);
      if (method === "GET" && jobMatch) {
        const jobId = decodeURIComponent(jobMatch[1]);
        const wait = parsedUrl.searchParams.get("wait") === "true";
        const timeoutMsParam = Number(parsedUrl.searchParams.get("timeoutMs") ?? "30000");
        const timeoutMs = Number.isFinite(timeoutMsParam) ? timeoutMsParam : 3e4;
        const job = wait ? await this.scheduler.waitForJob(jobId, timeoutMs) : this.scheduler.getJob(jobId);
        if (!job) {
          sendError(res, 404, createErrorPayload(ErrorCode.INVALID_ARGS, `Job not found: ${jobId}`));
          return;
        }
        sendJson(res, 200, { ok: true, job });
        return;
      }

      const cancelMatch = /^\/v1\/jobs\/([^/]+)\/cancel$/.exec(pathname);
      if (method === "POST" && cancelMatch) {
        const jobId = decodeURIComponent(cancelMatch[1]);
        const body = await readJsonBody(req);
        const job = this.scheduler.cancelJob(jobId, body.reason);
        if (!job) {
          sendError(res, 404, createErrorPayload(ErrorCode.INVALID_ARGS, `Job not found: ${jobId}`));
          return;
        }
        sendJson(res, 200, { ok: true, job });
        return;
      }

      if (method === "GET" && pathname === "/v1/captures") {
        const limitParam = parsedUrl.searchParams.get("limit");
        const limit = limitParam ? Number(limitParam) : undefined;
        const captures = this.captures.list(limit);
        sendJson(res, 200, {
          ok: true,
          captureMode: this.captureMode,
          count: this.captures.count(),
          captures
        });
        return;
      }

      const captureMatch = /^\/v1\/captures\/([^/]+)$/.exec(pathname);
      if (method === "GET" && captureMatch) {
        const id = decodeURIComponent(captureMatch[1]);
        const event = id === "latest" ? this.captures.getLatest() : this.captures.get(id);
        if (!event) {
          sendError(res, 404, createErrorPayload(ErrorCode.INVALID_ARGS, `Capture not found: ${id}`));
          return;
        }
        sendJson(res, 200, { ok: true, capture: event });
        return;
      }

      if (method === "POST" && pathname === "/v1/captures") {
        const body = await readJsonBody(req);
        if ("events" in body && Array.isArray(body.events)) {
          const entries = body.events.map((ev) => this.captures.add(ev).entry);
          sendJson(res, 201, { ok: true, count: entries.length, entries });
          return;
        }
        const rawEvent = "event" in body && body.event ? body.event : body;
        if (!rawEvent || typeof rawEvent.url !== "string" || typeof rawEvent.method !== "string") {
          sendError(
            res,
            400,
            createErrorPayload(ErrorCode.INVALID_ARGS, "Capture payload must include at least 'url' and 'method'.")
          );
          return;
        }
        const saved = this.captures.add({
          ...rawEvent,
          source: rawEvent.source ?? "fetch",
          site: rawEvent.site ?? "flow",
          recordedAt: rawEvent.recordedAt ?? new Date().toISOString(),
          path: rawEvent.path ?? ""
        });
        sendJson(res, 201, { ok: true, entry: saved.entry, capture: saved.event });
        return;
      }

      if (method === "DELETE" && pathname === "/v1/captures") {
        sendJson(res, 200, { ok: true, deleted: this.captures.clear() });
        return;
      }

      if (method === "POST" && pathname === "/v1/capture-mode") {
        const body = await readJsonBody(req);
        if (typeof body.enabled !== "boolean") {
          sendError(res, 400, createErrorPayload(ErrorCode.INVALID_ARGS, "'enabled' must be a boolean."));
          return;
        }
        this.captureMode = body.enabled;
        this.captureModeExplicitlySet = true;
        this.extInfo.captureMode = body.enabled;
        const extensionNotified = this.sendToExtension({
          type: "daemon:set_capture_mode",
          protocolVersion: PROTOCOL_VERSION,
          enabled: body.enabled
        });
        sendJson(res, 200, { ok: true, captureMode: this.captureMode, extensionNotified });
        return;
      }

      if (method === "POST" && pathname === "/v1/shutdown") {
        sendJson(res, 200, { ok: true, shuttingDown: true, pid: process.pid });
        setTimeout(() => {
          void this.stop().then(() => this.onShutdownRequested?.());
        }, 30);
        return;
      }

      const refMatch = /^\/internal\/jobs\/([^/]+)\/refs\/(\d+)$/.exec(pathname);
      if (method === "GET" && refMatch) {
        const jobId = decodeURIComponent(refMatch[1]);
        const index = Number(refMatch[2]);
        const refFile = this.scheduler.getRefFile(jobId, index);
        if (!refFile || !fs.existsSync(refFile.absPath)) {
          sendError(
            res,
            404,
            createErrorPayload(ErrorCode.INVALID_ARGS, `Reference ${index} not found for job ${jobId}.`)
          );
          return;
        }
        const bytes = fs.readFileSync(refFile.absPath);
        res.writeHead(200, {
          "Content-Type": refFile.mimeType,
          "Content-Length": bytes.byteLength,
          "X-Original-Filename": encodeURIComponent(refFile.filename),
          "Cache-Control": "no-store"
        });
        res.end(bytes);
        return;
      }

      const artifactMatch = /^\/internal\/jobs\/([^/]+)\/artifacts$/.exec(pathname);
      if (method === "POST" && artifactMatch) {
        const rawContentLength = req.headers["content-length"];
        if (typeof rawContentLength === "string" && rawContentLength.trim().length > 0) {
          const declaredBytes = Number(rawContentLength);
          if (Number.isFinite(declaredBytes) && declaredBytes > MAX_BINARY_BODY_BYTES) {
            sendError(res, 413, new PayloadTooLargeError(MAX_BINARY_BODY_BYTES));
            return;
          }
        }
        const jobId = decodeURIComponent(artifactMatch[1]);
        const indexParam =
          parsedUrl.searchParams.get("index") ??
          (typeof req.headers["x-artifact-index"] === "string" ? req.headers["x-artifact-index"] : undefined);
        const index = indexParam !== undefined ? Number(indexParam) : undefined;
        const bytes = await readStreamBytes(req, MAX_BINARY_BODY_BYTES);
        const artifact = this.scheduler.saveArtifact(jobId, bytes, index);
        sendJson(res, 201, { ok: true, artifact });
        return;
      }

      sendError(res, 404, createErrorPayload(ErrorCode.INVALID_ARGS, `Route not found: ${method} ${pathname}`));
    } catch (err) {
      if (err instanceof PayloadTooLargeError) {
        sendError(res, 413, err);
        return;
      }
      if (err instanceof WabError) {
        const status =
          err.code === ErrorCode.AUTH_REQUIRED
            ? 401
            : err.code === ErrorCode.INVALID_ARGS || err.code === ErrorCode.SITE_NOT_SUPPORTED
              ? 400
              : 500;
        sendError(res, status, err);
        return;
      }
      this.logger.error("http_unhandled_error", {
        method,
        pathname,
        error: err instanceof Error ? err.message : String(err)
      });
      sendError(res, 500, err);
    }
  }
}

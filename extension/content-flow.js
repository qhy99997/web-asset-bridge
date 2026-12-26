"use strict";
(() => {
  if (globalThis.__wabContentFlowLoaded) return;
  globalThis.__wabContentFlowLoaded = true;

  const FLOW_ORIGIN = "https://flow.google.com";
  const FLOW_WEBCHANNEL_ORIGIN = "https://aisandbox-pa-webchannel.clients6.google.com";
  const FLOW_WEBCHANNEL_PATH = "/v1/flowCreationAgent/streamCreationAgentChat/channel";
  const EXPECTED_FLOW_SEED_BASE_URL = `${FLOW_WEBCHANNEL_ORIGIN}${FLOW_WEBCHANNEL_PATH}`;
  const FLOWMUSIC_ORIGIN = "https://www.flowmusic.app";
  const BRIDGE_CHANNEL = "__wab_bridge__";
  const HEARTBEAT_INTERVAL_MS = 15_000;
  const DEFAULT_FLOW_RPC_TIMEOUT_MS = 30_000;

  function isTopFrame() {
    try {
      return window === window.top;
    } catch {
      return false;
    }
  }
  function isFlowTopFrame() {
    return isTopFrame() && window.location.origin === FLOW_ORIGIN;
  }
  function isFlowMusicTopFrame() {
    return isTopFrame() && window.location.origin === FLOWMUSIC_ORIGIN;
  }
  function isFlowReadinessTopFrame() {
    return (
      isTopFrame() &&
      (window.location.origin === FLOW_ORIGIN || window.location.origin === "https://labs.google")
    );
  }
  function isValidFlowMusicAuthSeedPayload(value) {
    if (!value || typeof value !== "object") return false;
    return (
      value.origin === FLOWMUSIC_ORIGIN &&
      typeof value.authorization === "string" &&
      value.authorization.trim().length > 0
    );
  }
  function isValidFlowSeedPayload(value) {
    if (!value || typeof value !== "object") return false;
    if (value.baseUrl !== EXPECTED_FLOW_SEED_BASE_URL) return false;
    if (!value.httpHeaders || typeof value.httpHeaders !== "object") return false;
    const names = Object.keys(value.httpHeaders);
    return names.length > 0 && names.every((name) => typeof value.httpHeaders[name] === "string");
  }

  const pendingFlowRpc = new Map();
  let flowRpcSeq = 0;
  const pendingFlowMusicRpc = new Map();
  let flowMusicRpcSeq = 0;

  class FlowRpcError extends Error {
    constructor(error) {
      super(error.message ?? "Page RPC failed");
      this.name = "FlowRpcError";
      this.code = error.code ?? "INTERNAL_ERROR";
      if (error.userAction !== undefined) this.userAction = error.userAction;
      if (error.retryable !== undefined) this.retryable = error.retryable;
      if (error.retryAfterMs !== undefined) this.retryAfterMs = error.retryAfterMs;
      if (error.details !== undefined) this.details = error.details;
    }
  }

  function postToMainWorld(payload) {
    try {
      window.postMessage({ channel: BRIDGE_CHANNEL, ...payload }, window.location.origin);
    } catch {
    }
  }

  function cancelFlowDriverRpc(id, reason) {
    if (!id) return;
    postToMainWorld({ type: "flow_rpc_cancel_v2", id, ...(reason ? { reason } : {}) });
    const pending = pendingFlowRpc.get(id);
    if (pending) {
      pendingFlowRpc.delete(id);
      window.clearTimeout(pending.timer);
      pending.reject(
        new FlowRpcError({
          code: "TIMEOUT",
          message: reason ? `Flow page RPC cancelled: ${reason}` : "Flow page RPC cancelled."
        })
      );
    }
  }

  function callFlowDriver(method, params, timeoutMs, explicitId) {
    return new Promise((resolve, reject) => {
      const id =
        typeof explicitId === "string" && explicitId.trim().length > 0
          ? explicitId.trim()
          : `flow_${Date.now()}_${++flowRpcSeq}`;
      const budget = timeoutMs && timeoutMs > 0 ? timeoutMs : DEFAULT_FLOW_RPC_TIMEOUT_MS;
      const timer = window.setTimeout(() => {
        pendingFlowRpc.delete(id);
        postToMainWorld({ type: "flow_rpc_cancel_v2", id, reason: `Timed out after ${budget}ms` });
        reject(new FlowRpcError({ code: "TIMEOUT", message: `Flow page RPC "${method}" timed out.` }));
      }, budget);
      pendingFlowRpc.set(id, { resolve, reject, timer });
      try {
        postToMainWorld({ type: "flow_rpc_v2", id, method, params: params ?? {} });
      } catch (err) {
        window.clearTimeout(timer);
        pendingFlowRpc.delete(id);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  function restoreFlowSeedToMainWorld(seed) {
    if (!isFlowTopFrame() || !isValidFlowSeedPayload(seed)) return;
    postToMainWorld({ type: "restore_channel_seed", seed });
  }

  async function restoreFlowSeedFromExtension() {
    if (!isFlowTopFrame()) return;
    try {
      const reply = await chrome.runtime.sendMessage({ type: "flow:get_seed" });
      if (reply?.seed) restoreFlowSeedToMainWorld(reply.seed);
    } catch {
    }
    try {
      const hintReply = await chrome.runtime.sendMessage({ type: "flow:get_recaptcha_hint" });
      if (hintReply?.hint) postToMainWorld({ type: "restore_recaptcha_hint", hint: hintReply.hint });
    } catch {
    }
  }

  function cancelFlowMusicDriverRpc(id, reason) {
    if (!id || !isFlowMusicTopFrame()) return;
    postToMainWorld({ type: "flowmusic_rpc_cancel", id, ...(reason ? { reason } : {}) });
    const pending = pendingFlowMusicRpc.get(id);
    if (pending) {
      pendingFlowMusicRpc.delete(id);
      window.clearTimeout(pending.timer);
      pending.reject(
        new FlowRpcError({
          code: "TIMEOUT",
          message: reason ? `Flow Music page RPC cancelled: ${reason}` : "Flow Music page RPC cancelled.",
          retryable: false
        })
      );
    }
  }

  function callFlowMusicDriver(method, params, timeoutMs, explicitId) {
    return new Promise((resolve, reject) => {
      const id =
        typeof explicitId === "string" && explicitId.trim().length > 0
          ? explicitId.trim()
          : `fm_${Date.now()}_${++flowMusicRpcSeq}`;
      const budget = timeoutMs && timeoutMs > 0 ? timeoutMs : DEFAULT_FLOW_RPC_TIMEOUT_MS;
      const timer = window.setTimeout(() => {
        pendingFlowMusicRpc.delete(id);
        postToMainWorld({ type: "flowmusic_rpc_cancel", id, reason: `Timed out after ${budget}ms` });
        reject(
          new FlowRpcError({ code: "TIMEOUT", message: `Flow Music page RPC "${method}" timed out.` })
        );
      }, budget);
      pendingFlowMusicRpc.set(id, { resolve, reject, timer });
      try {
        postToMainWorld({ type: "flowmusic_rpc", id, method, params: params ?? {} });
      } catch (err) {
        window.clearTimeout(timer);
        pendingFlowMusicRpc.delete(id);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  function restoreFlowMusicAuthSeedToMainWorld(seed) {
    if (!isFlowMusicTopFrame() || !isValidFlowMusicAuthSeedPayload(seed)) return;
    postToMainWorld({ type: "restore_flowmusic_auth_seed", seed });
  }

  async function restoreFlowMusicAuthSeedFromExtension() {
    if (!isFlowMusicTopFrame()) return;
    try {
      const reply = await chrome.runtime.sendMessage({ type: "flowmusic:get_auth" });
      if (reply?.seed) restoreFlowMusicAuthSeedToMainWorld(reply.seed);
    } catch {
    }
  }

  function sendCaptureModeToMainWorld(enabled) {
    postToMainWorld({ type: "set_capture_mode", enabled });
  }

  async function syncInitialCaptureMode() {
    try {
      const stored = await chrome.storage.local.get(["captureMode"]);
      sendCaptureModeToMainWorld(Boolean(stored.captureMode));
    } catch {
    }
  }

  function maskEmail(email) {
    const atIdx = email.indexOf("@");
    if (atIdx <= 2) return "***";
    return `${email.slice(0, 2)}***${email.slice(atIdx)}`;
  }

  async function checkFlowSessionReadiness() {
    const url = window.location.href;
    const host = window.location.hostname.toLowerCase();
    if (host === "accounts.google.com" || url.includes("ServiceLogin")) {
      return {
        ok: true,
        ready: false,
        status: "auth_required",
        url,
        reason: "当前位于 Google 登录页面。"
      };
    }

    if (host === "labs.google") {
      for (const sessionPath of ["/fx/api/auth/session", "/api/auth/session"]) {
        try {
          const res = await fetch(sessionPath, {
            method: "GET",
            credentials: "include",
            cache: "no-store",
            headers: { Accept: "application/json" },
            signal: AbortSignal.timeout(3500)
          });
          if (res.status === 401 || res.status === 403) {
            return {
              ok: true,
              ready: false,
              status: "auth_required",
              url,
              reason: `会话接口返回 HTTP ${res.status}。`
            };
          }
          if (res.ok) {
            const ct = (res.headers.get("content-type") ?? "").toLowerCase();
            if (ct.includes("application/json")) {
              const data = await res.json();
              if (!data || Object.keys(data).length === 0) {
                return { ok: true, ready: false, status: "auth_required", url, reason: "尚未登录 Google Flow。" };
              }
              const email =
                typeof data.user?.email === "string"
                  ? data.user.email
                  : typeof data.email === "string"
                    ? data.email
                    : undefined;
              if (data.user || data.expires || email) {
                return {
                  ok: true,
                  ready: true,
                  status: "ready",
                  url,
                  ...(email ? { accountHint: maskEmail(email) } : {})
                };
              }
            }
          }
        } catch {
        }
      }
    }

    const signInLink = document.querySelector(
      'a[href*="accounts.google.com/ServiceLogin"], a[href*="accounts.google.com/v3/signin"]'
    );
    const hasSignInCta = Array.from(document.querySelectorAll("button, a")).some((el) => {
      const text = (el.textContent ?? "").trim().toLowerCase();
      return text === "sign in" || text === "sign in with google" || text === "\u767B\u5F55";
    });
    if (signInLink || hasSignInCta) {
      return { ok: true, ready: false, status: "auth_required", url, reason: "检测到登录按钮，请先登录 Google 账号。" };
    }
    if (host === "flow.google.com" || url.startsWith("https://labs.google/fx/tools/flow")) {
      return { ok: true, ready: true, status: "ready", url };
    }
    return { ok: true, ready: false, status: "tab_not_ready", url, reason: "当前页面不是 Google Flow 工作区。" };
  }

  let contextInvalidated = false;
  let heartbeatTimer = null;

  function isExtensionContextValid() {
    if (contextInvalidated) return false;
    try {
      return Boolean(chrome?.runtime?.id);
    } catch {
      return false;
    }
  }

  function teardownInvalidatedContext() {
    if (contextInvalidated) return;
    contextInvalidated = true;
    if (heartbeatTimer !== null) {
      window.clearInterval(heartbeatTimer);
      heartbeatTimer = null;
    }
    try {
      window.removeEventListener("message", onWindowMessage);
    } catch {
    }
  }

  function safeSendRuntimeMessage(payload) {
    if (!isExtensionContextValid()) {
      teardownInvalidatedContext();
      return Promise.resolve(null);
    }
    try {
      return Promise.resolve(chrome.runtime.sendMessage(payload)).catch(() => {
        if (!isExtensionContextValid()) teardownInvalidatedContext();
        return null;
      });
    } catch {
      teardownInvalidatedContext();
      return Promise.resolve(null);
    }
  }

  function onWindowMessage(event) {
    if (contextInvalidated || !isExtensionContextValid()) {
      teardownInvalidatedContext();
      return;
    }
    if (event.source !== window) return;
    const data = event.data;
    if (!data || data.channel !== BRIDGE_CHANNEL) return;

    if ((data.type === "flow_rpc_result_v2" || data.type === "flow_rpc_result") && typeof data.id === "string") {
      if (!isFlowTopFrame()) return;
      const pending = pendingFlowRpc.get(data.id);
      if (!pending) return;
      pendingFlowRpc.delete(data.id);
      window.clearTimeout(pending.timer);
      if (data.ok) pending.resolve(data.result);
      else pending.reject(new FlowRpcError(data.error ?? {}));
      return;
    }

    if (data.type === "flowmusic_rpc_result" && typeof data.id === "string") {
      if (!isFlowMusicTopFrame()) return;
      const pending = pendingFlowMusicRpc.get(data.id);
      if (!pending) return;
      pendingFlowMusicRpc.delete(data.id);
      window.clearTimeout(pending.timer);
      if (data.ok) pending.resolve(data.result);
      else pending.reject(new FlowRpcError(data.error ?? {}));
      return;
    }

    if (data.type === "main_hook_ready" || data.type === "flow_driver_ready" || data.type === "flowmusic_driver_ready") {
      void syncInitialCaptureMode();
      if (isFlowTopFrame()) void restoreFlowSeedFromExtension();
      if (isFlowMusicTopFrame()) void restoreFlowMusicAuthSeedFromExtension();
      return;
    }

    if (data.type === "flow_need_seed") {
      if (isFlowTopFrame()) void restoreFlowSeedFromExtension();
      return;
    }

    if (data.type === "flowmusic_need_seed") {
      if (isFlowMusicTopFrame()) void restoreFlowMusicAuthSeedFromExtension();
      return;
    }

    if (data.type === "flow_channel_seed" && data.seed) {
      if (!isFlowTopFrame() || !isValidFlowSeedPayload(data.seed)) return;
      void safeSendRuntimeMessage({ type: "flow:seed_harvested", seed: data.seed });
      return;
    }

    if (data.type === "flow_recaptcha_hint" && data.hint) {
      if (!isFlowTopFrame()) return;
      void safeSendRuntimeMessage({ type: "flow:recaptcha_hint_harvested", hint: data.hint });
      return;
    }

    if (data.type === "flow_channel_seed_invalidated") {
      if (!isFlowTopFrame()) return;
      void safeSendRuntimeMessage({ type: "flow:clear_seed" });
      return;
    }

    if (data.type === "flowmusic_auth_seed" && data.seed) {
      if (!isFlowMusicTopFrame() || !isValidFlowMusicAuthSeedPayload(data.seed)) return;
      void safeSendRuntimeMessage({ type: "flowmusic:auth_harvested", seed: data.seed });
      return;
    }

    if (data.type === "flowmusic_auth_invalidated") {
      if (!isFlowMusicTopFrame()) return;
      void safeSendRuntimeMessage({ type: "flowmusic:clear_auth" });
      return;
    }

    if (data.type === "capture_event" && data.event) {
      void safeSendRuntimeMessage({ type: "capture_event", event: data.event });
    }
  }

  window.addEventListener("message", onWindowMessage);

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    const msg = message;
    if (!msg?.type) return false;

    if (msg.type === "wab:ping") {
      sendResponse({ ok: true, url: window.location.href });
      return false;
    }
    if (msg.type === "flow:set_capture_mode" && typeof msg.enabled === "boolean") {
      sendCaptureModeToMainWorld(msg.enabled);
      sendResponse({ ok: true });
      return false;
    }
    if (msg.type === "flow:push_seed" && msg.seed) {
      if (isFlowTopFrame()) restoreFlowSeedToMainWorld(msg.seed);
      sendResponse({ ok: true });
      return false;
    }
    if (msg.type === "flow:clear_seed_local") {
      if (isFlowTopFrame()) postToMainWorld({ type: "clear_channel_seed" });
      sendResponse({ ok: true });
      return false;
    }
    if (msg.type === "flowmusic:push_auth" && msg.seed) {
      if (isFlowMusicTopFrame()) restoreFlowMusicAuthSeedToMainWorld(msg.seed);
      sendResponse({ ok: true });
      return false;
    }
    if (msg.type === "flowmusic:clear_auth_local") {
      if (isFlowMusicTopFrame()) postToMainWorld({ type: "clear_flowmusic_auth_seed" });
      sendResponse({ ok: true });
      return false;
    }
    if (msg.type === "flow:rpc_cancel") {
      if (!isFlowTopFrame()) return false;
      cancelFlowDriverRpc(
        typeof msg.rpcId === "string" ? msg.rpcId : "",
        typeof msg.reason === "string" ? msg.reason : undefined
      );
      sendResponse({ ok: true });
      return false;
    }
    if (msg.type === "flow:rpc") {
      if (!isFlowTopFrame()) return false;
      const method = typeof msg.method === "string" ? msg.method : "";
      if (!method) {
        sendResponse({ ok: false, error: { code: "INVALID_ARGS", message: "flow:rpc requires method" } });
        return false;
      }
      void callFlowDriver(
        method,
        msg.params ?? {},
        typeof msg.timeoutMs === "number" ? msg.timeoutMs : undefined,
        typeof msg.rpcId === "string" ? msg.rpcId : undefined
      )
        .then((result) => sendResponse({ ok: true, result }))
        .catch((err) => {
          if (err instanceof FlowRpcError) {
            sendResponse({
              ok: false,
              error: {
                code: err.code,
                message: err.message,
                ...(err.userAction ? { userAction: err.userAction } : {}),
                ...(err.details ? { details: err.details } : {})
              }
            });
            return;
          }
          sendResponse({
            ok: false,
            error: { code: "INTERNAL_ERROR", message: err instanceof Error ? err.message : String(err) }
          });
        });
      return true;
    }
    if (msg.type === "flowmusic:rpc_cancel") {
      if (!isFlowMusicTopFrame()) return false;
      cancelFlowMusicDriverRpc(
        typeof msg.rpcId === "string" ? msg.rpcId : "",
        typeof msg.reason === "string" ? msg.reason : undefined
      );
      sendResponse({ ok: true });
      return false;
    }
    if (msg.type === "flowmusic:rpc") {
      if (!isFlowMusicTopFrame()) return false;
      const method = typeof msg.method === "string" ? msg.method : "";
      if (!method) {
        sendResponse({ ok: false, error: { code: "INVALID_ARGS", message: "flowmusic:rpc requires method" } });
        return false;
      }
      void callFlowMusicDriver(
        method,
        msg.params ?? {},
        typeof msg.timeoutMs === "number" ? msg.timeoutMs : undefined,
        typeof msg.rpcId === "string" ? msg.rpcId : undefined
      )
        .then((result) => sendResponse({ ok: true, result }))
        .catch((err) => {
          if (err instanceof FlowRpcError) {
            sendResponse({
              ok: false,
              error: {
                code: err.code,
                message: err.message,
                ...(err.userAction !== undefined ? { userAction: err.userAction } : {}),
                ...(err.retryable !== undefined ? { retryable: err.retryable } : {}),
                ...(err.retryAfterMs !== undefined ? { retryAfterMs: err.retryAfterMs } : {}),
                ...(err.details ? { details: err.details } : {})
              }
            });
            return;
          }
          sendResponse({
            ok: false,
            error: { code: "INTERNAL_ERROR", message: err instanceof Error ? err.message : String(err) }
          });
        });
      return true;
    }
    if (msg.type === "flow:check_readiness") {
      if (!isFlowReadinessTopFrame()) return false;
      void checkFlowSessionReadiness()
        .then((result) => sendResponse(result))
        .catch((err) =>
          sendResponse({
            ok: false,
            ready: false,
            status: "error",
            url: window.location.href,
            reason: err instanceof Error ? err.message : String(err)
          })
        );
      return true;
    }
    return false;
  });

  function sendTabHeartbeat() {
    if (!isExtensionContextValid()) {
      teardownInvalidatedContext();
      return;
    }
    void safeSendRuntimeMessage({ type: "tab_heartbeat", url: window.location.href }).then((reply) => {
      if (reply?.ok && typeof reply.captureMode === "boolean") {
        sendCaptureModeToMainWorld(reply.captureMode);
      }
    });
  }

  // Bidirectional handshake: announce bridge ready so MAIN-world drivers that loaded earlier sync cleanly
  postToMainWorld({ type: "bridge_ready" });
  void syncInitialCaptureMode();
  if (document.readyState === "loading") {
    document.addEventListener(
      "DOMContentLoaded",
      () => {
        if (!isExtensionContextValid()) {
          teardownInvalidatedContext();
          return;
        }
        postToMainWorld({ type: "bridge_ready" });
        void syncInitialCaptureMode();
        if (isFlowTopFrame()) void restoreFlowSeedFromExtension();
        if (isFlowMusicTopFrame()) void restoreFlowMusicAuthSeedFromExtension();
      },
      { once: true }
    );
  }
  if (isFlowTopFrame()) void restoreFlowSeedFromExtension();
  if (isFlowMusicTopFrame()) void restoreFlowMusicAuthSeedFromExtension();

  sendTabHeartbeat();
  heartbeatTimer = window.setInterval(sendTabHeartbeat, HEARTBEAT_INTERVAL_MS);
})();

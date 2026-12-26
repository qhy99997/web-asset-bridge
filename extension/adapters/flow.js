import { createErrorPayload, ErrorCode, WabError } from "../shared/errors.js";
import {
  buildFlowDownloadCandidates,
  FLOW_ASPECT_RATIO_ENUM,
  FLOW_CHAT_RECAPTCHA_ACTION,
  FLOW_DEFAULT_IMAGE_MODEL_KEY,
  FLOW_IMAGE_RESOLUTIONS,
  normalizeFlowProjectId,
  normalizeImageResolution,
  resolveFlowAspectRatioEnum
} from "../shared/flow.js";
import { inspectImageBytes } from "../shared/image.js";
import {
  abortReasonMessage,
  ensureTabReadyForMessaging,
  openBackgroundSiteTab,
  reinjectSiteScripts,
  sendTabMessageWithTimeout,
  sleep,
  waitForTabComplete
} from "./tab-utils.js";

const FLOW_TAB_PATTERNS = [
  "https://flow.google.com/*",
  "https://labs.google/fx/tools/flow*",
  "https://labs.google/*"
];
const AGENT_BRIDGE_PROJECT_TITLE = "Agent Bridge";
const FLOW_TAB_RELOAD_HINT =
  "点击扩展弹窗顶部的「一键修复与重连」，或刷新 https://flow.google.com/ 标签页后重试。";
const MAX_PROJECT_IMAGES = 8;
const PROJECT_STORAGE_KEY = "flowAgentBridgeProjectId";
const DOM_KEEPALIVE_CHAT_STORAGE_KEY = "flowKeepaliveDomChatId";
const API_KEEPALIVE_CHAT_STORAGE_KEY = "flowKeepaliveApiChatId";
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function scoreFlowTab(tab) {
  const url = tab.url ?? "";
  let score = 0;
  if (url.startsWith("https://flow.google.com/")) score += 100;
  else if (url.startsWith("https://labs.google/fx/tools/flow")) score += 80;
  else if (url.startsWith("https://labs.google/")) score += 40;
  if (/\/project\/[0-9a-f-]{36}/i.test(url)) score += 30;
  if (!tab.discarded && !tab.frozen) score += 20;
  if (tab.active) score += 15;
  if (tab.status === "complete") score += 10;
  return score;
}

async function findOrderedFlowTabs() {
  const tabs = await chrome.tabs.query({ url: FLOW_TAB_PATTERNS });
  return [...tabs].sort((a, b) => scoreFlowTab(b) - scoreFlowTab(a));
}

async function queryTabReadiness(tabId, verifyAuth) {
  try {
    const response = await sendTabMessageWithTimeout(
      tabId,
      { type: "flow:check_readiness", verifyAuth },
      4500,
      0
    );
    return response ?? null;
  } catch {
    return null;
  }
}

function toErrorCode(rawCode, fallback) {
  if (rawCode && Object.values(ErrorCode).includes(rawCode)) return rawCode;
  return fallback;
}

function toWabError(error, fallbackCode) {
  const payload = error ?? {};
  const code = toErrorCode(payload.code, fallbackCode);
  return new WabError(
    createErrorPayload(code, payload.message ?? "Flow page RPC failed.", {
      ...(payload.userAction ? { userAction: payload.userAction } : {}),
      ...(payload.details ? { details: payload.details } : {})
    })
  );
}

function tail(url, length = 48) {
  return url.length <= length ? url : `\u2026${url.slice(-length)}`;
}

let adapterRpcSeq = 0;
const projectLockQueues = new Map();

function acquireProjectLock(projectId, signal) {
  signal?.throwIfAborted();
  let queue = projectLockQueues.get(projectId);
  if (!queue) {
    queue = { locked: false, waiters: [] };
    projectLockQueues.set(projectId, queue);
  }
  const createRelease = (q) => {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const next = q.waiters.shift();
      if (next) next.grant();
      else {
        q.locked = false;
        if (projectLockQueues.get(projectId) === q) projectLockQueues.delete(projectId);
      }
    };
  };
  if (!queue.locked) {
    queue.locked = true;
    return Promise.resolve(createRelease(queue));
  }
  const activeQueue = queue;
  return new Promise((resolve, reject) => {
    let settled = false;
    const waiter = {
      grant: () => {
        if (settled) return;
        settled = true;
        signal?.removeEventListener("abort", onAbort);
        resolve(createRelease(activeQueue));
      }
    };
    const onAbort = () => {
      if (settled) return;
      settled = true;
      const idx = activeQueue.waiters.indexOf(waiter);
      if (idx !== -1) activeQueue.waiters.splice(idx, 1);
      reject(
        new WabError(
          createErrorPayload(
            ErrorCode.TIMEOUT,
            abortReasonMessage(signal, "Job was cancelled while waiting for project lock."),
            { retryable: false }
          )
        )
      );
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    activeQueue.waiters.push(waiter);
  });
}

async function callFlowDriver(tabId, method, params, timeoutMs, signal) {
  signal?.throwIfAborted();
  const rpcId = `flow_${Date.now()}_${++adapterRpcSeq}`;
  let reply;
  let onAbort;
  const sendPromise = (async () => {
    try {
      return await sendTabMessageWithTimeout(
        tabId,
        { type: "flow:rpc", rpcId, method, params, timeoutMs },
        (timeoutMs ?? 30_000) + 3000,
        0
      );
    } catch (err) {
      if (signal?.aborted) {
        throw new WabError(
          createErrorPayload(ErrorCode.TIMEOUT, abortReasonMessage(signal), { retryable: false })
        );
      }
      throw new WabError(
        createErrorPayload(
          ErrorCode.FLOW_TAB_NOT_READY,
          `Flow tab did not answer "${method}": ${err instanceof Error ? err.message : String(err)}`,
          { userAction: FLOW_TAB_RELOAD_HINT }
        )
      );
    }
  })();

  try {
    if (signal) {
      const abortPromise = new Promise((_, reject) => {
        onAbort = () => {
          const reason = abortReasonMessage(signal, `Flow RPC "${method}" cancelled`);
          void chrome.tabs
            .sendMessage(tabId, { type: "flow:rpc_cancel", rpcId, reason }, { frameId: 0 })
            .catch(() => {});
          reject(new WabError(createErrorPayload(ErrorCode.TIMEOUT, reason, { retryable: false })));
        };
        if (signal.aborted) {
          onAbort();
          return;
        }
        signal.addEventListener("abort", onAbort, { once: true });
      });
      reply = await Promise.race([sendPromise, abortPromise]);
    } else {
      reply = await sendPromise;
    }
  } finally {
    if (signal && onAbort) signal.removeEventListener("abort", onAbort);
  }

  if (!reply || reply.ok !== true) {
    throw toWabError(reply?.error, ErrorCode.INTERNAL_ERROR);
  }
  return reply.result;
}

async function readStoredProjectId() {
  try {
    const stored = await chrome.storage.local.get([PROJECT_STORAGE_KEY]);
    const value = stored[PROJECT_STORAGE_KEY];
    return typeof value === "string" && UUID_RE.test(value) ? value : null;
  } catch {
    return null;
  }
}

async function storeProjectId(projectId) {
  try {
    await chrome.storage.local.set({ [PROJECT_STORAGE_KEY]: projectId });
  } catch {
  }
}

async function readStoredUuid(key) {
  try {
    const stored = await chrome.storage.local.get([key]);
    const value = stored[key];
    return typeof value === "string" && UUID_RE.test(value) ? value : null;
  } catch {
    return null;
  }
}

async function storeUuid(key, value) {
  if (typeof value !== "string" || !UUID_RE.test(value)) return;
  try {
    await chrome.storage.local.set({ [key]: value });
  } catch {
  }
}

async function clearStoredKey(key) {
  try {
    await chrome.storage.local.remove([key]);
  } catch {
  }
}

async function readStoredDomKeepaliveChatId() {
  return readStoredUuid(DOM_KEEPALIVE_CHAT_STORAGE_KEY);
}

async function storeDomKeepaliveChatId(chatId) {
  return storeUuid(DOM_KEEPALIVE_CHAT_STORAGE_KEY, chatId);
}

async function readStoredApiKeepaliveChatId() {
  return readStoredUuid(API_KEEPALIVE_CHAT_STORAGE_KEY);
}

async function storeApiKeepaliveChatId(chatId) {
  return storeUuid(API_KEEPALIVE_CHAT_STORAGE_KEY, chatId);
}

function chatIdFromUrl(url) {
  const match = /\/chat\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i.exec(url);
  return match?.[1] ?? null;
}

function generateUuid() {
  if (typeof crypto?.randomUUID === "function") return crypto.randomUUID();
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

async function isTabFocusedByUser(tab) {
  if (!tab?.active) return false;
  if (tab.windowId === undefined) return true;
  try {
    const win = await chrome.windows.get(tab.windowId);
    return Boolean(win?.focused);
  } catch {
    return Boolean(tab.active);
  }
}

function projectIdFromUrl(url) {
  const match = /\/project\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i.exec(url);
  return match?.[1] ?? null;
}

function normalizeFlowProjectIdOverride(raw) {
  if (raw === undefined || raw === null) return null;
  try {
    return normalizeFlowProjectId(raw);
  } catch (err) {
    throw new WabError(
      createErrorPayload(
        ErrorCode.INVALID_ARGS,
        err instanceof Error ? err.message : "Invalid Flow projectId."
      )
    );
  }
}

function bytesToBase64(bytes) {
  const chunkSize = 32768;
  const parts = [];
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    const end = Math.min(offset + chunkSize, bytes.length);
    let chunk = "";
    for (let i = offset; i < end; i++) chunk += String.fromCharCode(bytes[i]);
    parts.push(chunk);
  }
  return btoa(parts.join(""));
}

async function downloadAsset(url, signal) {
  signal?.throwIfAborted();
  const attempts = url.startsWith("https://flow.google.com/") ? ["include", "omit"] : ["omit", "include"];
  let lastStatus = 0;
  let lastError = null;
  for (const credentials of attempts) {
    signal?.throwIfAborted();
    try {
      const response = await fetch(url, {
        method: "GET",
        credentials,
        cache: "no-store",
        ...(signal ? { signal } : {})
      });
      lastStatus = response.status;
      if (!response.ok) {
        lastError = new Error(`HTTP ${response.status}`);
        continue;
      }
      const bytes = new Uint8Array(await response.arrayBuffer());
      const headerMime = response.headers.get("content-type") ?? "image/jpeg";
      if (bytes.byteLength === 0) {
        lastError = new Error("empty body");
        continue;
      }
      const inspected = inspectImageBytes(bytes);
      if (!inspected) {
        lastError = new Error(`Response body is not a recognized image (content-type: ${headerMime})`);
        continue;
      }
      return {
        bytes,
        mimeType: inspected.mimeType,
        width: inspected.width,
        height: inspected.height
      };
    } catch (err) {
      if (signal?.aborted) {
        throw new WabError(
          createErrorPayload(ErrorCode.TIMEOUT, abortReasonMessage(signal), { retryable: false })
        );
      }
      lastError = err;
    }
  }
  let host = "unknown";
  try {
    host = new URL(url).host;
  } catch {
  }
  throw new WabError(
    createErrorPayload(
      ErrorCode.INTERNAL_ERROR,
      `Failed to download the generated Flow image (HTTP ${lastStatus || "n/a"}): ${lastError instanceof Error ? lastError.message : String(lastError)}`,
      { details: { host } }
    )
  );
}

export class FlowSiteAdapter {
  constructor(deps = {}) {
    this.deps = deps;
    this.siteId = "flow";
    this.supportedKinds = ["image"];
  }

  async checkReadiness(options = {}) {
    const checkedAt = new Date().toISOString();
    let candidateTabs = await findOrderedFlowTabs();

    if (candidateTabs.length === 0 && options.autoOpen) {
      const storedProjectId = await readStoredProjectId();
      const targetUrl = storedProjectId
        ? `https://flow.google.com/project/${storedProjectId}/chat/new`
        : "https://flow.google.com/";
      const opened = await openBackgroundSiteTab(targetUrl, options.signal);
      if (opened) candidateTabs = [opened];
    }

    if (candidateTabs.length === 0) {
      return {
        site: this.siteId,
        supportedKinds: this.supportedKinds,
        ready: false,
        channelReady: false,
        hasAtToken: false,
        status: "tab_not_ready",
        checkedAt,
        error: createErrorPayload(
          ErrorCode.FLOW_TAB_NOT_READY,
          "未检测到打开的 Google Flow 标签页。",
          { userAction: "直接执行生图或运行 'wab repair --site flow' 可自动在后台打开 https://flow.google.com/。" }
        )
      };
    }

    let tab = candidateTabs[0];
    if (options.autoRecover || tab.discarded || tab.frozen) {
      tab =
        (await ensureTabReadyForMessaging(tab, {
          signal: options.signal,
          allowReload: Boolean(options.allowReload)
        })) ?? tab;
    }

    let reply = await queryTabReadiness(tab.id, options.verifyAuth ?? true);
    if (!reply && tab.url) {
      const injected = await reinjectSiteScripts(tab.id, tab.url);
      if (injected) {
        await sleep(300, options.signal).catch(() => {});
        reply = await queryTabReadiness(tab.id, options.verifyAuth ?? true);
      }
    }

    if (!reply) {
      return {
        site: this.siteId,
        supportedKinds: this.supportedKinds,
        ready: false,
        channelReady: false,
        hasAtToken: false,
        status: "tab_not_ready",
        tabId: tab.id,
        tabUrl: tab.url,
        checkedAt,
        error: createErrorPayload(
          ErrorCode.FLOW_TAB_NOT_READY,
          "Flow 标签页未响应（可能处于 Edge 休眠状态或正在加载）。",
          { userAction: FLOW_TAB_RELOAD_HINT }
        )
      };
    }

    if (reply.status === "auth_required") {
      return {
        site: this.siteId,
        supportedKinds: this.supportedKinds,
        ready: false,
        channelReady: false,
        hasAtToken: false,
        status: "auth_required",
        tabId: tab.id,
        tabUrl: reply.url ?? tab.url,
        checkedAt,
        error: createErrorPayload(
          ErrorCode.AUTH_REQUIRED,
          reply.reason || "Google Flow 尚未登录。",
          { userAction: "请在浏览器中登录 https://flow.google.com/ 的 Google 账号。" }
        )
      };
    }

    if (reply.ready && reply.status === "ready") {
      let probe = null;
      const storedSeed = this.deps.getChannelSeed ? await this.deps.getChannelSeed() : null;
      if ((reply.url ?? tab.url ?? "").startsWith("https://flow.google.com/")) {
        try {
          probe = await this.probeTab(tab.id, 3500, options.signal);
        } catch {
        }
      }
      const hasChannelSeed = Boolean(probe?.hasChannelSeed || storedSeed);
      const hasAtToken = Boolean(probe?.hasAtToken);
      return {
        site: this.siteId,
        supportedKinds: this.supportedKinds,
        ready: true,
        channelReady: hasChannelSeed && hasAtToken,
        hasAtToken,
        status: "ready",
        tabId: tab.id,
        tabUrl: reply.url ?? tab.url,
        ...(reply.accountHint ? { accountHint: reply.accountHint } : {}),
        ...(probe?.grecaptcha?.action ? { recaptchaAction: probe.grecaptcha.action } : {}),
        ...(Array.isArray(probe?.grecaptcha?.seenRecaptchaActions) && probe.grecaptcha.seenRecaptchaActions.length > 0
          ? { seenRecaptchaActions: probe.grecaptcha.seenRecaptchaActions }
          : {}),
        checkedAt
      };
    }

    return {
      site: this.siteId,
      supportedKinds: this.supportedKinds,
      ready: false,
      channelReady: false,
      hasAtToken: false,
      status: "tab_not_ready",
      tabId: tab.id,
      tabUrl: reply.url ?? tab.url,
      checkedAt,
      error: createErrorPayload(
        ErrorCode.FLOW_TAB_NOT_READY,
        reply.reason || "Google Flow 工作区尚未就绪。",
        { userAction: FLOW_TAB_RELOAD_HINT }
      )
    };
  }

  async probeTab(tabId, timeoutMs = 12_000, signal) {
    return callFlowDriver(tabId, "probe", {}, timeoutMs, signal);
  }

  async invalidateFlowSeed(tabId) {
    if (this.deps.clearChannelSeed) {
      await this.deps.clearChannelSeed();
    }
    try {
      await chrome.tabs.sendMessage(tabId, { type: "flow:clear_seed_local" }, { frameId: 0 });
    } catch {
    }
  }

  async ensureOnProjectPage(tabId, projectId, ctx) {
    ctx.signal?.throwIfAborted();
    let probe = await this.probeTab(tabId, 12_000, ctx.signal);
    const isTargetProject =
      new RegExp(`/project/${projectId}(?:/|$)`, "i").test(probe.url) ||
      /\/project\/[0-9a-f-]{36}/i.test(probe.url);
    if (!isTargetProject) {
      ctx.reportProgress("warming_channel", `Opening Flow project page (${projectId})`);
      await chrome.tabs.update(tabId, {
        url: `https://flow.google.com/project/${projectId}/chat/new`
      });
      await waitForTabComplete(tabId, 18_000, ctx.signal);
      await sleep(1000, ctx.signal);
      const tab = await chrome.tabs.get(tabId);
      await ensureTabReadyForMessaging(tab, { signal: ctx.signal });
      probe = await this.probeTab(tabId, 12_000, ctx.signal);
    }
    return probe;
  }

  async ensureFreshChatPage(tabId, projectId, ctx) {
    ctx.signal?.throwIfAborted();
    let probe = await this.probeTab(tabId, 10_000, ctx.signal);
    const isFreshNewChat = new RegExp(`/project/${projectId}/chat/new(?:[/?#]|$)`, "i").test(probe.url);
    if (!isFreshNewChat) {
      ctx.reportProgress("warming_channel", `Opening fresh Flow chat page (${projectId})`);
      await chrome.tabs.update(tabId, {
        url: `https://flow.google.com/project/${projectId}/chat/new`
      });
      await waitForTabComplete(tabId, 18_000, ctx.signal);
      await sleep(900, ctx.signal);
      const tab = await chrome.tabs.get(tabId);
      await ensureTabReadyForMessaging(tab, { signal: ctx.signal });
      probe = await this.probeTab(tabId, 10_000, ctx.signal);
    }
    return probe;
  }

  async ensureKeepaliveChatPage(tabId, projectId, chatId, signal) {
    signal?.throwIfAborted();
    let probe = await this.probeTab(tabId, 10_000, signal);
    const navigateTo = async (suffix) => {
      await chrome.tabs.update(tabId, {
        url: `https://flow.google.com${suffix}`
      });
      await waitForTabComplete(tabId, 18_000, signal);
      await sleep(1100, signal);
      const tab = await chrome.tabs.get(tabId);
      await ensureTabReadyForMessaging(tab, { signal });
      return await this.probeTab(tabId, 10_000, signal);
    };

    const targetSuffix = chatId ? `/project/${projectId}/chat/${chatId}` : `/project/${projectId}/chat/new`;
    const targetPattern = new RegExp(
      `${targetSuffix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?:[/?#]|$)`,
      "i"
    );
    if (!targetPattern.test(probe.url)) {
      probe = await navigateTo(targetSuffix);
    }

    // If navigating to an old chatId got redirected back to the project gallery (no /chat/ segment),
    // clear the stale DOM chatId and open /chat/new instead.
    if (chatId && !/\/chat\//i.test(probe.url)) {
      await clearStoredKey(DOM_KEEPALIVE_CHAT_STORAGE_KEY);
      probe = await navigateTo(`/project/${projectId}/chat/new`);
    }
    return probe;
  }

  async pingFlowAgent(options = {}) {
    const message =
      typeof options.message === "string" && options.message.trim().length > 0
        ? options.message.trim()
        : "hi";
    const manual = Boolean(options.manual);
    const preferDom = Boolean(options.preferDom);
    const signal = options.signal;

    // Never open a new Flow tab for keepalive; only keep alive when the user already has one open.
    const candidateTabs = await findOrderedFlowTabs();
    if (candidateTabs.length === 0) {
      return {
        ok: false,
        skipped: true,
        reason: "no_flow_tab",
        message: "未打开 Google Flow 标签页，本次保活跳过。"
      };
    }

    const readiness = await this.checkReadiness({
      verifyAuth: true,
      autoRecover: true,
      autoOpen: false,
      allowReload: !candidateTabs[0]?.active,
      signal
    });
    if (!readiness.ready || readiness.tabId === undefined) {
      return {
        ok: false,
        skipped: true,
        reason: readiness.status || "tab_not_ready",
        message: readiness.error?.message ?? "Google Flow 标签页未就绪或未登录，本次保活跳过。"
      };
    }

    const tabId = readiness.tabId;
    let projectId = await readStoredProjectId();
    if (!projectId) {
      projectId = projectIdFromUrl(readiness.tabUrl ?? "");
    }
    if (!projectId) {
      const resolved = await callFlowDriver(
        tabId,
        "ensureProject",
        { title: AGENT_BRIDGE_PROJECT_TITLE },
        30_000,
        signal
      );
      projectId = resolved?.projectId ?? null;
    }
    if (!projectId) {
      return {
        ok: false,
        skipped: false,
        reason: "project_unavailable",
        message: "无法解析 Flow 保活项目 ID。"
      };
    }
    await storeProjectId(projectId);

    // Do not contend with an active generation job on the same project.
    if (projectLockQueues.get(projectId)?.locked) {
      return {
        ok: false,
        skipped: true,
        reason: "project_busy",
        message: "当前 Flow 项目正有生图任务在运行，本次保活跳过。"
      };
    }

    const releaseProjectLock = await acquireProjectLock(projectId, signal);
    try {
      let probe = await this.probeTab(tabId, 10_000, signal);
      if (!probe.hasAtToken) {
        return {
          ok: false,
          skipped: true,
          reason: "auth_required",
          message: "Flow 会话令牌不可用，需在页面刷新或重新登录。"
        };
      }

      const storedDomChatId = await readStoredDomKeepaliveChatId();
      const storedApiChatId = await readStoredApiKeepaliveChatId();
      const currentPageChatId = chatIdFromUrl(probe.url ?? "");
      let apiAttemptError = null;

      // 1) Prefer silent WebChannel API ping when channel credentials are already warm (never navigates user's tab!).
      if (!preferDom && probe.hasChannelSeed) {
        if (!probe.grecaptcha?.executeAvailable) {
          const gDeadline = Date.now() + 8_000;
          while (Date.now() < gDeadline && !probe.grecaptcha?.executeAvailable) {
            await sleep(600, signal);
            probe = await this.probeTab(tabId, 5_000, signal);
          }
        }
        if (probe.grecaptcha?.executeAvailable) {
          const apiChatId = storedDomChatId ?? storedApiChatId ?? currentPageChatId ?? generateUuid();
          try {
            const apiRes = await callFlowDriver(
              tabId,
              "pingAgentChannel",
              {
                projectId,
                chatId: apiChatId,
                prompt: message,
                action: probe.grecaptcha?.action ?? FLOW_CHAT_RECAPTCHA_ACTION,
                timeoutMs: 22_000,
                noopTimeoutMs: 12_000
              },
              26_000,
              signal
            );
            await storeApiKeepaliveChatId(apiRes.chatId ?? apiChatId);
            const replySuffix = apiRes.replyPreview ? ` · 回复：「${apiRes.replyPreview}」` : "";
            const shortChat = String(apiRes.chatId ?? apiChatId).slice(0, 8);
            return {
              ok: true,
              skipped: false,
              method: "api",
              projectId,
              chatId: apiRes.chatId ?? apiChatId,
              reusedChat: Boolean(storedDomChatId || storedApiChatId || currentPageChatId),
              recaptchaActionUsed: apiRes.recaptchaActionUsed ?? null,
              creationFrames: apiRes.creationFrames ?? 0,
              replyPreview: apiRes.replyPreview ?? null,
              elapsedMs: apiRes.elapsedMs ?? 0,
              message: `API 静默发送 "${message}" 成功（会话 ${shortChat}，未切页）${replySuffix}`
            };
          } catch (err) {
            const wabErr = WabError.fromUnknown(err);
            apiAttemptError = wabErr;
            const isStaleChannel =
              wabErr.code === ErrorCode.FLOW_TAB_NOT_READY ||
              wabErr.details?.staleChannel === true ||
              (wabErr.code === ErrorCode.AUTH_REQUIRED &&
                /noop|X-Server-Token|channel/i.test(wabErr.message));
            if (isStaleChannel) {
              await this.invalidateFlowSeed(tabId);
              return {
                ok: false,
                skipped: false,
                reason: "channel_expired",
                message: "Flow 通道凭据（X-Server-Token）已过期，请在 Flow 页面手动发一次 \"hi\" 重新激活通道。",
                details: wabErr.details ?? null
              };
            }
            throw wabErr;
          }
        }
      }

      if (!preferDom) {
        return {
          ok: false,
          skipped: true,
          reason: "channel_not_ready",
          message: "Flow 通道尚未预热，请在 Flow 页面手动发一次 \"hi\" 以激活 API 通道（激活后每 55–65 分钟自动保活）。"
        };
      }

      // 2) Fallback to DOM chat submission to mint/refresh X-Server-Token (only when tab isn't focused by user unless manual).
      const liveTab = await chrome.tabs.get(tabId).catch(() => null);
      if (!manual && liveTab && (await isTabFocusedByUser(liveTab))) {
        return {
          ok: false,
          skipped: true,
          reason: "tab_active_deferred",
          message: "检测到你正在查看 Flow 页面，本次 DOM 通道刷新已顺延 5 分钟。"
        };
      }

      // Only reuse a chatId proven to be a real browser /chat/<uuid> route (never an unverified API UUID).
      const domTargetChatId = storedDomChatId ?? currentPageChatId ?? null;

      const sendViaDom = async (targetChatId) => {
        const landedProbe = await this.ensureKeepaliveChatPage(tabId, projectId, targetChatId, signal);
        return {
          landedUrl: landedProbe.url,
          domRes: await callFlowDriver(
            tabId,
            "domSendChatMessage",
            {
              text: message,
              timeoutMs: 42_000
            },
            48_000,
            signal
          )
        };
      };

      let outcome;
      try {
        outcome = await sendViaDom(domTargetChatId);
      } catch (err) {
        if (domTargetChatId) {
          await clearStoredKey(DOM_KEEPALIVE_CHAT_STORAGE_KEY);
          outcome = await sendViaDom(null);
        } else {
          throw err;
        }
      }

      const { domRes, landedUrl } = outcome;
      const resolvedDomChatId = domRes.chatId ?? chatIdFromUrl(landedUrl ?? "") ?? null;
      if (resolvedDomChatId) {
        await storeDomKeepaliveChatId(resolvedDomChatId);
      }

      return {
        ok: true,
        skipped: false,
        method: "dom",
        projectId,
        chatId: resolvedDomChatId,
        landedUrl,
        reusedChat: Boolean(storedDomChatId && resolvedDomChatId === storedDomChatId),
        submittedVia: domRes.submittedVia ?? null,
        hasChannelSeed: Boolean(domRes.hasChannelSeed),
        observedChannelRequests: domRes.observedChannelRequests ?? 0,
        fallbackFromStaleApi: Boolean(apiAttemptError),
        elapsedMs: domRes.elapsedMs ?? 0,
        message: domRes.hasChannelSeed
          ? `DOM 发送 "${message}" 成功并已刷新通道（${domRes.submittedVia ?? "ok"}）`
          : `DOM 已触发发送 "${message}"（${domRes.submittedVia ?? "ok"}）`
      };
    } finally {
      releaseProjectLock();
    }
  }

  async executeJob(job, ctx) {
    ctx.signal?.throwIfAborted();
    if (job.kind !== "image") {
      throw new WabError(
        createErrorPayload(
          ErrorCode.SITE_NOT_SUPPORTED,
          `Flow adapter only supports "image" jobs, received "${job.kind}".`
        )
      );
    }
    const input = job.input;
    let resolution = "2k";
    if (input.resolution !== undefined && String(input.resolution).trim().length > 0) {
      try {
        resolution = normalizeImageResolution(input.resolution);
      } catch (err) {
        throw new WabError(
          createErrorPayload(ErrorCode.INVALID_ARGS, err instanceof Error ? err.message : "Invalid resolution.", {
            details: { resolution: input.resolution, supported: [...FLOW_IMAGE_RESOLUTIONS] }
          })
        );
      }
    }

    let aspectRatioEnum = null;
    let rawAspectRatio = "";
    if (input.aspectRatio !== undefined) {
      if (typeof input.aspectRatio !== "string") {
        throw new WabError(createErrorPayload(ErrorCode.INVALID_ARGS, "input.aspectRatio must be a string."));
      }
      rawAspectRatio = input.aspectRatio.trim();
      aspectRatioEnum = resolveFlowAspectRatioEnum(rawAspectRatio);
      if (rawAspectRatio.length === 0 || aspectRatioEnum === null) {
        throw new WabError(
          createErrorPayload(
            ErrorCode.INVALID_ARGS,
            `Unsupported Flow aspect ratio "${input.aspectRatio}". Supported values: ${Object.keys(FLOW_ASPECT_RATIO_ENUM).join(", ")}.`
          )
        );
      }
    }

    const requestedProjectId = normalizeFlowProjectIdOverride(input.projectId);
    ctx.signal?.throwIfAborted();
    ctx.reportProgress("checking_readiness", "Checking Google Flow tab and session (auto-opening if needed)");
    const readiness = await this.checkReadiness({
      verifyAuth: true,
      autoRecover: true,
      autoOpen: true,
      allowReload: true,
      signal: ctx.signal
    });
    ctx.signal?.throwIfAborted();
    if (!readiness.ready || readiness.tabId === undefined) {
      throw new WabError(
        readiness.error ??
          createErrorPayload(ErrorCode.FLOW_TAB_NOT_READY, "Google Flow tab is not ready.", {
            userAction: "Open https://flow.google.com/ and sign in."
          })
      );
    }

    const tabId = readiness.tabId;
    const totalRequested = Math.min(
      MAX_PROJECT_IMAGES,
      Math.max(1, Number.isFinite(input.count) ? Number(input.count) : 1)
    );
    const deadline = Date.now() + Math.max(30, job.timeoutSec ?? 180) * 1000;

    let project;
    if (requestedProjectId) {
      ctx.reportProgress("resolving_project", `Using requested Flow project (${requestedProjectId})`);
      project = { projectId: requestedProjectId, created: false };
    } else {
      const storedProjectId = await readStoredProjectId();
      const tabProjectId = projectIdFromUrl(readiness.tabUrl ?? "");
      if (storedProjectId) {
        project = { projectId: storedProjectId, created: false };
      } else if (tabProjectId) {
        project = { projectId: tabProjectId, created: false };
      } else {
        ctx.reportProgress("resolving_project", `Resolving Flow project "${AGENT_BRIDGE_PROJECT_TITLE}"`);
        project = await callFlowDriver(
          tabId,
          "ensureProject",
          { title: AGENT_BRIDGE_PROJECT_TITLE },
          45_000,
          ctx.signal
        );
      }
      await storeProjectId(project.projectId);
    }

    let probe = await this.ensureOnProjectPage(tabId, project.projectId, ctx);
    if (!probe.hasAtToken) {
      throw new WabError(
        createErrorPayload(
          ErrorCode.AUTH_REQUIRED,
          "Flow XSRF token (WIZ_global_data.SNlM0e) is unavailable in the Flow tab.",
          { userAction: FLOW_TAB_RELOAD_HINT, details: { probe } }
        )
      );
    }

    // Upload references if provided (uses batchexecute, does not require WebChannel)
    const refs = job.refs ?? [];
    const refMediaIds = [];
    const excludedMediaIds = [];
    if (refs.length > 0) {
      for (let i = 0; i < refs.length; i++) {
        ctx.signal?.throwIfAborted();
        const ref = refs[i];
        ctx.reportProgress("uploading_refs", `Uploading reference image ${i + 1}/${refs.length}`, i, refs.length);
        const refData = await ctx.fetchRefBytes(job.id, ref.index);
        const inspectedRef = inspectImageBytes(refData.bytes);
        const mimeType =
          inspectedRef?.mimeType ??
          (refData.mimeType && refData.mimeType !== "application/octet-stream"
            ? refData.mimeType
            : ref.mimeType || "image/png");
        const uploaded = await callFlowDriver(
          tabId,
          "uploadRef",
          {
            projectId: project.projectId,
            base64Data: bytesToBase64(refData.bytes),
            mimeType,
            filename: refData.filename || ref.filename || `ref-${ref.index}.png`
          },
          60_000,
          ctx.signal
        );
        refMediaIds.push(uploaded.mediaId);
        excludedMediaIds.push(uploaded.mediaId);
        if (uploaded.assetId) excludedMediaIds.push(uploaded.assetId);
      }
    }

    let aspectRatioApplied = false;
    const submitted = [];
    let domFallbackUsed = false;
    const releaseProjectLock = await acquireProjectLock(project.projectId, ctx.signal);
    try {
      ctx.signal?.throwIfAborted();
      if (aspectRatioEnum !== null) {
        ctx.reportProgress("configuring_defaults", `Applying Flow aspect ratio ${rawAspectRatio}`);
        await callFlowDriver(
          tabId,
          "setImageDefaults",
          {
            projectId: project.projectId,
            aspectRatio: aspectRatioEnum,
            count: 1,
            modelKey: FLOW_DEFAULT_IMAGE_MODEL_KEY
          },
          30_000,
          ctx.signal
        );
        aspectRatioApplied = true;
      }

      for (let turnIndex = 0; turnIndex < totalRequested; turnIndex++) {
        ctx.signal?.throwIfAborted();
        const remainingMs = Math.max(15_000, deadline - Date.now());
        const driverTimeoutMs = Math.min(Math.max(15_000, remainingMs - 20_000), 300_000);

        probe = await this.probeTab(tabId, 8000, ctx.signal);
        let useDomSubmit = !probe.hasChannelSeed;

        if (!useDomSubmit) {
          // Ensure grecaptcha is loaded before API replay
          if (!probe.grecaptcha?.executeAvailable) {
            const gDeadline = Date.now() + 12_000;
            while (Date.now() < gDeadline && !probe.grecaptcha?.executeAvailable) {
              await sleep(800, ctx.signal);
              probe = await this.probeTab(tabId, 5000, ctx.signal);
            }
          }
          if (!probe.grecaptcha?.executeAvailable) {
            useDomSubmit = refMediaIds.length === 0;
          }
        }

        let result = null;
        if (!useDomSubmit) {
          ctx.reportProgress(
            "submitting_prompt",
            `Submitting prompt via Flow API (${turnIndex + 1}/${totalRequested})`,
            turnIndex,
            totalRequested
          );
          try {
            result = await callFlowDriver(
              tabId,
              "submitTurn",
              {
                projectId: project.projectId,
                prompt: input.prompt,
                timeoutMs: driverTimeoutMs,
                noopTimeoutMs: 15_000,
                ...(refMediaIds.length > 0 ? { refMediaIds, excludedMediaIds } : {})
              },
              Math.min(driverTimeoutMs + 10_000, Math.max(15_000, deadline - Date.now() - 4000)),
              ctx.signal
            );
          } catch (err) {
            const wabErr = WabError.fromUnknown(err);
            const isStaleChannel =
              wabErr.code === ErrorCode.FLOW_TAB_NOT_READY ||
              (wabErr.code === ErrorCode.AUTH_REQUIRED &&
                /noop|X-Server-Token|channel/i.test(wabErr.message));
            if (isStaleChannel) {
              await this.invalidateFlowSeed(tabId);
              if (refMediaIds.length === 0) {
                useDomSubmit = true;
              } else {
                throw new WabError(
                  createErrorPayload(
                    ErrorCode.FLOW_TAB_NOT_READY,
                    "Flow 通道凭据已过期且当前为垫图任务（--ref），无法用纯文本 DOM 提交替代。",
                    {
                      userAction:
                        "请先跑一次不带 --ref 的文生图（会自动通过页面 DOM 激活新通道凭据），或在 Flow 页面手动生成一次后再重试垫图任务。"
                    }
                  )
                );
              }
            } else {
              throw wabErr;
            }
          }
        }

        if (useDomSubmit) {
          if (refMediaIds.length > 0) {
            throw new WabError(
              createErrorPayload(
                ErrorCode.FLOW_TAB_NOT_READY,
                "Flow 通道凭据尚未激活且当前为垫图任务（--ref），为防漏传参考图不会使用纯文本 DOM 提交。",
                {
                  userAction:
                    "请先运行一次普通文生图（会自动用页面 DOM 激活通道），或在 Flow 页面手动生成一次后再执行带 --ref 的任务。"
                }
              )
            );
          }
          ctx.reportProgress(
            "warming_channel_dom",
            `Auto-warming Flow channel via page DOM with your prompt (${turnIndex + 1}/${totalRequested})`,
            turnIndex,
            totalRequested
          );
          await this.ensureFreshChatPage(tabId, project.projectId, ctx);
          const domRemainingMs = Math.max(15_000, deadline - Date.now());
          const domTimeoutMs = Math.min(Math.max(15_000, domRemainingMs - 12_000), 300_000);
          domFallbackUsed = true;
          result = await callFlowDriver(
            tabId,
            "domSubmitPrompt",
            {
              projectId: project.projectId,
              prompt: input.prompt,
              ...(rawAspectRatio ? { aspectRatio: rawAspectRatio } : {}),
              timeoutMs: domTimeoutMs,
              excludedMediaIds
            },
            Math.min(domTimeoutMs + 8000, Math.max(15_000, deadline - Date.now() - 3000)),
            ctx.signal
          );
        }

        ctx.reportProgress(
          "generation_complete",
          `Flow returned ${result.media.length} image(s) for turn ${turnIndex + 1}`,
          turnIndex + 1,
          totalRequested
        );
        submitted.push({ chatId: result.chatId, media: result.media });
      }
    } finally {
      releaseProjectLock();
    }

    const collected = [];
    for (const turn of submitted) {
      for (const record of turn.media) {
        if (collected.length >= MAX_PROJECT_IMAGES) break;
        const candidates = buildFlowDownloadCandidates(record);
        if (candidates.length > 0) {
          collected.push({ record, sourceMediaId: record.mediaId, upscaled: false, candidates });
        }
      }
    }
    if (collected.length === 0) {
      throw new WabError(
        createErrorPayload(
          ErrorCode.PROTOCOL_CHANGED,
          "Flow finished the turn but no downloadable media record was returned.",
          { details: { projectId: project.projectId, turns: submitted.map((s) => s.chatId) } }
        )
      );
    }

    const needsUpscale = resolution === "4k" || resolution === "8k";
    if (needsUpscale) {
      for (let i = 0; i < collected.length; i++) {
        ctx.signal?.throwIfAborted();
        const entry = collected[i];
        const remainingMs = Math.max(15_000, deadline - Date.now());
        const driverTimeoutMs = Math.min(Math.max(15_000, remainingMs - 20_000), 300_000);
        ctx.reportProgress(
          "upscaling",
          `Upscaling image ${i + 1}/${collected.length} to ${resolution.toUpperCase()}`,
          i,
          collected.length
        );
        const upscaled = await callFlowDriver(
          tabId,
          "upscaleImage",
          {
            mediaId: entry.record.mediaId,
            projectId: project.projectId,
            resolution,
            timeoutMs: driverTimeoutMs
          },
          driverTimeoutMs + 20_000,
          ctx.signal
        );
        const upscaledCandidates = buildFlowDownloadCandidates(upscaled.record);
        if (upscaledCandidates.length === 0) {
          throw new WabError(
            createErrorPayload(
              ErrorCode.PROTOCOL_CHANGED,
              `Flow ${resolution.toUpperCase()} upscale finished but returned no downloadable URL.`
            )
          );
        }
        entry.record = upscaled.record;
        entry.sourceMediaId = upscaled.sourceMediaId;
        entry.upscaled = true;
        entry.candidates = upscaledCandidates;
      }
    }

    const minAcceptedLongEdge = resolution === "8k" ? 6000 : resolution === "4k" ? 3000 : 512;
    const downloaded = [];
    let artifactCount = 0;
    for (const { record, sourceMediaId, upscaled, candidates } of collected) {
      ctx.signal?.throwIfAborted();
      ctx.reportProgress(
        "downloading",
        `Downloading ${resolution.toUpperCase()} image ${artifactCount + 1}/${collected.length}`,
        artifactCount,
        collected.length
      );
      let best = null;
      let usedUrl = candidates[0];
      let lastError = null;
      for (const url of candidates) {
        ctx.signal?.throwIfAborted();
        try {
          const current = await downloadAsset(url, ctx.signal);
          if (!best || current.width * current.height > best.width * best.height) {
            best = current;
            usedUrl = url;
          }
          const longEdge = Math.max(current.width, current.height);
          if (needsUpscale ? longEdge >= minAcceptedLongEdge : longEdge > minAcceptedLongEdge) break;
        } catch (err) {
          if (ctx.signal?.aborted) throw err;
          lastError = err;
        }
      }
      if (!best) {
        throw new WabError(
          createErrorPayload(
            ErrorCode.PROTOCOL_CHANGED,
            `Could not download generated image: ${lastError instanceof Error ? lastError.message : String(lastError)}`,
            { details: { mediaId: record.mediaId, candidates: candidates.map(tail) } }
          )
        );
      }
      const actualLongEdge = Math.max(best.width, best.height);
      if (needsUpscale && actualLongEdge < minAcceptedLongEdge) {
        throw new WabError(
          createErrorPayload(
            ErrorCode.PROTOCOL_CHANGED,
            `Flow ${resolution.toUpperCase()} upscale returned smaller image than expected (${best.width}x${best.height}).`
          )
        );
      }
      await ctx.uploadArtifact(job.id, artifactCount, best.bytes, best.mimeType);
      downloaded.push({
        record,
        sourceMediaId,
        upscaled: Boolean(upscaled && needsUpscale && actualLongEdge >= minAcceptedLongEdge),
        sourceUrl: usedUrl,
        bytes: best.bytes.byteLength,
        width: best.width,
        height: best.height,
        mimeType: best.mimeType
      });
      artifactCount++;
    }

    return {
      artifactCount,
      metadata: {
        site: this.siteId,
        projectId: project.projectId,
        projectCreated: project.created,
        resolution,
        upscaled: downloaded.length > 0 && downloaded.every((d) => d.upscaled),
        domAutoWarmupUsed: domFallbackUsed,
        chatIds: submitted.map((s) => s.chatId),
        turns: submitted.map((s) => ({ chatId: s.chatId, mediaCount: s.media.length })),
        refCount: refMediaIds.length,
        ...(refMediaIds.length > 0 ? { refMediaIds } : {}),
        media: downloaded.map(
          ({ record, sourceMediaId, upscaled, sourceUrl, bytes, width, height, mimeType }) => ({
            mediaId: record.mediaId,
            sourceMediaId,
            upscaled,
            resolution,
            turnId: record.turnId ?? null,
            width,
            height,
            mimeType,
            bytes,
            sourceHost: (() => {
              try {
                return new URL(sourceUrl).host;
              } catch {
                return "unknown";
              }
            })(),
            sourceUrlTail: tail(sourceUrl)
          })
        ),
        aspectRatioApplied,
        ...(rawAspectRatio ? { aspectRatio: rawAspectRatio, aspectRatioEnum } : {})
      }
    };
  }
}

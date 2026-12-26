import { inspectAudioBytes } from "../shared/audio.js";
import { createErrorPayload, ErrorCode, WabError } from "../shared/errors.js";
import {
  buildFlowMusicDownloadUrl,
  FLOWMUSIC_API_PREFIX,
  FLOWMUSIC_DEFAULT_FORMAT,
  FLOWMUSIC_MAX_COUNT,
  FLOWMUSIC_MEDIA_ORIGIN,
  FLOWMUSIC_ORIGIN,
  normalizeFlowMusicAudioFormat,
  normalizeFlowMusicConversationId
} from "../shared/flowmusic.js";
import {
  abortReasonMessage,
  ensureTabReadyForMessaging,
  openBackgroundSiteTab,
  reinjectSiteScripts,
  sendTabMessageWithTimeout,
  sleep,
  throwIfAborted,
  waitForTabComplete
} from "./tab-utils.js";

const FLOWMUSIC_TAB_PATTERNS = ["https://www.flowmusic.app/*", "https://flowmusic.app/*"];
const FLOWMUSIC_TAB_RELOAD_HINT =
  "点击扩展弹窗顶部的「一键修复与重连」，或在 https://www.flowmusic.app/ 页面刷新后稍等 1 秒重试。";
const FORMAT_TO_EXT = { wav: ".wav", m4a: ".m4a" };
const FLOWMUSIC_KEEPALIVE_RELOAD_COOLDOWN_MS = 10 * 60_000;
const lastKeepaliveReloadAt = new Map();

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

function stripUrlQueryAndHash(raw) {
  if (!raw) return undefined;
  try {
    const parsed = new URL(raw);
    return `${parsed.origin}${parsed.pathname}`;
  } catch {
    return raw.split(/[?#]/)[0] || undefined;
  }
}

function scoreFlowMusicTab(tab) {
  const url = tab.url ?? "";
  let score = 0;
  if (url.startsWith(`${FLOWMUSIC_ORIGIN}/`)) score += 100;
  else if (url.startsWith("https://flowmusic.app/")) score += 60;
  if (url.includes("/session")) score += 30;
  if (!tab.discarded) score += 20;
  if (tab.active) score += 15;
  if (tab.status === "complete") score += 10;
  return score;
}

async function findOrderedFlowMusicTabs() {
  const tabs = await chrome.tabs.query({ url: FLOWMUSIC_TAB_PATTERNS });
  return [...tabs].sort((a, b) => scoreFlowMusicTab(b) - scoreFlowMusicTab(a));
}

function toErrorCode(rawCode, fallback) {
  if (rawCode && Object.values(ErrorCode).includes(rawCode)) return rawCode;
  return fallback;
}

function toWabError(error, fallbackCode) {
  const payload = error ?? {};
  const code = toErrorCode(payload.code, fallbackCode);
  const retryAfterMs =
    typeof payload.retryAfterMs === "number" && Number.isFinite(payload.retryAfterMs) && payload.retryAfterMs > 0
      ? Math.floor(payload.retryAfterMs)
      : undefined;
  const details =
    payload.details || retryAfterMs !== undefined
      ? { ...(payload.details ?? {}), ...(retryAfterMs !== undefined ? { retryAfterMs } : {}) }
      : undefined;
  return new WabError(
    createErrorPayload(code, payload.message ?? "Flow Music page RPC failed.", {
      ...(payload.userAction !== undefined ? { userAction: payload.userAction } : {}),
      ...(payload.retryable !== undefined ? { retryable: payload.retryable } : {}),
      ...(details ? { details } : {})
    })
  );
}

let adapterRpcSeq = 0;
const conversationLockQueues = new Map();

function acquireConversationLock(conversationId, signal) {
  throwIfAborted(signal, "Job was cancelled while waiting for conversation lock.");
  let queue = conversationLockQueues.get(conversationId);
  if (!queue) {
    queue = { locked: false, waiters: [] };
    conversationLockQueues.set(conversationId, queue);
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
        if (conversationLockQueues.get(conversationId) === q) conversationLockQueues.delete(conversationId);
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
          createErrorPayload(ErrorCode.TIMEOUT, abortReasonMessage(signal), { retryable: false })
        )
      );
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    activeQueue.waiters.push(waiter);
  });
}

async function callFlowMusicDriver(tabId, method, params, timeoutMs, signal) {
  throwIfAborted(signal, `Flow Music RPC "${method}" cancelled`);
  const rpcId = `fm_${Date.now()}_${++adapterRpcSeq}`;
  let reply;
  let onAbort;
  const sendPromise = (async () => {
    try {
      return await sendTabMessageWithTimeout(
        tabId,
        { type: "flowmusic:rpc", rpcId, method, params, timeoutMs },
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
          ErrorCode.TAB_NOT_READY,
          `Flow Music tab did not answer "${method}": ${err instanceof Error ? err.message : String(err)}`,
          { userAction: FLOWMUSIC_TAB_RELOAD_HINT }
        )
      );
    }
  })();

  try {
    if (signal) {
      const abortPromise = new Promise((_, reject) => {
        onAbort = () => {
          const reason = abortReasonMessage(signal, `Flow Music RPC "${method}" cancelled`);
          void chrome.tabs
            .sendMessage(tabId, { type: "flowmusic:rpc_cancel", rpcId, reason }, { frameId: 0 })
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

function getSafeMediaFallbackUrl(clip, format) {
  const raw = format === "wav" ? clip.wavUrl : clip.audioUrl;
  if (!raw || typeof raw !== "string") return null;
  try {
    const parsed = new URL(raw);
    return parsed.origin === FLOWMUSIC_MEDIA_ORIGIN ? parsed.href : null;
  } catch {
    return null;
  }
}

export class FlowMusicSiteAdapter {
  constructor(deps) {
    this.deps = deps;
    this.siteId = "flowmusic";
    this.supportedKinds = ["music", "sfx"];
  }

  async checkReadiness(options = {}) {
    const checkedAt = new Date().toISOString();
    let candidateTabs = await findOrderedFlowMusicTabs();

    if (candidateTabs.length === 0 && options.autoOpen) {
      const opened = await openBackgroundSiteTab(`${FLOWMUSIC_ORIGIN}/`, options.signal);
      if (opened) candidateTabs = [opened];
    }

    if (candidateTabs.length === 0) {
      return {
        site: this.siteId,
        supportedKinds: this.supportedKinds,
        ready: false,
        status: "tab_not_ready",
        checkedAt,
        error: createErrorPayload(
          ErrorCode.TAB_NOT_READY,
          "未检测到打开的 Flow Music 标签页。",
          { userAction: "直接执行音频生成或运行 'wab repair --site flowmusic' 可自动在后台打开 https://www.flowmusic.app/。" }
        )
      };
    }

    let bestFailure = null;
    const recordFailure = (priority, status) => {
      if (!bestFailure || priority > bestFailure.priority) bestFailure = { priority, status };
    };

    for (let tab of candidateTabs) {
      if (tab.id === undefined) continue;
      if (options.autoRecover || tab.discarded || tab.frozen) {
        tab =
          (await ensureTabReadyForMessaging(tab, {
            signal: options.signal,
            allowReload: Boolean(options.allowReload)
          })) ?? tab;
      }
      const safeTabUrl = stripUrlQueryAndHash(tab.url);
      if (tab.url && !tab.url.startsWith(`${FLOWMUSIC_ORIGIN}/`)) {
        recordFailure(1, {
          site: this.siteId,
          supportedKinds: this.supportedKinds,
          ready: false,
          status: "tab_not_ready",
          tabId: tab.id,
          ...(safeTabUrl ? { tabUrl: safeTabUrl } : {}),
          checkedAt,
          error: createErrorPayload(
            ErrorCode.TAB_NOT_READY,
            `Flow Music 标签页当前位于 ${safeTabUrl ?? "flowmusic.app"}，需切换到 ${FLOWMUSIC_ORIGIN}/。`,
            { userAction: `请访问 ${FLOWMUSIC_ORIGIN}/。` }
          )
        });
        continue;
      }

      // Push any cached auth seed proactively before calling checkAuth
      const cachedSeed = await this.deps.getAuthSeed();
      if (cachedSeed) {
        try {
          await chrome.tabs.sendMessage(
            tab.id,
            { type: "flowmusic:push_auth", seed: cachedSeed },
            { frameId: 0 }
          );
        } catch {
        }
      }

      let reply = null;
      try {
        reply = await callFlowMusicDriver(
          tab.id,
          "checkAuth",
          { verifyAuth: options.verifyAuth ?? true },
          15_000,
          options.signal
        );
      } catch (err) {
        const injected = await reinjectSiteScripts(tab.id, tab.url);
        if (injected) {
          await sleep(400, options.signal).catch(() => {});
          if (cachedSeed) {
            try {
              await chrome.tabs.sendMessage(
                tab.id,
                { type: "flowmusic:push_auth", seed: cachedSeed },
                { frameId: 0 }
              );
            } catch {
            }
          }
          try {
            reply = await callFlowMusicDriver(
              tab.id,
              "checkAuth",
              { verifyAuth: options.verifyAuth ?? true },
              15_000,
              options.signal
            );
          } catch (retryErr) {
            err = retryErr;
          }
        }

        if (!reply) {
          const wabErr = WabError.fromUnknown(err, ErrorCode.TAB_NOT_READY);
          if (wabErr.code === ErrorCode.AUTH_REQUIRED) {
            recordFailure(4, {
              site: this.siteId,
              supportedKinds: this.supportedKinds,
              ready: false,
              status: "auth_required",
              tabId: tab.id,
              ...(safeTabUrl ? { tabUrl: safeTabUrl } : {}),
              checkedAt,
              error: wabErr.toPayload()
            });
            continue;
          }
          recordFailure(2, {
            site: this.siteId,
            supportedKinds: this.supportedKinds,
            ready: false,
            status: "tab_not_ready",
            tabId: tab.id,
            ...(safeTabUrl ? { tabUrl: safeTabUrl } : {}),
            checkedAt,
            error: createErrorPayload(
              ErrorCode.TAB_NOT_READY,
              "Flow Music 页面脚本暂未响应。",
              { userAction: FLOWMUSIC_TAB_RELOAD_HINT }
            )
          });
          continue;
        }
      }

      const safeReplyUrl = stripUrlQueryAndHash(reply?.url) ?? safeTabUrl;
      if (reply?.ready && reply.status === "ready") {
        return {
          site: this.siteId,
          supportedKinds: this.supportedKinds,
          ready: true,
          status: "ready",
          tabId: tab.id,
          ...(safeReplyUrl ? { tabUrl: safeReplyUrl } : {}),
          ...(reply.accountHint ? { accountHint: reply.accountHint } : {}),
          checkedAt
        };
      }
      if (reply?.status === "auth_required") {
        recordFailure(5, {
          site: this.siteId,
          supportedKinds: this.supportedKinds,
          ready: false,
          status: "auth_required",
          tabId: tab.id,
          ...(safeReplyUrl ? { tabUrl: safeReplyUrl } : {}),
          checkedAt,
          error: createErrorPayload(
            ErrorCode.AUTH_REQUIRED,
            reply.reason || "Flow Music 尚未登录。",
            { userAction: `请在浏览器中登录 ${FLOWMUSIC_ORIGIN}/ 账号。` }
          )
        });
        continue;
      }
      recordFailure(3, {
        site: this.siteId,
        supportedKinds: this.supportedKinds,
        ready: false,
        status: reply?.status === "error" ? "error" : "tab_not_ready",
        tabId: tab.id,
        ...(safeReplyUrl ? { tabUrl: safeReplyUrl } : {}),
        checkedAt,
        error: createErrorPayload(
          reply?.status === "error" ? ErrorCode.INTERNAL_ERROR : ErrorCode.TAB_NOT_READY,
          reply?.reason || "Flow Music 标签页尚未完成凭据捕获。",
          { userAction: FLOWMUSIC_TAB_RELOAD_HINT }
        )
      });
    }

    if (bestFailure) return bestFailure.status;
    return {
      site: this.siteId,
      supportedKinds: this.supportedKinds,
      ready: false,
      status: "tab_not_ready",
      checkedAt,
      error: createErrorPayload(ErrorCode.TAB_NOT_READY, "No ready Flow Music tab found.", {
        userAction: `Open ${FLOWMUSIC_ORIGIN}/ in Chrome/Edge and sign in.`
      })
    };
  }

  async downloadAndVerifyClip(clip, format, authSeed, tabId, signal) {
    const fetcher = this.deps.fetchImpl ?? fetch;
    const expectedExt = FORMAT_TO_EXT[format];
    if (!expectedExt) {
      throw new WabError(
        createErrorPayload(ErrorCode.INVALID_ARGS, `Unsupported Flow Music format "${String(format)}".`)
      );
    }
    const primaryUrl = buildFlowMusicDownloadUrl(clip.id, format);
    const parsedPrimary = new URL(primaryUrl);
    if (parsedPrimary.origin !== FLOWMUSIC_ORIGIN || !parsedPrimary.pathname.startsWith(FLOWMUSIC_API_PREFIX)) {
      throw new WabError(
        createErrorPayload(ErrorCode.PROTOCOL_CHANGED, "Unexpected Flow Music download origin or path.")
      );
    }

    const validateBytes = (bytes, sourceHost) => {
      if (bytes.byteLength === 0) throw new Error("Downloaded audio body is empty.");
      const meta = inspectAudioBytes(bytes);
      if (!meta) throw new Error("Downloaded response body is not a recognized audio file.");
      if (meta.ext !== expectedExt) {
        throw new Error(`Downloaded audio format mismatch: expected ${expectedExt}, got ${meta.ext}.`);
      }
      return {
        bytes,
        mimeType: meta.mimeType,
        ext: meta.ext,
        ...(meta.durationSec !== undefined ? { durationSec: meta.durationSec } : {}),
        ...(meta.sampleRate !== undefined ? { sampleRate: meta.sampleRate } : {}),
        ...(meta.channels !== undefined ? { channels: meta.channels } : {}),
        ...(meta.bitsPerSample !== undefined ? { bitsPerSample: meta.bitsPerSample } : {}),
        sourceHost
      };
    };

    const primaryHeaders = {};
    if (authSeed?.authorization) primaryHeaders.Authorization = authSeed.authorization;
    let primaryError = null;
    let primaryAuthError = null;
    throwIfAborted(signal);
    try {
      const res = await fetcher(parsedPrimary.href, {
        method: "GET",
        credentials: "include",
        cache: "no-store",
        redirect: "error",
        ...(Object.keys(primaryHeaders).length > 0 ? { headers: primaryHeaders } : {}),
        ...(signal ? { signal } : {})
      });
      if (res.status === 401 || res.status === 403) {
        await this.deps.clearAuthSeed();
        try {
          await chrome.tabs.sendMessage(tabId, { type: "flowmusic:clear_auth_local" }, { frameId: 0 });
        } catch {
        }
        primaryAuthError = new WabError(
          createErrorPayload(
            ErrorCode.AUTH_REQUIRED,
            `Flow Music audio download rejected authentication (HTTP ${res.status}).`,
            { userAction: `请重新登录 ${FLOWMUSIC_ORIGIN}/。`, details: { clipId: clip.id, status: res.status } }
          )
        );
        primaryError = primaryAuthError;
      } else if (!res.ok) {
        primaryError = new Error(`Primary download returned HTTP ${res.status}.`);
      } else {
        return validateBytes(new Uint8Array(await res.arrayBuffer()), parsedPrimary.host);
      }
    } catch (err) {
      if (signal?.aborted) {
        throw new WabError(createErrorPayload(ErrorCode.TIMEOUT, abortReasonMessage(signal), { retryable: false }));
      }
      primaryError = err;
    }

    const fallbackUrl = getSafeMediaFallbackUrl(clip, format);
    if (fallbackUrl) {
      throwIfAborted(signal);
      try {
        const res = await fetcher(fallbackUrl, {
          method: "GET",
          credentials: "omit",
          cache: "no-store",
          ...(signal ? { signal } : {})
        });
        if (!res.ok) throw new Error(`Fallback download returned HTTP ${res.status}.`);
        return validateBytes(new Uint8Array(await res.arrayBuffer()), new URL(fallbackUrl).host);
      } catch (err) {
        if (signal?.aborted) {
          throw new WabError(createErrorPayload(ErrorCode.TIMEOUT, abortReasonMessage(signal), { retryable: false }));
        }
        if (primaryAuthError) throw primaryAuthError;
        throw new WabError(
          createErrorPayload(
            ErrorCode.PROTOCOL_CHANGED,
            `Failed to download Flow Music ${format.toUpperCase()} audio: ${err instanceof Error ? err.message : String(err)}`
          )
        );
      }
    }

    if (primaryAuthError) throw primaryAuthError;
    throw new WabError(
      createErrorPayload(
        ErrorCode.PROTOCOL_CHANGED,
        `Failed to download Flow Music ${format.toUpperCase()} audio: ${primaryError instanceof Error ? primaryError.message : String(primaryError)}`
      )
    );
  }

  async executeJob(job, ctx) {
    throwIfAborted(ctx.signal);
    if (job.kind !== "music" && job.kind !== "sfx") {
      throw new WabError(
        createErrorPayload(ErrorCode.SITE_NOT_SUPPORTED, `Flow Music does not support "${job.kind}".`)
      );
    }
    const input = job.input;
    const prompt = typeof input.prompt === "string" ? input.prompt.trim() : "";
    if (!prompt) {
      throw new WabError(createErrorPayload(ErrorCode.INVALID_ARGS, "input.prompt must be a non-empty string."));
    }
    const format = normalizeFlowMusicAudioFormat(input.format ?? FLOWMUSIC_DEFAULT_FORMAT);
    const count = input.count === undefined ? 1 : Number(input.count);
    if (!Number.isInteger(count) || count < 1 || count > FLOWMUSIC_MAX_COUNT) {
      throw new WabError(createErrorPayload(ErrorCode.INVALID_ARGS, `input.count must be 1..${FLOWMUSIC_MAX_COUNT}.`));
    }
    const conversationId =
      input.conversationId !== undefined && input.conversationId !== null && String(input.conversationId).trim()
        ? normalizeFlowMusicConversationId(input.conversationId)
        : undefined;

    ctx.reportProgress("checking_tab", "Checking Flow Music tab and session (auto-opening if needed)");
    const readiness = await this.checkReadiness({
      verifyAuth: true,
      autoRecover: true,
      autoOpen: true,
      allowReload: true,
      signal: ctx.signal
    });
    throwIfAborted(ctx.signal);
    if (!readiness.ready || readiness.tabId === undefined) {
      throw new WabError(
        readiness.error ??
          createErrorPayload(ErrorCode.TAB_NOT_READY, "Flow Music tab is not ready.", {
            userAction: `Open ${FLOWMUSIC_ORIGIN}/ and sign in.`
          })
      );
    }

    const tabId = readiness.tabId;
    const deadline = Date.now() + Math.max(30, job.timeoutSec ?? 240) * 1000;
    let generated;
    const releaseLock = conversationId ? await acquireConversationLock(conversationId, ctx.signal) : null;
    try {
      ctx.reportProgress("generating", `Generating ${count} ${job.kind} track(s) on Flow Music`, 0, count);
      const remainingMs = Math.max(10_000, deadline - Date.now());
      const driverTimeoutMs = Math.min(Math.max(10_000, remainingMs - 20_000), 600_000);
      generated = await callFlowMusicDriver(
        tabId,
        "generateAudio",
        {
          kind: job.kind,
          prompt,
          ...(typeof input.instrumental === "boolean" ? { instrumental: input.instrumental } : {}),
          ...(typeof input.lyrics === "string" ? { lyrics: input.lyrics } : {}),
          ...(typeof input.durationSec === "number" ? { durationSec: input.durationSec } : {}),
          count,
          format,
          ...(conversationId ? { conversationId } : {}),
          timeoutMs: driverTimeoutMs
        },
        driverTimeoutMs + 15_000,
        ctx.signal
      );
    } finally {
      releaseLock?.();
    }

    const clips = Array.isArray(generated?.clips) ? generated.clips : [];
    if (clips.length === 0) {
      throw new WabError(
        createErrorPayload(ErrorCode.PROTOCOL_CHANGED, "Flow Music returned no clip records.")
      );
    }

    const authSeed = await this.deps.getAuthSeed();
    const uploadedMeta = [];
    for (let idx = 0; idx < clips.length; idx++) {
      throwIfAborted(ctx.signal);
      const clip = clips[idx];
      ctx.reportProgress("downloading", `Downloading clip ${idx + 1}/${clips.length}`, idx, clips.length);
      const downloaded = await this.downloadAndVerifyClip(clip, format, authSeed, tabId, ctx.signal);
      ctx.reportProgress("uploading", `Uploading clip ${idx + 1}/${clips.length} to daemon`, idx, clips.length);
      await ctx.uploadArtifact(job.id, idx, downloaded.bytes, downloaded.mimeType);
      uploadedMeta.push({
        id: clip.id,
        ...(clip.title ? { title: clip.title } : {}),
        ...(clip.opType ? { opType: clip.opType } : {}),
        ...(clip.seed !== undefined ? { seed: clip.seed } : {}),
        ...(downloaded.durationSec !== undefined
          ? { durationSec: downloaded.durationSec }
          : clip.durationSec !== undefined
            ? { durationSec: clip.durationSec }
            : {}),
        ...(downloaded.sampleRate !== undefined ? { sampleRate: downloaded.sampleRate } : {}),
        ...(downloaded.channels !== undefined ? { channels: downloaded.channels } : {}),
        ...(downloaded.bitsPerSample !== undefined ? { bitsPerSample: downloaded.bitsPerSample } : {}),
        bytes: downloaded.bytes.byteLength,
        mimeType: downloaded.mimeType,
        ext: downloaded.ext,
        sourceHost: downloaded.sourceHost
      });
    }

    return {
      artifactCount: uploadedMeta.length,
      metadata: {
        site: this.siteId,
        kind: job.kind,
        format,
        ...(generated.conversationId ? { conversationId: generated.conversationId } : {}),
        ...(Array.isArray(generated.conversationIds) ? { conversationIds: generated.conversationIds } : {}),
        ...(generated.elapsedMs !== undefined ? { elapsedMs: generated.elapsedMs } : {}),
        clips: uploadedMeta
      }
    };
  }

  async keepaliveFlowMusic(options = {}) {
    const signal = options.signal;
    const candidateTabs = await findOrderedFlowMusicTabs();
    if (candidateTabs.length === 0) {
      return {
        ok: false,
        skipped: true,
        refreshed: false,
        reason: "no_flowmusic_tab",
        message: "未打开 Flow Music 标签页，跳过"
      };
    }

    if (conversationLockQueues.size > 0) {
      return {
        ok: false,
        skipped: true,
        refreshed: false,
        reason: "music_busy",
        message: "Flow Music 正有音频任务运行中，跳过"
      };
    }

    const before = await this.checkReadiness({
      verifyAuth: true,
      autoRecover: true,
      autoOpen: false,
      allowReload: false,
      signal
    });
    if (before.ready) {
      return {
        ok: true,
        skipped: false,
        refreshed: false,
        reason: "already_ready",
        ...(before.accountHint ? { accountHint: before.accountHint } : {}),
        message: "Flow Music 会话有效"
      };
    }

    // Do not reload if the tab is explicitly on a login page waiting for manual sign-in.
    if (
      before.status === "auth_required" &&
      /sign-in page|登录页/i.test(before.error?.message ?? "")
    ) {
      return {
        ok: false,
        skipped: true,
        refreshed: false,
        reason: "on_login_page",
        message: "Flow Music 位于登录页，需手动登录"
      };
    }

    const targetTabId = before.tabId ?? candidateTabs[0]?.id;
    if (targetTabId === undefined) {
      return {
        ok: false,
        skipped: true,
        refreshed: false,
        reason: "no_tab_id",
        message: "未定位到可刷新的 Flow Music 标签页"
      };
    }

    const liveTab = await chrome.tabs.get(targetTabId).catch(() => null);
    if (!liveTab || liveTab.id === undefined) {
      return {
        ok: false,
        skipped: true,
        refreshed: false,
        reason: "tab_gone",
        message: "Flow Music 标签页已关闭"
      };
    }

    if (await isTabFocusedByUser(liveTab)) {
      return {
        ok: false,
        skipped: true,
        refreshed: false,
        reason: "tab_active_skipped",
        message: "正在浏览 Flow Music 页面，跳过后台静默刷新"
      };
    }

    const now = Date.now();
    const prevReloadAt = lastKeepaliveReloadAt.get(liveTab.id) ?? 0;
    if (now - prevReloadAt < FLOWMUSIC_KEEPALIVE_RELOAD_COOLDOWN_MS) {
      return {
        ok: false,
        skipped: true,
        refreshed: false,
        reason: "reload_cooldown",
        message: "Flow Music 刚刷新过，冷却期内跳过"
      };
    }

    lastKeepaliveReloadAt.set(liveTab.id, now);
    if (typeof this.deps?.clearAuthSeed === "function") {
      try {
        await this.deps.clearAuthSeed();
      } catch {
      }
    }

    try {
      await chrome.tabs.reload(liveTab.id);
      await waitForTabComplete(liveTab.id, 18_000, signal);
      await sleep(1800, signal);
      const reloadedTab = await chrome.tabs.get(liveTab.id).catch(() => liveTab);
      await ensureTabReadyForMessaging(reloadedTab, { signal, allowReload: false });
    } catch (err) {
      return {
        ok: false,
        skipped: false,
        refreshed: true,
        reason: "reload_failed",
        message: `Flow Music 后台刷新异常：${err instanceof Error ? err.message : String(err)}`
      };
    }

    const after = await this.checkReadiness({
      verifyAuth: true,
      autoRecover: true,
      autoOpen: false,
      allowReload: false,
      signal
    });
    if (after.ready) {
      return {
        ok: true,
        skipped: false,
        refreshed: true,
        reason: "token_refreshed",
        ...(after.accountHint ? { accountHint: after.accountHint } : {}),
        message: "Flow Music 后台静默刷新续期成功"
      };
    }

    return {
      ok: false,
      skipped: false,
      refreshed: true,
      reason: after.status ?? "refresh_incomplete",
      message: after.error?.message ?? "Flow Music 后台刷新后仍未就绪，请检查登录状态"
    };
  }
}

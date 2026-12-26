import { createErrorPayload, ErrorCode, WabError } from "../shared/errors.js";

export function sleep(ms, signal) {
  if (signal?.aborted) {
    return Promise.reject(
      new WabError(
        createErrorPayload(ErrorCode.TIMEOUT, abortReasonMessage(signal), { retryable: false })
      )
    );
  }
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(
        new WabError(
          createErrorPayload(ErrorCode.TIMEOUT, abortReasonMessage(signal), { retryable: false })
        )
      );
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

export function abortReasonMessage(signal, fallback = "Job was cancelled or timed out.") {
  if (!signal) return fallback;
  if (typeof signal.reason === "string" && signal.reason.trim().length > 0) {
    return signal.reason.trim();
  }
  if (signal.reason instanceof Error && signal.reason.message) {
    return signal.reason.message;
  }
  return fallback;
}

export function throwIfAborted(signal, fallback = "Job was cancelled or timed out.") {
  if (!signal?.aborted) return;
  throw new WabError(
    createErrorPayload(ErrorCode.TIMEOUT, abortReasonMessage(signal, fallback), { retryable: false })
  );
}

/**
 * Sends a message to a tab with a background-side timeout so sleeping/frozen
 * tabs (such as Microsoft Edge Sleeping Tabs) can never hang the Service Worker.
 */
export async function sendTabMessageWithTimeout(tabId, message, timeoutMs = 4000, frameId = 0) {
  return await new Promise((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(new Error(`Tab ${tabId} did not respond within ${timeoutMs}ms (tab may be sleeping/frozen).`));
    }, Math.max(200, timeoutMs));

    chrome.tabs
      .sendMessage(tabId, message, { frameId })
      .then((res) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(res);
      })
      .catch((err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(err);
      });
  });
}

export async function waitForTabComplete(tabId, timeoutMs = 15_000, signal) {
  throwIfAborted(signal);
  try {
    const tab = await chrome.tabs.get(tabId);
    if (tab?.status === "complete" && !tab.discarded && !tab.frozen) return tab;
  } catch {
    return null;
  }

  return await new Promise((resolve, reject) => {
    let settled = false;
    const cleanup = () => {
      chrome.tabs.onUpdated.removeListener(onUpdated);
      chrome.tabs.onRemoved.removeListener(onRemoved);
      signal?.removeEventListener("abort", onAbort);
      clearTimeout(timer);
    };
    const finish = (tab) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(tab);
    };
    const onAbort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(
        new WabError(
          createErrorPayload(ErrorCode.TIMEOUT, abortReasonMessage(signal), { retryable: false })
        )
      );
    };
    const onUpdated = (updatedId, changeInfo, tab) => {
      if (updatedId !== tabId) return;
      if (changeInfo.status === "complete") finish(tab);
    };
    const onRemoved = (removedId) => {
      if (removedId === tabId) finish(null);
    };
    const timer = setTimeout(async () => {
      try {
        finish(await chrome.tabs.get(tabId));
      } catch {
        finish(null);
      }
    }, timeoutMs);

    chrome.tabs.onUpdated.addListener(onUpdated);
    chrome.tabs.onRemoved.addListener(onRemoved);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

export async function pingTabContentScript(tabId, timeoutMs = 1800) {
  try {
    const res = await sendTabMessageWithTimeout(tabId, { type: "wab:ping" }, timeoutMs, 0);
    return Boolean(res?.ok);
  } catch {
    return false;
  }
}

export async function reinjectSiteScripts(tabId, url) {
  if (!chrome.scripting?.executeScript || tabId === undefined) return false;
  const targetUrl = url ?? "";
  let host = "";
  try {
    host = new URL(targetUrl).hostname.toLowerCase();
  } catch {
    return false;
  }
  const isFlow = host === "flow.google.com";
  const isLabs = host === "labs.google";
  const isFlowMusic = host === "www.flowmusic.app";
  const isBareFlowMusic = host === "flowmusic.app";
  if (!isFlow && !isLabs && !isFlowMusic && !isBareFlowMusic) return false;

  try {
    await Promise.race([
      (async () => {
        await chrome.scripting.executeScript({
          target: { tabId, frameIds: [0] },
          files: ["content-flow.js"],
          world: "ISOLATED"
        });
        if (isFlow) {
          await chrome.scripting.executeScript({
            target: { tabId, frameIds: [0] },
            files: ["flow-driver.js"],
            world: "MAIN"
          });
        } else if (isFlowMusic) {
          await chrome.scripting.executeScript({
            target: { tabId, frameIds: [0] },
            files: ["flowmusic-driver.js"],
            world: "MAIN"
          });
        }
      })(),
      new Promise((_, reject) => setTimeout(() => reject(new Error("executeScript timeout")), 3000))
    ]);
    return true;
  } catch {
    return false;
  }
}

const TAB_RELOAD_COOLDOWN_MS = 60_000;
const lastTabReloadAt = new Map();

async function reloadTabSafely(tab, signal, forceReloadActive = false) {
  if (!tab || tab.id === undefined) return tab;
  if (tab.active && !forceReloadActive) return tab;
  const now = Date.now();
  const prev = lastTabReloadAt.get(tab.id) ?? 0;
  if (now - prev < TAB_RELOAD_COOLDOWN_MS) return tab;
  lastTabReloadAt.set(tab.id, now);
  try {
    await chrome.tabs.reload(tab.id);
    const reloaded = (await waitForTabComplete(tab.id, 12_000, signal)) ?? tab;
    await sleep(450, signal);
    return reloaded;
  } catch {
    return tab;
  }
}

export async function ensureTabReadyForMessaging(tab, options = {}) {
  const signal = options.signal;
  if (!tab || tab.id === undefined) return null;

  let current = tab;
  const isSleeping = Boolean(current.discarded || current.frozen);
  if (isSleeping && !current.active) {
    current = await reloadTabSafely(current, signal, false);
  } else if (current.status === "loading") {
    current = (await waitForTabComplete(current.id, 8000, signal)) ?? current;
    await sleep(250, signal);
  }

  if (await pingTabContentScript(current.id, 1500)) return current;

  const injected = await reinjectSiteScripts(current.id, current.url);
  if (injected) {
    await sleep(300, signal);
    if (await pingTabContentScript(current.id, 1500)) return current;
  }

  // Only reload background unresponsive tabs when explicitly allowed and outside cooldown
  if (options.allowReload && !current.active) {
    current = await reloadTabSafely(current, signal, false);
  }

  return current;
}

export async function openBackgroundSiteTab(url, signal) {
  throwIfAborted(signal);
  const created = await chrome.tabs.create({ url, active: false });
  if (!created || created.id === undefined) return null;
  const loaded = (await waitForTabComplete(created.id, 18_000, signal)) ?? created;
  await sleep(700, signal);
  return await ensureTabReadyForMessaging(loaded, { signal });
}

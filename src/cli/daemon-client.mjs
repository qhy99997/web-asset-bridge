import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { WAB_VERSION } from "../protocol/constants.mjs";
import { createErrorPayload, ErrorCode, isWabErrorPayload, WabError } from "../protocol/errors.mjs";
import {
  cleanStaleDaemonLock,
  getWabHome,
  isPidAlive,
  loadOrCreateConfig,
  readDaemonLock,
  removeDaemonLock
} from "../daemon/config.mjs";

export const DEFAULT_CONNECT_WAIT_SEC = 25;

export function resolvePluginRoot() {
  const currentDir = path.dirname(fileURLToPath(import.meta.url));
  return path.resolve(currentDir, "..", "..");
}

export function resolveDaemonBinPath() {
  const pluginRoot = resolvePluginRoot();
  const daemonBin = path.join(pluginRoot, "bin", "wab-daemon.mjs");
  if (fs.existsSync(daemonBin)) return daemonBin;
  throw new WabError(
    createErrorPayload(ErrorCode.INTERNAL_ERROR, `Daemon binary not found at ${daemonBin}.`)
  );
}

export function getDaemonBaseUrl(config) {
  return `http://${config.host}:${config.port}`;
}

export async function checkDaemonHealth(config) {
  try {
    const res = await fetch(`${getDaemonBaseUrl(config)}/v1/health`, {
      signal: AbortSignal.timeout(1500)
    });
    if (!res.ok) return null;
    const data = await res.json();
    if (data.ok === true && typeof data.pid === "number") {
      return {
        ok: true,
        version: typeof data.version === "string" ? data.version : WAB_VERSION,
        pid: data.pid
      };
    }
    return null;
  } catch {
    return null;
  }
}

export async function daemonRequest(config, method, endpointPath, options) {
  const url = `${getDaemonBaseUrl(config)}${endpointPath}`;
  const headers = { Authorization: `Bearer ${config.token}` };
  let bodyText;
  if (options?.body !== undefined) {
    headers["Content-Type"] = "application/json";
    bodyText = JSON.stringify(options.body);
  }
  let res;
  try {
    res = await fetch(url, {
      method,
      headers,
      body: bodyText,
      signal: AbortSignal.timeout(options?.timeoutMs ?? 30_000)
    });
  } catch (err) {
    throw new WabError(
      createErrorPayload(
        ErrorCode.INTERNAL_ERROR,
        `Failed to communicate with daemon at ${url}: ${err instanceof Error ? err.message : String(err)}`,
        {
          userAction: "Run 'wab doctor' or 'wab start' to check daemon availability.",
          retryable: true
        }
      )
    );
  }

  let data;
  try {
    data = await res.json();
  } catch {
    throw new WabError(
      createErrorPayload(
        ErrorCode.INTERNAL_ERROR,
        `Daemon returned non-JSON response (HTTP ${res.status}).`
      )
    );
  }
  if (!res.ok) {
    const errObj = data?.error;
    if (isWabErrorPayload(errObj)) throw new WabError(errObj);
    throw new WabError(
      createErrorPayload(
        res.status === 401 ? ErrorCode.AUTH_REQUIRED : ErrorCode.INTERNAL_ERROR,
        `Daemon request failed with HTTP ${res.status}.`
      )
    );
  }
  return data;
}

export async function ensureDaemonRunning(options = {}) {
  const wabHome = getWabHome(options.wabHome);
  const { config, configPath } = loadOrCreateConfig(wabHome);
  const existingHealth = await checkDaemonHealth(config);
  if (existingHealth) {
    const status = await daemonRequest(config, "GET", "/v1/status");
    return { config, configPath, started: false, alreadyRunning: true, status };
  }

  cleanStaleDaemonLock(wabHome);
  const daemonBinPath = resolveDaemonBinPath();
  const child = spawn(process.execPath, [daemonBinPath], {
    detached: true,
    windowsHide: true,
    stdio: "ignore",
    env: { ...process.env, WAB_HOME: wabHome }
  });
  child.unref();

  const deadline = Date.now() + (options.startupTimeoutMs ?? 12_000);
  while (Date.now() < deadline) {
    await delay(150);
    const health = await checkDaemonHealth(config);
    if (health) {
      const status = await daemonRequest(config, "GET", "/v1/status");
      return { config, configPath, started: true, alreadyRunning: false, status };
    }
  }

  throw new WabError(
    createErrorPayload(
      ErrorCode.TIMEOUT,
      `Timed out waiting for daemon to start on ${config.host}:${config.port}.`,
      {
        userAction: `Check logs in ${wabHome}/logs/daemon.log or verify port ${config.port} is available.`,
        retryable: true
      }
    )
  );
}

export async function stopRunningDaemon(wabHome) {
  const home = getWabHome(wabHome);
  const { config } = loadOrCreateConfig(home);
  const lock = readDaemonLock(home);
  const health = await checkDaemonHealth(config);
  if (health) {
    const pid = health.pid;
    try {
      await daemonRequest(config, "POST", "/v1/shutdown", { timeoutMs: 4000 });
    } catch {
    }
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      await delay(150);
      const stillHealthy = await checkDaemonHealth(config);
      if (!stillHealthy && !isPidAlive(pid)) {
        removeDaemonLock(home);
        return { stopped: true, pid, method: "http" };
      }
    }
    if (isPidAlive(pid)) {
      try {
        process.kill(pid, "SIGTERM");
      } catch {
      }
    }
    removeDaemonLock(home);
    return { stopped: true, pid, method: "signal" };
  }
  if (lock) {
    if (isPidAlive(lock.pid)) {
      try {
        process.kill(lock.pid, "SIGTERM");
      } catch {
      }
      await delay(300);
      removeDaemonLock(home);
      return { stopped: true, pid: lock.pid, method: "signal" };
    }
    removeDaemonLock(home);
  }
  return { stopped: false, message: "Daemon is not running." };
}

export async function waitForExtensionConnection(config, waitSec = DEFAULT_CONNECT_WAIT_SEC) {
  const totalWaitMs = Math.max(0, waitSec * 1000);
  const deadline = Date.now() + totalWaitMs;
  const initialTimeoutMs = totalWaitMs > 0 ? Math.max(1000, Math.min(totalWaitMs, 4000)) : 4000;
  let lastStatus = await daemonRequest(config, "GET", "/v1/status", {
    timeoutMs: initialTimeoutMs
  });
  if (lastStatus.extension?.connected) return lastStatus;

  while (Date.now() < deadline) {
    const sleepMs = Math.min(300, Math.max(0, deadline - Date.now()));
    if (sleepMs > 0) await delay(sleepMs);
    const remainingMs = deadline - Date.now();
    if (remainingMs <= 0) break;
    lastStatus = await daemonRequest(config, "GET", "/v1/status", {
      timeoutMs: Math.min(Math.max(1000, remainingMs), 4000)
    });
    if (lastStatus.extension?.connected) return lastStatus;
  }

  throw new WabError(
    createErrorPayload(
      ErrorCode.EXTENSION_OFFLINE,
      `Browser extension did not connect within ${waitSec}s.`,
      {
        userAction:
          "Ensure Chrome/Edge is open with the Web Asset Bridge extension loaded from the global plugin extension/ folder. Click '一键修复与重连' in the extension popup or run 'wab setup --open-extension-dir'.",
        retryable: true,
        details: { host: config.host, port: config.port, waitedSec: waitSec }
      }
    )
  );
}

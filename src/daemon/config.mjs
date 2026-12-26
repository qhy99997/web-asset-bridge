import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { WAB_VERSION } from "../protocol/constants.mjs";

export const DEFAULT_HOST = "127.0.0.1";
export const DEFAULT_PORT = 18923;
export const DEFAULT_MAX_CONCURRENCY = 2;
export const DEFAULT_TIMEOUT_SEC = 180;

export function getWabHome(overrideHome) {
  if (overrideHome) return path.resolve(overrideHome);
  if (process.env.WAB_HOME && process.env.WAB_HOME.trim().length > 0) {
    return path.resolve(process.env.WAB_HOME.trim());
  }
  return path.join(os.homedir(), ".web-asset-bridge");
}

export function getConfigPath(wabHome) {
  return path.join(getWabHome(wabHome), "config.json");
}

export function getDaemonLockPath(wabHome) {
  return path.join(getWabHome(wabHome), "daemon.json");
}

export function getCapturesDir(wabHome) {
  return path.join(getWabHome(wabHome), "captures");
}

export function getLogsDir(wabHome) {
  return path.join(getWabHome(wabHome), "logs");
}

export function getLogFilePath(wabHome) {
  return path.join(getLogsDir(wabHome), "daemon.log");
}

export function getNativeHostDir(wabHome) {
  return path.join(getWabHome(wabHome), "native-host");
}

function clampConcurrency(value) {
  const num = Number(value);
  if (!Number.isFinite(num)) return DEFAULT_MAX_CONCURRENCY;
  return Math.max(1, Math.min(3, Math.floor(num)));
}

export function ensureHomeDirectories(wabHome) {
  const home = getWabHome(wabHome);
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(getCapturesDir(home), { recursive: true });
  fs.mkdirSync(getLogsDir(home), { recursive: true });
  return home;
}

export function writeConfigFile(configPath, config) {
  fs.writeFileSync(configPath, JSON.stringify(config, null, 2) + "\n", {
    encoding: "utf8",
    mode: 0o600
  });
}

export function loadOrCreateConfig(wabHome) {
  const home = ensureHomeDirectories(wabHome);
  const configPath = getConfigPath(home);
  if (fs.existsSync(configPath)) {
    const raw = JSON.parse(fs.readFileSync(configPath, "utf8"));
    let dirty = false;
    const port =
      typeof raw.port === "number" && Number.isInteger(raw.port) && raw.port > 0 && raw.port <= 65535
        ? raw.port
        : DEFAULT_PORT;
    if (port !== raw.port) dirty = true;

    let token = typeof raw.token === "string" && raw.token.trim().length >= 32 ? raw.token.trim() : "";
    if (!token) {
      token = crypto.randomBytes(32).toString("hex");
      dirty = true;
    }

    const maxConcurrency = clampConcurrency(raw.maxConcurrency ?? DEFAULT_MAX_CONCURRENCY);
    if (maxConcurrency !== raw.maxConcurrency) dirty = true;

    const defaultOutDir =
      typeof raw.defaultOutDir === "string" && raw.defaultOutDir.trim().length > 0
        ? path.resolve(raw.defaultOutDir.trim())
        : path.join(home, "outputs");
    if (defaultOutDir !== raw.defaultOutDir) dirty = true;

    const defaultTimeoutSec =
      typeof raw.defaultTimeoutSec === "number" &&
      Number.isFinite(raw.defaultTimeoutSec) &&
      raw.defaultTimeoutSec >= 5
        ? Math.floor(raw.defaultTimeoutSec)
        : DEFAULT_TIMEOUT_SEC;
    if (defaultTimeoutSec !== raw.defaultTimeoutSec) dirty = true;

    const config = {
      host: DEFAULT_HOST,
      port,
      token,
      maxConcurrency,
      defaultOutDir,
      defaultTimeoutSec
    };
    if (raw.host !== DEFAULT_HOST) dirty = true;
    if (dirty) writeConfigFile(configPath, config);
    return { config, configPath, created: false };
  }

  const config = {
    host: DEFAULT_HOST,
    port: DEFAULT_PORT,
    token: crypto.randomBytes(32).toString("hex"),
    maxConcurrency: DEFAULT_MAX_CONCURRENCY,
    defaultOutDir: path.join(home, "outputs"),
    defaultTimeoutSec: DEFAULT_TIMEOUT_SEC
  };
  writeConfigFile(configPath, config);
  return { config, configPath, created: true };
}

export function readDaemonLock(wabHome) {
  const lockPath = getDaemonLockPath(wabHome);
  if (!fs.existsSync(lockPath)) return null;
  try {
    const raw = JSON.parse(fs.readFileSync(lockPath, "utf8"));
    if (
      typeof raw.pid === "number" &&
      typeof raw.port === "number" &&
      typeof raw.startedAt === "string"
    ) {
      return {
        pid: raw.pid,
        host: typeof raw.host === "string" ? raw.host : DEFAULT_HOST,
        port: raw.port,
        startedAt: raw.startedAt,
        version: typeof raw.version === "string" ? raw.version : WAB_VERSION
      };
    }
    return null;
  } catch {
    return null;
  }
}

export function writeDaemonLock(info, wabHome) {
  const lockPath = getDaemonLockPath(wabHome);
  ensureHomeDirectories(wabHome);
  fs.writeFileSync(lockPath, JSON.stringify(info, null, 2) + "\n", "utf8");
}

export function removeDaemonLock(wabHome, expectedPid) {
  const lockPath = getDaemonLockPath(wabHome);
  if (!fs.existsSync(lockPath)) return;
  if (expectedPid !== undefined) {
    const current = readDaemonLock(wabHome);
    if (current && current.pid !== expectedPid) return;
  }
  try {
    fs.unlinkSync(lockPath);
  } catch {
  }
}

export function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === "EPERM";
  }
}

export function cleanStaleDaemonLock(wabHome) {
  const lock = readDaemonLock(wabHome);
  if (!lock) return { staleRemoved: false, activeLock: null };
  if (!isPidAlive(lock.pid)) {
    removeDaemonLock(wabHome);
    return { staleRemoved: true, activeLock: null };
  }
  return { staleRemoved: false, activeLock: lock };
}

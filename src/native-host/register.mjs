import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { EXTENSION_ID, NATIVE_HOST_NAME } from "../protocol/constants.mjs";
import { getNativeHostDir, getWabHome } from "../daemon/config.mjs";

const WINDOWS_BROWSER_KEYS = [
  {
    browser: "chrome",
    parentKey: "HKCU\\Software\\Google\\Chrome",
    hostKey: `HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\${NATIVE_HOST_NAME}`
  },
  {
    browser: "edge",
    parentKey: "HKCU\\Software\\Microsoft\\Edge",
    hostKey: `HKCU\\Software\\Microsoft\\Edge\\NativeMessagingHosts\\${NATIVE_HOST_NAME}`
  },
  {
    browser: "brave",
    parentKey: "HKCU\\Software\\BraveSoftware\\Brave-Browser",
    hostKey: `HKCU\\Software\\BraveSoftware\\Brave-Browser\\NativeMessagingHosts\\${NATIVE_HOST_NAME}`,
    optional: true
  }
];

function getRegExePath() {
  const sysRoot = process.env.SystemRoot || "C:\\Windows";
  return path.join(sysRoot, "System32", "reg.exe");
}

function registryKeyExists(keyPath) {
  try {
    execFileSync(getRegExePath(), ["query", keyPath], { stdio: "ignore", windowsHide: true });
    return true;
  } catch {
    return false;
  }
}

function readRegistryDefaultValue(keyPath) {
  try {
    const out = execFileSync(getRegExePath(), ["query", keyPath, "/ve"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      windowsHide: true
    });
    const match = /REG_SZ\s+(.+)$/m.exec(out);
    return match ? match[1].trim() : null;
  } catch {
    return null;
  }
}

export function resolveDefaultPluginRoot() {
  const thisDir = path.dirname(fileURLToPath(import.meta.url));
  return path.resolve(thisDir, "..", "..");
}

export function buildWindowsLauncherContent(nodeExecPath) {
  const safeNode = nodeExecPath && fs.existsSync(nodeExecPath) ? nodeExecPath : "";
  const lines = [
    "@echo off",
    "setlocal",
    'set "SCRIPT_DIR=%~dp0"',
    'set "NODE_BIN="',
    ...(safeNode ? [`if exist "${safeNode}" set "NODE_BIN=${safeNode}"`] : []),
    'if not defined NODE_BIN if exist "%APPDATA%\\fnm\\aliases\\default\\node.exe" set "NODE_BIN=%APPDATA%\\fnm\\aliases\\default\\node.exe"',
    'if not defined NODE_BIN set "NODE_BIN=node"',
    '"%NODE_BIN%" "%SCRIPT_DIR%wab-native-host.mjs" %*'
  ];
  return lines.join("\r\n") + "\r\n";
}

export function buildNativeHostManifest(hostExecutablePath) {
  return {
    name: NATIVE_HOST_NAME,
    description: "Web Asset Bridge local daemon auto-pairing and lifecycle host",
    path: hostExecutablePath,
    type: "stdio",
    allowed_origins: [`chrome-extension://${EXTENSION_ID}/`]
  };
}

export function registerNativeMessagingHost(options = {}) {
  const pluginRoot = path.resolve(options.pluginRoot ?? resolveDefaultPluginRoot());
  const wabHome = getWabHome(options.wabHome);
  const nativeDir = getNativeHostDir(wabHome);
  fs.mkdirSync(nativeDir, { recursive: true });

  let hostExecutablePath;
  if (process.platform === "win32") {
    hostExecutablePath = path.join(pluginRoot, "bin", "wab-native-host.cmd");
    fs.mkdirSync(path.dirname(hostExecutablePath), { recursive: true });
    fs.writeFileSync(
      hostExecutablePath,
      buildWindowsLauncherContent(options.nodeExecPath ?? process.execPath),
      "utf8"
    );
  } else {
    hostExecutablePath = path.join(pluginRoot, "bin", "wab-native-host.mjs");
    try {
      fs.chmodSync(hostExecutablePath, 0o755);
    } catch {
    }
  }

  const manifestPath = path.join(nativeDir, `${NATIVE_HOST_NAME}.json`);
  const manifest = buildNativeHostManifest(hostExecutablePath);
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + "\n", "utf8");

  const registrations = [];

  if (process.platform === "win32") {
    const regExe = getRegExePath();
    for (const target of WINDOWS_BROWSER_KEYS) {
      if (target.optional && !registryKeyExists(target.parentKey)) {
        registrations.push({ browser: target.browser, registered: false, skipped: true });
        continue;
      }
      try {
        execFileSync(
          regExe,
          ["add", target.hostKey, "/ve", "/t", "REG_SZ", "/d", manifestPath, "/f"],
          { stdio: "ignore", windowsHide: true }
        );
        registrations.push({
          browser: target.browser,
          registered: true,
          key: target.hostKey
        });
      } catch (err) {
        registrations.push({
          browser: target.browser,
          registered: false,
          key: target.hostKey,
          error: err instanceof Error ? err.message : String(err)
        });
      }
    }
  } else {
    const home = os.homedir();
    const unixDirs =
      process.platform === "darwin"
        ? [
            {
              browser: "chrome",
              dir: path.join(home, "Library/Application Support/Google/Chrome/NativeMessagingHosts")
            },
            {
              browser: "edge",
              dir: path.join(home, "Library/Application Support/Microsoft Edge/NativeMessagingHosts")
            }
          ]
        : [
            {
              browser: "chrome",
              dir: path.join(home, ".config/google-chrome/NativeMessagingHosts")
            },
            {
              browser: "chromium",
              dir: path.join(home, ".config/chromium/NativeMessagingHosts")
            }
          ];
    for (const target of unixDirs) {
      try {
        fs.mkdirSync(target.dir, { recursive: true });
        const targetManifest = path.join(target.dir, `${NATIVE_HOST_NAME}.json`);
        fs.writeFileSync(targetManifest, JSON.stringify(manifest, null, 2) + "\n", "utf8");
        registrations.push({ browser: target.browser, registered: true, path: targetManifest });
      } catch (err) {
        registrations.push({
          browser: target.browser,
          registered: false,
          error: err instanceof Error ? err.message : String(err)
        });
      }
    }
  }

  return {
    ok: registrations.some((r) => r.registered),
    hostName: NATIVE_HOST_NAME,
    extensionId: EXTENSION_ID,
    manifestPath,
    hostExecutablePath,
    registrations
  };
}

export function unregisterNativeMessagingHost(options = {}) {
  const wabHome = getWabHome(options.wabHome);
  const manifestPath = path.join(getNativeHostDir(wabHome), `${NATIVE_HOST_NAME}.json`);
  const removed = [];

  if (process.platform === "win32") {
    const regExe = getRegExePath();
    for (const target of WINDOWS_BROWSER_KEYS) {
      if (!registryKeyExists(target.hostKey)) continue;
      try {
        execFileSync(regExe, ["delete", target.hostKey, "/f"], {
          stdio: "ignore",
          windowsHide: true
        });
        removed.push({ browser: target.browser, key: target.hostKey, removed: true });
      } catch (err) {
        removed.push({
          browser: target.browser,
          key: target.hostKey,
          removed: false,
          error: err instanceof Error ? err.message : String(err)
        });
      }
    }
  }

  if (fs.existsSync(manifestPath)) {
    try {
      fs.unlinkSync(manifestPath);
    } catch {
    }
  }

  return { ok: true, hostName: NATIVE_HOST_NAME, manifestPath, removed };
}

export function checkNativeMessagingStatus(options = {}) {
  const wabHome = getWabHome(options.wabHome);
  const manifestPath = path.join(getNativeHostDir(wabHome), `${NATIVE_HOST_NAME}.json`);
  const manifestExists = fs.existsSync(manifestPath);
  const browsers = [];

  if (process.platform === "win32") {
    for (const target of WINDOWS_BROWSER_KEYS) {
      const value = readRegistryDefaultValue(target.hostKey);
      if (value || !target.optional) {
        browsers.push({
          browser: target.browser,
          registered: Boolean(value),
          matchesManifest: Boolean(value && path.resolve(value).toLowerCase() === path.resolve(manifestPath).toLowerCase())
        });
      }
    }
  }

  return {
    hostName: NATIVE_HOST_NAME,
    extensionId: EXTENSION_ID,
    manifestPath,
    manifestExists,
    registered: manifestExists && browsers.some((b) => b.registered && b.matchesManifest),
    browsers
  };
}

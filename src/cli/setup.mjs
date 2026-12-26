import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { EXTENSION_ID } from "../protocol/constants.mjs";
import { createErrorPayload, ErrorCode, WabError } from "../protocol/errors.mjs";
import { getWabHome, loadOrCreateConfig } from "../daemon/config.mjs";
import {
  registerNativeMessagingHost,
  unregisterNativeMessagingHost
} from "../native-host/register.mjs";
import { getBooleanFlag, getStringFlag } from "./args.mjs";
import {
  checkDaemonHealth,
  daemonRequest,
  ensureDaemonRunning,
  resolveDaemonBinPath,
  resolvePluginRoot,
  waitForExtensionConnection
} from "./daemon-client.mjs";

const SKILL_NAME = "web-asset-bridge";
const DEFAULT_WAIT_EXTENSION_SEC = 60;
const FRONTMATTER_RE = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/;
const SKILL_NAME_LINE_RE = /^name:\s*(["']?)web-asset-bridge\1\s*$/m;
const STRICT_NUMBER_RE = /^-?\d+(\.\d+)?$/;
const NON_SKILL_MARKERS = [".git", "package.json", "package-lock.json", "tsconfig.json"];
const ALLOWED_SETUP_FLAGS = new Set([
  "show-token",
  "copy-token",
  "open-extension-dir",
  "no-start",
  "no-native-host",
  "uninstall-native-host",
  "install-skill",
  "skill-dir",
  "link",
  "force",
  "uninstall-skill",
  "wait-extension"
]);

export function resolveBundledAssets() {
  const pkgRoot = resolvePluginRoot();
  const extensionDir = path.join(pkgRoot, "extension");
  const skillDir = path.join(pkgRoot, "skills", SKILL_NAME);
  return {
    mode: "global-plugin",
    pluginRoot: pkgRoot,
    extensionDir: fs.existsSync(path.join(extensionDir, "manifest.json")) ? extensionDir : null,
    skillDir: fs.existsSync(path.join(skillDir, "SKILL.md")) ? skillDir : null
  };
}

export function maskToken(token) {
  if (token.length < 24) return "***";
  return `***${token.slice(-4)}`;
}

function tryClipboardCommand(command, args, text) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };
    let child;
    try {
      child = spawn(command, args, {
        shell: false,
        windowsHide: true,
        stdio: ["pipe", "ignore", "ignore"]
      });
    } catch (err) {
      finish({ ok: false, error: err instanceof Error ? err.message : String(err) });
      return;
    }
    const timer = setTimeout(() => {
      try {
        child.kill();
      } catch {
      }
      finish({ ok: false, error: `Clipboard command "${command}" timed out.` });
    }, 5000);
    child.on("error", (err) => {
      clearTimeout(timer);
      finish({ ok: false, error: err.message });
    });
    child.on("exit", (code, signal) => {
      clearTimeout(timer);
      if (code === 0) finish({ ok: true });
      else {
        finish({
          ok: false,
          error: signal
            ? `Command "${command}" terminated by signal ${signal}.`
            : `Command "${command}" exited with code ${code ?? "unknown"}.`
        });
      }
    });
    child.stdin?.on("error", () => {});
    child.stdin?.end(text, "utf8");
  });
}

async function copyTokenToClipboard(token) {
  const winSystemRoot = process.env.SystemRoot || "C:\\Windows";
  const candidates =
    process.platform === "win32"
      ? [{ command: path.join(winSystemRoot, "System32", "clip.exe"), args: [], method: "clip.exe" }]
      : process.platform === "darwin"
        ? [{ command: "pbcopy", args: [], method: "pbcopy" }]
        : [
            { command: "wl-copy", args: [], method: "wl-copy" },
            { command: "xclip", args: ["-selection", "clipboard"], method: "xclip" }
          ];
  const errors = [];
  for (const candidate of candidates) {
    const res = await tryClipboardCommand(candidate.command, candidate.args, token);
    if (res.ok) return { copied: true, method: candidate.method };
    if (res.error) errors.push(`${candidate.method}: ${res.error}`);
  }
  return { copied: false, error: errors.join("; ") || "No clipboard command succeeded." };
}

async function openExtensionDirectory(dirPath) {
  const winSystemRoot = process.env.SystemRoot || "C:\\Windows";
  const command =
    process.platform === "win32"
      ? path.join(winSystemRoot, "explorer.exe")
      : process.platform === "darwin"
        ? "open"
        : "xdg-open";
  const method = path.basename(command);
  return new Promise((resolve) => {
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };
    try {
      const child = spawn(command, [dirPath], {
        shell: false,
        detached: true,
        stdio: "ignore"
      });
      child.on("error", (err) => finish({ opened: false, method, error: err.message }));
      child.on("spawn", () => {
        child.unref();
        finish({ opened: true, method });
      });
    } catch (err) {
      finish({ opened: false, method, error: err instanceof Error ? err.message : String(err) });
    }
  });
}

function lstatSafe(targetPath) {
  try {
    return fs.lstatSync(targetPath);
  } catch (err) {
    if (err?.code === "ENOENT") return null;
    throw err;
  }
}

function isValidWabSkillDir(dirPath) {
  try {
    if (!fs.statSync(dirPath).isDirectory()) return false;
    for (const marker of NON_SKILL_MARKERS) {
      if (lstatSafe(path.join(dirPath, marker)) !== null) return false;
    }
    const skillFile = path.join(dirPath, "SKILL.md");
    if (!fs.statSync(skillFile).isFile()) return false;
    const content = fs.readFileSync(skillFile, "utf8");
    const match = FRONTMATTER_RE.exec(content);
    return Boolean(match?.[1] && SKILL_NAME_LINE_RE.test(match[1]));
  } catch {
    return false;
  }
}

function isDirectoryEmpty(dirPath) {
  try {
    return fs.readdirSync(dirPath).length === 0;
  } catch {
    return false;
  }
}

function normalizePathForCompare(p) {
  const resolved = path.resolve(p);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

function resolveRealPathPreservingMissing(targetPath) {
  const resolved = path.resolve(targetPath);
  const missingSegments = [];
  let current = resolved;
  while (true) {
    try {
      const realCurrent = fs.realpathSync(current);
      return missingSegments.length > 0
        ? path.join(realCurrent, ...missingSegments.reverse())
        : realCurrent;
    } catch (err) {
      if (err?.code !== "ENOENT" && err?.code !== "ENOTDIR") throw err;
      const parent = path.dirname(current);
      if (parent === current) return resolved;
      missingSegments.push(path.basename(current));
      current = parent;
    }
  }
}

function resolveEntryRealPath(targetPath) {
  const resolved = path.resolve(targetPath);
  const stat = lstatSafe(resolved);
  if (stat?.isSymbolicLink()) {
    const parent = path.dirname(resolved);
    if (parent === resolved) return resolved;
    return path.join(resolveRealPathPreservingMissing(parent), path.basename(resolved));
  }
  return resolveRealPathPreservingMissing(resolved);
}

function isSameOrInside(childPath, parentPath) {
  const rel = path.relative(normalizePathForCompare(parentPath), normalizePathForCompare(childPath));
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

function assertSafeSkillTargetPath(targetDir, sourceSkillDir) {
  const realTarget = resolveEntryRealPath(targetDir);
  const normTarget = normalizePathForCompare(realTarget);
  const rootPath = path.parse(realTarget).root;
  if (normTarget === normalizePathForCompare(rootPath)) {
    throw new WabError(
      createErrorPayload(ErrorCode.INVALID_ARGS, `Refusing to operate on filesystem root directory: ${targetDir}`)
    );
  }
  const resolvedHome = path.resolve(os.homedir());
  const realHome = resolveRealPathPreservingMissing(resolvedHome);
  if (
    normTarget === normalizePathForCompare(resolvedHome) ||
    normTarget === normalizePathForCompare(realHome)
  ) {
    throw new WabError(
      createErrorPayload(ErrorCode.INVALID_ARGS, `Refusing to operate on user home directory: ${targetDir}`)
    );
  }
  if (sourceSkillDir) {
    const realSource = resolveRealPathPreservingMissing(sourceSkillDir);
    if (isSameOrInside(realTarget, realSource) || isSameOrInside(realSource, realTarget)) {
      throw new WabError(
        createErrorPayload(
          ErrorCode.INVALID_ARGS,
          `Refusing to operate on skill target overlapping with bundled source skill directory: ${targetDir}`
        )
      );
    }
  }
}

function isSymlinkToSource(targetDir, sourceDir) {
  const stat = lstatSafe(targetDir);
  if (!stat?.isSymbolicLink()) return false;
  try {
    return (
      normalizePathForCompare(fs.realpathSync(targetDir)) ===
      normalizePathForCompare(fs.realpathSync(sourceDir))
    );
  } catch {
    return false;
  }
}

function removeLinkEntry(targetPath) {
  try {
    fs.unlinkSync(targetPath);
  } catch (err) {
    if (
      process.platform === "win32" &&
      (err?.code === "EPERM" || err?.code === "EISDIR" || err?.code === "EACCES")
    ) {
      fs.rmdirSync(targetPath);
      return;
    }
    throw err;
  }
}

function resolveCustomSkillTargetDir(rawSkillDir) {
  const resolved = path.resolve(rawSkillDir);
  if (path.basename(resolved).toLowerCase() === SKILL_NAME) {
    const stat = lstatSafe(resolved);
    if (!stat || stat.isSymbolicLink() || isValidWabSkillDir(resolved)) return resolved;
  }
  return path.join(resolved, SKILL_NAME);
}

function resolveSkillTargets(targetName, rawSkillDir) {
  if (rawSkillDir !== undefined) {
    return [{ label: "custom", targetDir: resolveCustomSkillTargetDir(rawSkillDir) }];
  }
  const home = os.homedir();
  const effectiveTarget = targetName ?? "agents";
  const agentsDir = path.join(home, ".agents", "skills", SKILL_NAME);
  const claudeDir = path.join(home, ".claude", "skills", SKILL_NAME);
  const codexDir = path.join(home, ".codex", "skills", SKILL_NAME);
  if (effectiveTarget === "agents") return [{ label: "agents", targetDir: agentsDir }];
  if (effectiveTarget === "claude") return [{ label: "claude", targetDir: claudeDir }];
  if (effectiveTarget === "codex") return [{ label: "codex", targetDir: codexDir }];
  const targets = [{ label: "agents", targetDir: agentsDir }];
  if (fs.existsSync(path.join(home, ".claude"))) targets.push({ label: "claude", targetDir: claudeDir });
  if (fs.existsSync(path.join(home, ".codex"))) targets.push({ label: "codex", targetDir: codexDir });
  return targets;
}

function parseInstallSkillFlag(raw) {
  if (raw === undefined) return { enabled: false, target: null, explicitTarget: false, explicitDisable: false };
  if (raw === false) return { enabled: false, target: null, explicitTarget: false, explicitDisable: true };
  if (raw === true) return { enabled: true, target: "agents", explicitTarget: false, explicitDisable: false };
  if (typeof raw === "string") {
    const normalized = raw.trim().toLowerCase();
    if (normalized === "true" || normalized === "1") {
      return { enabled: true, target: "agents", explicitTarget: false, explicitDisable: false };
    }
    if (normalized === "false" || normalized === "0") {
      return { enabled: false, target: null, explicitTarget: false, explicitDisable: true };
    }
    if (["agents", "claude", "codex", "all"].includes(normalized)) {
      return { enabled: true, target: normalized, explicitTarget: true, explicitDisable: false };
    }
  }
  throw new WabError(
    createErrorPayload(
      ErrorCode.INVALID_ARGS,
      `Invalid value for --install-skill: "${String(raw)}". Expected agents, claude, codex, or all.`
    )
  );
}

function parseWaitExtensionFlag(raw) {
  if (raw === undefined || raw === false) return null;
  if (raw === true) return DEFAULT_WAIT_EXTENSION_SEC;
  if (typeof raw === "string") {
    const normalized = raw.trim().toLowerCase();
    if (normalized === "false") return null;
    if (normalized === "true") return DEFAULT_WAIT_EXTENSION_SEC;
    if (!STRICT_NUMBER_RE.test(normalized)) {
      throw new WabError(
        createErrorPayload(ErrorCode.INVALID_ARGS, `Invalid numeric value for --wait-extension: "${raw}".`)
      );
    }
    const sec = Number(normalized);
    if (!Number.isFinite(sec) || sec < 0 || sec > 600) {
      throw new WabError(
        createErrorPayload(ErrorCode.INVALID_ARGS, "--wait-extension must be a number between 0 and 600 seconds.")
      );
    }
    return sec;
  }
  throw new WabError(
    createErrorPayload(ErrorCode.INVALID_ARGS, `Invalid value for --wait-extension: "${String(raw)}".`)
  );
}

function validateInstallTargets(sourceSkillDir, targets, options) {
  if (!sourceSkillDir || !fs.existsSync(path.join(sourceSkillDir, "SKILL.md"))) {
    throw new WabError(createErrorPayload(ErrorCode.INVALID_ARGS, "Bundled web-asset-bridge SKILL.md was not found."));
  }
  for (const target of targets) {
    assertSafeSkillTargetPath(target.targetDir, sourceSkillDir);
    const stat = lstatSafe(target.targetDir);
    if (!stat) continue;
    if (stat.isSymbolicLink()) {
      if (!isSymlinkToSource(target.targetDir, sourceSkillDir) && !options.force) {
        throw new WabError(
          createErrorPayload(ErrorCode.INVALID_ARGS, `Refusing to overwrite unrelated symlink: ${target.targetDir}`)
        );
      }
      continue;
    }
    if (stat.isDirectory()) {
      if (isValidWabSkillDir(target.targetDir)) continue;
      if (!isDirectoryEmpty(target.targetDir) || !options.force) {
        throw new WabError(
          createErrorPayload(
            ErrorCode.INVALID_ARGS,
            `Refusing to overwrite directory that is not a web-asset-bridge skill: ${target.targetDir}`
          )
        );
      }
      continue;
    }
    if (!options.force) {
      throw new WabError(
        createErrorPayload(ErrorCode.INVALID_ARGS, `Refusing to overwrite existing path: ${target.targetDir}`)
      );
    }
  }
  return sourceSkillDir;
}

function installSkills(sourceSkillDir, targets, options) {
  const results = [];
  for (const target of targets) {
    const stat = lstatSafe(target.targetDir);
    const existed = stat !== null;
    if (stat) {
      if (stat.isSymbolicLink()) removeLinkEntry(target.targetDir);
      else if (stat.isFile()) fs.unlinkSync(target.targetDir);
      else if (isValidWabSkillDir(target.targetDir)) fs.rmSync(target.targetDir, { recursive: true, force: true });
      else if (isDirectoryEmpty(target.targetDir)) fs.rmdirSync(target.targetDir);
    }
    fs.mkdirSync(path.dirname(target.targetDir), { recursive: true });
    if (options.useLink) {
      fs.symlinkSync(sourceSkillDir, target.targetDir, process.platform === "win32" ? "junction" : "dir");
    } else {
      fs.cpSync(sourceSkillDir, target.targetDir, { recursive: true, force: true });
    }
    results.push({
      action: "installed",
      target: target.label,
      targetDir: target.targetDir,
      mode: options.useLink ? "link" : "copy",
      replaced: existed
    });
  }
  return results;
}

function validateUninstallTargets(sourceSkillDir, targets) {
  for (const target of targets) {
    assertSafeSkillTargetPath(target.targetDir, sourceSkillDir);
    const stat = lstatSafe(target.targetDir);
    if (!stat) continue;
    if (stat.isSymbolicLink()) {
      if (fs.existsSync(target.targetDir) && !isValidWabSkillDir(target.targetDir)) {
        throw new WabError(
          createErrorPayload(ErrorCode.INVALID_ARGS, `Refusing to remove unrelated symlink: ${target.targetDir}`)
        );
      }
      continue;
    }
    if (!stat.isDirectory() || !isValidWabSkillDir(target.targetDir)) {
      throw new WabError(
        createErrorPayload(ErrorCode.INVALID_ARGS, `Refusing to remove non-skill directory: ${target.targetDir}`)
      );
    }
  }
}

function uninstallSkills(targets) {
  const results = [];
  for (const target of targets) {
    const stat = lstatSafe(target.targetDir);
    if (!stat) {
      results.push({ action: "skipped", target: target.label, targetDir: target.targetDir, reason: "not_found" });
      continue;
    }
    if (stat.isSymbolicLink()) {
      removeLinkEntry(target.targetDir);
      results.push({ action: "uninstalled", target: target.label, targetDir: target.targetDir, wasLink: true });
    } else {
      fs.rmSync(target.targetDir, { recursive: true, force: true });
      results.push({ action: "uninstalled", target: target.label, targetDir: target.targetDir, wasLink: false });
    }
  }
  return results;
}

function summarizeSites(status) {
  if (!status || !status.extension?.connected) {
    return { extensionConnected: false, readySites: [], sites: {} };
  }
  const sites = {};
  const readySites = [];
  for (const [siteName, siteStatus] of Object.entries(status.extension.sites ?? {})) {
    const ready = Boolean(siteStatus.ready && siteStatus.status === "ready");
    if (ready) readySites.push(siteName);
    sites[siteName] = {
      ready,
      status: siteStatus.status,
      ...(siteStatus.channelReady !== undefined ? { channelReady: siteStatus.channelReady } : {}),
      ...(siteStatus.tabUrl ? { tabUrl: siteStatus.tabUrl } : {}),
      ...(siteStatus.accountHint ? { accountHint: siteStatus.accountHint } : {})
    };
  }
  return { extensionConnected: true, readySites, sites };
}

function buildNextSteps(params) {
  const steps = [];
  if (!params.daemonRunning) steps.push("Start the local daemon with: wab start");
  if (!params.extensionConnected) {
    const extPathText = params.extensionDir ?? "the bundled extension directory";
    steps.push(
      `Open chrome://extensions or edge://extensions, remove any older Web Asset Bridge copy, enable Developer mode, and Load unpacked from: ${extPathText}`
    );
    if (params.nativeRegistered) {
      steps.push(
        `Native Messaging is registered for extension ID ${EXTENSION_ID}: the extension auto-pairs with ${params.host}:${params.port} without manual token paste (a fallback token was${params.copiedToken ? " also copied to clipboard" : " kept ready via wab setup --copy-token"}).`
      );
    } else {
      steps.push(
        params.copiedToken
          ? "Open the extension popup (Manual Pairing drawer), paste the copied token, and save."
          : "Run 'wab setup --copy-token' and paste the token in the extension popup."
      );
    }
  }
  steps.push("Verify end-to-end readiness with: wab doctor");
  return steps;
}

export async function runSetup(positionals, flags) {
  if (positionals.length > 1) {
    throw new WabError(
      createErrorPayload(
        ErrorCode.INVALID_ARGS,
        `Unexpected extra positional argument(s) for setup: ${positionals.slice(1).join(", ")}.`
      )
    );
  }
  for (const key of Object.keys(flags)) {
    if (!ALLOWED_SETUP_FLAGS.has(key)) {
      throw new WabError(createErrorPayload(ErrorCode.INVALID_ARGS, `Unknown option for setup: --${key}.`));
    }
  }

  const showToken = getBooleanFlag(flags, "show-token");
  const copyToken = getBooleanFlag(flags, "copy-token");
  const openExtDir = getBooleanFlag(flags, "open-extension-dir");
  const noStart = getBooleanFlag(flags, "no-start");
  const noNativeHost = getBooleanFlag(flags, "no-native-host");
  const uninstallNativeHost = getBooleanFlag(flags, "uninstall-native-host");
  const useLink = getBooleanFlag(flags, "link");
  const force = getBooleanFlag(flags, "force");
  const uninstallSkill = getBooleanFlag(flags, "uninstall-skill");
  const installSkill = parseInstallSkillFlag(flags["install-skill"]);
  const waitExtensionSec = parseWaitExtensionFlag(flags["wait-extension"]);
  const rawSkillDir = getStringFlag(flags, "skill-dir");

  if (flags["skill-dir"] !== undefined && (!rawSkillDir || rawSkillDir.trim().length === 0)) {
    throw new WabError(createErrorPayload(ErrorCode.INVALID_ARGS, "--skill-dir must be a non-empty path."));
  }
  const skillDirOverride = rawSkillDir !== undefined ? rawSkillDir.trim() : undefined;
  if (noStart && waitExtensionSec !== null) {
    throw new WabError(createErrorPayload(ErrorCode.INVALID_ARGS, "--no-start cannot be combined with --wait-extension."));
  }
  if (installSkill.explicitDisable && skillDirOverride !== undefined) {
    throw new WabError(createErrorPayload(ErrorCode.INVALID_ARGS, "--install-skill=false cannot be combined with --skill-dir."));
  }
  if (installSkill.explicitTarget && skillDirOverride !== undefined) {
    throw new WabError(createErrorPayload(ErrorCode.INVALID_ARGS, "Cannot combine named --install-skill with --skill-dir."));
  }
  if (uninstallSkill) {
    if (useLink || force || waitExtensionSec !== null) {
      throw new WabError(createErrorPayload(ErrorCode.INVALID_ARGS, "--uninstall-skill cannot be combined with --link, --force, or --wait-extension."));
    }
    if (!installSkill.enabled && skillDirOverride === undefined) {
      throw new WabError(createErrorPayload(ErrorCode.INVALID_ARGS, "--uninstall-skill requires --install-skill or --skill-dir."));
    }
  } else if (!installSkill.enabled && skillDirOverride === undefined && (useLink || force)) {
    throw new WabError(createErrorPayload(ErrorCode.INVALID_ARGS, "--link and --force require --install-skill or --skill-dir."));
  }

  const assets = resolveBundledAssets();
  const wabHome = getWabHome();
  const { config, configPath } = loadOrCreateConfig(wabHome);
  const daemonBinPath = resolveDaemonBinPath();

  const wantsSkillInstall = !uninstallSkill && (installSkill.enabled || skillDirOverride !== undefined);
  const skillTargets =
    uninstallSkill || wantsSkillInstall ? resolveSkillTargets(installSkill.target ?? undefined, skillDirOverride) : null;
  let validatedSourceSkillDir = null;
  if (uninstallSkill && skillTargets) validateUninstallTargets(assets.skillDir, skillTargets);
  else if (wantsSkillInstall && skillTargets) {
    validatedSourceSkillDir = validateInstallTargets(assets.skillDir, skillTargets, { force });
  }

  let skillActions;
  if (uninstallSkill && skillTargets) skillActions = uninstallSkills(skillTargets);
  else if (wantsSkillInstall && skillTargets && validatedSourceSkillDir) {
    skillActions = installSkills(validatedSourceSkillDir, skillTargets, { useLink, force });
  }

  let nativeMessaging;
  if (uninstallNativeHost) {
    nativeMessaging = unregisterNativeMessagingHost({ wabHome });
  } else if (!noNativeHost && !uninstallSkill) {
    nativeMessaging = registerNativeMessagingHost({ pluginRoot: assets.pluginRoot, wabHome });
  }

  const shouldStartDaemon = !noStart && !uninstallSkill && !uninstallNativeHost;
  let daemonRunning = false;
  let daemonPid = null;
  let daemonStarted = false;
  let daemonAlreadyRunning = false;
  let daemonStatus = null;

  if (!shouldStartDaemon) {
    const health = await checkDaemonHealth(config);
    if (health) {
      daemonRunning = true;
      daemonPid = health.pid;
      daemonAlreadyRunning = true;
      try {
        daemonStatus = await daemonRequest(config, "GET", "/v1/status", { timeoutMs: 4000 });
      } catch {
      }
    }
  } else {
    const ensured = await ensureDaemonRunning({ wabHome });
    daemonRunning = true;
    daemonPid = ensured.status.pid;
    daemonStarted = ensured.started;
    daemonAlreadyRunning = ensured.alreadyRunning;
    daemonStatus = ensured.status;
  }

  let waitTimedOut;
  if (waitExtensionSec !== null) {
    try {
      daemonStatus = await waitForExtensionConnection(config, waitExtensionSec);
    } catch (err) {
      if (err instanceof WabError && err.code === ErrorCode.EXTENSION_OFFLINE) waitTimedOut = true;
      else throw err;
    }
  }

  const clipboard = copyToken ? await copyTokenToClipboard(config.token) : undefined;
  let openedExtensionDir;
  if (openExtDir) {
    openedExtensionDir = assets.extensionDir
      ? await openExtensionDirectory(assets.extensionDir)
      : { opened: false, error: "Extension directory with manifest.json was not found." };
  }

  const { extensionConnected, readySites, sites } = summarizeSites(daemonStatus);
  const nextSteps = buildNextSteps({
    extensionDir: assets.extensionDir,
    host: config.host,
    port: config.port,
    daemonRunning,
    extensionConnected,
    nativeRegistered: Boolean(nativeMessaging?.ok),
    copiedToken: Boolean(clipboard?.copied)
  });

  const ok =
    !waitTimedOut &&
    !(clipboard !== undefined && !clipboard.copied) &&
    !(openedExtensionDir !== undefined && !openedExtensionDir.opened);

  return {
    ok,
    mode: assets.mode,
    extensionId: EXTENSION_ID,
    configPath,
    defaultOutDir: config.defaultOutDir,
    daemonBinPath,
    daemon: {
      running: daemonRunning,
      pid: daemonPid,
      host: config.host,
      port: config.port,
      started: daemonStarted,
      alreadyRunning: daemonAlreadyRunning
    },
    ...(nativeMessaging !== undefined ? { nativeMessaging } : {}),
    tokenPreview: maskToken(config.token),
    tokenLength: config.token.length,
    ...(showToken ? { token: config.token } : {}),
    extensionDir: assets.extensionDir,
    skillDir: assets.skillDir,
    ...(clipboard !== undefined ? { clipboard } : {}),
    ...(openedExtensionDir !== undefined ? { openedExtensionDir } : {}),
    ...(skillActions !== undefined ? { skillActions } : {}),
    extensionConnected,
    readySites,
    sites,
    ...(waitTimedOut ? { waitTimedOut: true } : {}),
    nextSteps
  };
}

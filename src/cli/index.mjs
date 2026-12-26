import fs from "node:fs";
import path from "node:path";
import { BUILTIN_SITE_KINDS, BUILTIN_SITES, EXTENSION_ID, WAB_VERSION } from "../protocol/constants.mjs";
import { createErrorPayload, ErrorCode, WabError } from "../protocol/errors.mjs";
import {
  FLOW_ASPECT_RATIO_ENUM,
  normalizeFlowProjectId,
  normalizeImageResolution,
  resolveFlowAspectRatioEnum
} from "../protocol/flow.mjs";
import {
  FLOWMUSIC_DEFAULT_FORMAT,
  FLOWMUSIC_MAX_COUNT,
  normalizeFlowMusicAudioFormat,
  normalizeFlowMusicConversationId
} from "../protocol/flowmusic.mjs";
import { getWabHome, loadOrCreateConfig } from "../daemon/config.mjs";
import { checkNativeMessagingStatus } from "../native-host/register.mjs";
import {
  getBooleanFlag,
  getNumberFlag,
  getStringArrayFlag,
  getStringFlag,
  parseCliArgs
} from "./args.mjs";
import {
  checkDaemonHealth,
  daemonRequest,
  DEFAULT_CONNECT_WAIT_SEC,
  ensureDaemonRunning,
  stopRunningDaemon,
  waitForExtensionConnection
} from "./daemon-client.mjs";
import { resolveBundledAssets, runSetup } from "./setup.mjs";

function emitJson(payload) {
  process.stdout.write(JSON.stringify(payload, null, 2) + "\n");
}

function emitUsage() {
  emitJson({
    ok: true,
    name: "wab",
    version: WAB_VERSION,
    extensionId: EXTENSION_ID,
    description: "Web Asset Bridge CLI for AI Agents",
    commands: [
      "wab setup [--show-token] [--copy-token] [--open-extension-dir] [--no-start] [--no-native-host] [--uninstall-native-host] [--install-skill[=agents|claude|codex|all]] [--skill-dir <path>] [--link] [--force] [--uninstall-skill] [--wait-extension [sec]]",
      "wab start",
      "wab stop",
      "wab status [--show-token]",
      "wab doctor [--site <flow|flowmusic>] [--no-auto-start] [--repair] [--connect-wait <sec>]",
      "wab repair [--site <flow|flowmusic>] [--no-auto-open] [--connect-wait <sec>]",
      "wab generate image --prompt <text> [--ref <path> ...] [--aspect <ratio>] [--resolution <1k|2k|4k|8k>] [--count <n>] [--out <path>] [--project <id>] [--site flow] [--async] [--timeout <sec>] [--connect-wait <sec>]",
      "wab generate music --prompt <text> [--instrumental | --no-instrumental] [--lyrics <text>] [--duration <sec>] [--format <wav|m4a>] [--count <1..4>] [--conversation <uuid>] [--out <path>] [--site flowmusic] [--async] [--timeout <sec>] [--connect-wait <sec>]",
      "wab generate sfx --prompt <text> [--instrumental | --no-instrumental] [--duration <sec>] [--format <wav|m4a>] [--count <1..4>] [--conversation <uuid>] [--out <path>] [--site flowmusic] [--async] [--timeout <sec>] [--connect-wait <sec>]",
      "wab job <id>",
      "wab jobs",
      "wab capture start|stop|list|show [<id>] [--latest] [--clear]"
    ]
  });
}

async function cmdStart() {
  const result = await ensureDaemonRunning();
  emitJson({
    ok: true,
    started: result.started,
    alreadyRunning: result.alreadyRunning,
    configPath: result.configPath,
    status: result.status
  });
  return 0;
}

async function cmdStop() {
  emitJson({ ok: true, ...(await stopRunningDaemon()) });
  return 0;
}

async function cmdStatus(showToken) {
  const { config, configPath } = loadOrCreateConfig();
  const health = await checkDaemonHealth(config);
  const nativeMessaging = checkNativeMessagingStatus();
  if (!health) {
    emitJson({
      ok: true,
      running: false,
      host: config.host,
      port: config.port,
      configPath,
      nativeMessaging,
      ...(showToken ? { token: config.token } : {}),
      hint: "Daemon is not running. Run 'wab doctor' or 'wab start'."
    });
    return 0;
  }
  const status = await daemonRequest(config, "GET", "/v1/status");
  emitJson({
    ...status,
    running: true,
    configPath,
    nativeMessaging,
    ...(showToken ? { token: config.token } : {})
  });
  return 0;
}

function getSiteDisplayMeta(site) {
  if (site === "flow") return { label: "Flow", defaultUrl: "https://flow.google.com/" };
  if (site === "flowmusic") return { label: "Flow Music", defaultUrl: "https://www.flowmusic.app/" };
  return { label: site, defaultUrl: site };
}

async function cmdRepair(flags) {
  const rawSite = getStringFlag(flags, "site");
  const site = rawSite ? rawSite.trim() : undefined;
  const autoOpen = !getBooleanFlag(flags, "no-auto-open");
  const connectWaitSec = getNumberFlag(flags, "connect-wait", DEFAULT_CONNECT_WAIT_SEC) ?? DEFAULT_CONNECT_WAIT_SEC;

  const { config, started } = await ensureDaemonRunning();
  await waitForExtensionConnection(config, connectWaitSec);
  const result = await daemonRequest(config, "POST", "/v1/repair", {
    body: { ...(site ? { site } : {}), autoOpen },
    timeoutMs: 18_000
  });
  emitJson({
    ok: Boolean(result.ok),
    daemonAutoStarted: started,
    repaired: Boolean(result.repaired),
    status: result.status
  });
  return result.ok ? 0 : 1;
}

async function cmdDoctor(flags) {
  const checks = [];
  const nextActions = [];
  const rawRequestedSite = getStringFlag(flags, "site");
  const requestedSite = rawRequestedSite !== undefined ? rawRequestedSite.trim() : undefined;
  if (requestedSite !== undefined && requestedSite.length === 0) {
    throw new WabError(createErrorPayload(ErrorCode.INVALID_ARGS, "--site must be a non-empty site id."));
  }
  const noAutoStart = getBooleanFlag(flags, "no-auto-start");
  const wantRepair = getBooleanFlag(flags, "repair");

  const wabHome = getWabHome();
  const { config, configPath } = loadOrCreateConfig(wabHome);

  let outDirOk = true;
  try {
    fs.mkdirSync(config.defaultOutDir, { recursive: true });
    fs.accessSync(config.defaultOutDir, fs.constants.W_OK);
  } catch {
    outDirOk = false;
  }
  const tokenOk = config.token.length >= 32;
  const configOk = outDirOk && tokenOk;
  checks.push({
    name: "config",
    ok: configOk,
    message: !outDirOk
      ? `Output directory is not writable: ${config.defaultOutDir}`
      : !tokenOk
        ? `Daemon auth token in ${configPath} is too short.`
        : `Config loaded from ${configPath}`,
    details: {
      configPath,
      host: config.host,
      port: config.port,
      defaultOutDir: config.defaultOutDir,
      maxConcurrency: config.maxConcurrency
    }
  });
  if (!outDirOk) nextActions.push(`Ensure output directory is writable: ${config.defaultOutDir}`);
  if (!tokenOk) nextActions.push(`Delete ${configPath} and run 'wab setup' to regenerate a valid token.`);

  const nativeStatus = checkNativeMessagingStatus({ wabHome });
  checks.push({
    name: "native_messaging",
    ok: nativeStatus.registered,
    message: nativeStatus.registered
      ? `Native Messaging registered for extension ${EXTENSION_ID}.`
      : "Native Messaging host is not registered (run 'wab setup' for zero-paste auto-pairing).",
    details: nativeStatus
  });

  let daemonAutoStarted = false;
  let health = await checkDaemonHealth(config);
  if (!health && !noAutoStart) {
    try {
      const ensured = await ensureDaemonRunning({ wabHome });
      daemonAutoStarted = ensured.started;
      health = { ok: true, pid: ensured.status.pid, version: ensured.status.version };
    } catch (err) {
      checks.push({
        name: "daemon",
        ok: false,
        message: err instanceof Error ? err.message : String(err)
      });
      nextActions.push("Check ~/.web-asset-bridge/logs/daemon.log or run 'wab start'.");
      emitJson({ ok: false, checks, sites: {}, readySites: [], nextActions });
      return 1;
    }
  }

  if (!health) {
    checks.push({
      name: "daemon",
      ok: false,
      message: `Daemon is not running on ${config.host}:${config.port}.`
    });
    nextActions.push("Start the daemon with 'wab start' (or run 'wab doctor' without --no-auto-start).");
    emitJson({ ok: false, checks, sites: {}, readySites: [], nextActions });
    return 1;
  }

  const defaultWaitSec = daemonAutoStarted ? 8 : 2;
  const connectWaitSec = getNumberFlag(flags, "connect-wait", defaultWaitSec) ?? defaultWaitSec;
  try {
    await waitForExtensionConnection(config, connectWaitSec);
  } catch {
    // Will report extension offline cleanly below
  }

  let status;
  try {
    if (wantRepair) {
      await daemonRequest(config, "POST", "/v1/repair", {
        body: { ...(requestedSite ? { site: requestedSite } : {}), autoOpen: true },
        timeoutMs: 16_000
      });
    }
    const qs = new URLSearchParams({ refresh: "true", verifyAuth: "true" });
    if (requestedSite) qs.set("site", requestedSite);
    status = await daemonRequest(config, "GET", `/v1/status?${qs.toString()}`, { timeoutMs: 12_000 });
    checks.push({
      name: "daemon",
      ok: true,
      message: `Daemon running (pid=${status.pid}, version=${status.version}${daemonAutoStarted ? ", auto-started" : ""}) on ${status.host}:${status.port}.`,
      details: { pid: status.pid, uptimeSec: status.uptimeSec, autoStarted: daemonAutoStarted }
    });
  } catch (err) {
    const wabErr = WabError.fromUnknown(err);
    checks.push({ name: "daemon", ok: false, message: wabErr.message });
    nextActions.push("Verify config.json token matches running daemon or run 'wab stop && wab start'.");
    emitJson({ ok: false, checks, sites: {}, readySites: [], nextActions });
    return 1;
  }

  if (!status.extension?.connected) {
    checks.push({
      name: "extension",
      ok: false,
      message: "Chrome/Edge extension is not connected."
    });
    const extDirHint = resolveBundledAssets().extensionDir ?? "the global plugin extension/ folder";
    nextActions.push(
      `Open Chrome/Edge with the unpacked extension loaded from ${extDirHint}. If needed, click '一键修复与重连' in the popup or run 'wab setup --open-extension-dir'.`
    );
    emitJson({ ok: false, checks, sites: {}, readySites: [], nextActions });
    return 1;
  }

  checks.push({
    name: "extension",
    ok: true,
    message: `Extension connected (id=${status.extension.extensionId ?? "unknown"}, version=${status.extension.extensionVersion ?? "unknown"}).`
  });

  const reportedSiteNames = Object.keys(status.extension.sites ?? {});
  const knownSites = Array.from(new Set([...BUILTIN_SITES, ...reportedSiteNames]));
  if (requestedSite && !knownSites.includes(requestedSite)) {
    throw new WabError(
      createErrorPayload(
        ErrorCode.INVALID_ARGS,
        `Unknown site "${requestedSite}". Known sites: ${knownSites.join(", ")}.`
      )
    );
  }

  const sitesToCheck = requestedSite ? [requestedSite] : knownSites;
  const sitesSummary = {};
  for (const siteName of sitesToCheck) {
    const { label, defaultUrl } = getSiteDisplayMeta(siteName);
    const siteStatus = status.extension.sites?.[siteName];
    if (!siteStatus) {
      checks.push({ name: `${siteName}_tab`, ok: false, message: `Extension did not report ${label} status.` });
      checks.push({ name: `${siteName}_auth`, ok: false, message: `${label} authentication status unavailable.` });
      sitesSummary[siteName] = { ready: false, status: "offline", tabReady: false, authReady: false };
      nextActions.push(`Open ${defaultUrl} in Chrome/Edge or run 'wab repair --site ${siteName}'.`);
      continue;
    }

    const tabReady =
      siteStatus.status !== "tab_not_ready" &&
      siteStatus.status !== "offline" &&
      siteStatus.status !== "error";
    const authReady = Boolean(siteStatus.ready && siteStatus.status === "ready");
    const channelReady =
      siteName === "flow" ? Boolean(siteStatus.channelReady) : authReady;

    checks.push({
      name: `${siteName}_tab`,
      ok: tabReady,
      message: tabReady
        ? `${label} tab detected (${siteStatus.tabUrl ?? "active"}).`
        : siteStatus.error?.message ?? `No ready ${label} tab found.`,
      details: { status: siteStatus.status, tabUrl: siteStatus.tabUrl }
    });
    checks.push({
      name: `${siteName}_auth`,
      ok: authReady,
      message: authReady
        ? `${label} session verified${siteStatus.accountHint ? ` (${siteStatus.accountHint})` : ""}.`
        : siteStatus.error?.message ?? `${label} authentication not verified.`,
      details: { status: siteStatus.status, accountHint: siteStatus.accountHint }
    });

    if (siteName === "flow") {
      checks.push({
        name: "flow_channel",
        ok: channelReady,
        message: channelReady
          ? "Flow WebChannel credentials are warm and ready for instant API generation."
          : authReady
            ? "Flow is signed in; channel credentials will auto-warm via page DOM on the first text prompt (or run one generation in Flow)."
            : "Flow WebChannel credentials unavailable until Flow tab is signed in.",
        details: {
          channelReady,
          hasAtToken: Boolean(siteStatus.hasAtToken),
          domAutoWarmupAvailable: authReady
        }
      });
    }

    sitesSummary[siteName] = {
      ready: authReady,
      status: siteStatus.status,
      tabReady,
      authReady,
      ...(siteName === "flow"
        ? {
            channelReady,
            hasAtToken: Boolean(siteStatus.hasAtToken),
            domAutoWarmupAvailable: authReady
          }
        : {}),
      ...(siteStatus.tabUrl ? { tabUrl: siteStatus.tabUrl } : {}),
      ...(siteStatus.accountHint ? { accountHint: siteStatus.accountHint } : {})
    };

    if (!tabReady) {
      nextActions.push(
        siteStatus.error?.userAction ??
          `Run 'wab repair --site ${siteName}' (auto-opens ${defaultUrl}) or open it manually in Chrome/Edge.`
      );
    } else if (!authReady) {
      nextActions.push(
        siteStatus.error?.userAction ?? `Sign in to ${label} in Chrome/Edge, then retry.`
      );
    }
  }

  const readySites = Object.entries(sitesSummary)
    .filter(([, s]) => s.ready)
    .map(([siteName]) => siteName);
  const sitesReady = requestedSite ? Boolean(sitesSummary[requestedSite]?.ready) : readySites.length > 0;
  const overallOk = configOk && sitesReady;
  emitJson({ ok: overallOk, checks, sites: sitesSummary, readySites, nextActions });
  return overallOk ? 0 : 1;
}

async function cmdGenerate(positionals, flags) {
  const kind = positionals[1];
  if (kind !== "image" && kind !== "music" && kind !== "sfx") {
    throw new WabError(
      createErrorPayload(
        ErrorCode.INVALID_ARGS,
        `Unsupported generate target "${kind ?? ""}". Supported targets: "image", "music", "sfx".`,
        { userAction: 'Run: wab generate image|music|sfx --prompt "your prompt"' }
      )
    );
  }
  if (positionals.length > 2) {
    throw new WabError(
      createErrorPayload(ErrorCode.INVALID_ARGS, `Unexpected extra positional argument(s): ${positionals.slice(2).join(", ")}.`)
    );
  }
  const prompt = getStringFlag(flags, "prompt");
  if (!prompt || prompt.trim().length === 0) {
    throw new WabError(
      createErrorPayload(ErrorCode.INVALID_ARGS, "Missing required option: --prompt <text>.")
    );
  }
  const rawSiteFlag = getStringFlag(flags, "site");
  if (flags.site !== undefined && (rawSiteFlag === undefined || rawSiteFlag.trim().length === 0)) {
    throw new WabError(createErrorPayload(ErrorCode.INVALID_ARGS, "--site must be a non-empty site id."));
  }
  const defaultSite = kind === "image" ? "flow" : "flowmusic";
  const site = rawSiteFlag !== undefined ? rawSiteFlag.trim() : defaultSite;
  if (
    Object.prototype.hasOwnProperty.call(BUILTIN_SITE_KINDS, site) &&
    !BUILTIN_SITE_KINDS[site].includes(kind)
  ) {
    throw new WabError(
      createErrorPayload(
        ErrorCode.SITE_NOT_SUPPORTED,
        `Site "${site}" does not support asset kind "${kind}".`
      )
    );
  }

  let jobInput;
  if (kind === "image") {
    if (
      flags.instrumental !== undefined ||
      flags["no-instrumental"] !== undefined ||
      flags.lyrics !== undefined ||
      flags.duration !== undefined ||
      flags["duration-sec"] !== undefined ||
      flags.format !== undefined ||
      flags.conversation !== undefined
    ) {
      throw new WabError(
        createErrorPayload(
          ErrorCode.INVALID_ARGS,
          'Audio-only flags are not supported for "wab generate image".'
        )
      );
    }
    const resolvedRefs = [];
    for (const refPath of getStringArrayFlag(flags, "ref")) {
      const abs = path.resolve(refPath);
      if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) {
        throw new WabError(createErrorPayload(ErrorCode.INVALID_ARGS, `Reference image file not found: ${abs}`));
      }
      resolvedRefs.push(abs);
    }
    const rawAspectRatio = getStringFlag(flags, "aspect") ?? getStringFlag(flags, "aspect-ratio");
    let aspectRatio;
    if (rawAspectRatio !== undefined) {
      const trimmedAspect = rawAspectRatio.trim();
      if (trimmedAspect.length === 0 || (site === "flow" && resolveFlowAspectRatioEnum(trimmedAspect) === null)) {
        throw new WabError(
          createErrorPayload(
            ErrorCode.INVALID_ARGS,
            `Unsupported Flow aspect ratio "${rawAspectRatio}". Supported values: ${Object.keys(FLOW_ASPECT_RATIO_ENUM).join(", ")}.`
          )
        );
      }
      aspectRatio = trimmedAspect;
    }
    const rawResolution = getStringFlag(flags, "resolution") ?? getStringFlag(flags, "res");
    let resolution;
    if (rawResolution !== undefined) {
      try {
        resolution = normalizeImageResolution(rawResolution);
      } catch (err) {
        throw new WabError(createErrorPayload(ErrorCode.INVALID_ARGS, err instanceof Error ? err.message : "Invalid --resolution."));
      }
    }
    const count = getNumberFlag(flags, "count", 1);
    if (count === undefined || !Number.isInteger(count) || count < 1 || count > 8) {
      throw new WabError(createErrorPayload(ErrorCode.INVALID_ARGS, "--count must be an integer between 1 and 8."));
    }
    const rawProjectId = getStringFlag(flags, "project");
    let projectId;
    if (rawProjectId !== undefined) {
      try {
        projectId = normalizeFlowProjectId(rawProjectId);
      } catch (err) {
        throw new WabError(createErrorPayload(ErrorCode.INVALID_ARGS, err instanceof Error ? err.message : "Invalid --project."));
      }
    }
    jobInput = {
      prompt: prompt.trim(),
      ...(resolvedRefs.length > 0 ? { refs: resolvedRefs } : {}),
      ...(aspectRatio ? { aspectRatio } : {}),
      ...(resolution ? { resolution } : {}),
      count,
      ...(projectId ? { projectId } : {})
    };
  } else {
    if (
      getStringArrayFlag(flags, "ref").length > 0 ||
      flags.aspect !== undefined ||
      flags["aspect-ratio"] !== undefined ||
      flags.resolution !== undefined ||
      flags.res !== undefined ||
      flags.project !== undefined
    ) {
      throw new WabError(
        createErrorPayload(
          ErrorCode.INVALID_ARGS,
          `Image-only flags are not supported for "wab generate ${kind}".`
        )
      );
    }
    const hasInst = flags.instrumental !== undefined;
    const hasNoInst = flags["no-instrumental"] !== undefined;
    if (hasInst && hasNoInst) {
      throw new WabError(createErrorPayload(ErrorCode.INVALID_ARGS, "Cannot specify both --instrumental and --no-instrumental."));
    }
    let instrumental;
    if (hasInst) instrumental = getBooleanFlag(flags, "instrumental");
    else if (hasNoInst) instrumental = !getBooleanFlag(flags, "no-instrumental");

    const rawLyrics = getStringFlag(flags, "lyrics");
    if (kind === "sfx" && flags.lyrics !== undefined) {
      throw new WabError(createErrorPayload(ErrorCode.INVALID_ARGS, '--lyrics is not supported for "wab generate sfx".'));
    }
    const lyrics = rawLyrics !== undefined && rawLyrics.trim().length > 0 ? rawLyrics.trim() : undefined;
    if (lyrics && instrumental === true) {
      throw new WabError(createErrorPayload(ErrorCode.INVALID_ARGS, "--instrumental cannot be combined with --lyrics."));
    }
    if (kind === "sfx" && instrumental === undefined && !lyrics) instrumental = true;

    const rawDuration =
      flags.duration !== undefined
        ? getNumberFlag(flags, "duration")
        : flags["duration-sec"] !== undefined
          ? getNumberFlag(flags, "duration-sec")
          : undefined;
    if (rawDuration !== undefined && (!Number.isFinite(rawDuration) || rawDuration < 3 || rawDuration > 300)) {
      throw new WabError(createErrorPayload(ErrorCode.INVALID_ARGS, "--duration must be between 3 and 300."));
    }
    const rawFormat = getStringFlag(flags, "format");
    let format = FLOWMUSIC_DEFAULT_FORMAT;
    if (rawFormat !== undefined) {
      try {
        format = normalizeFlowMusicAudioFormat(rawFormat);
      } catch (err) {
        throw new WabError(createErrorPayload(ErrorCode.INVALID_ARGS, err instanceof Error ? err.message : "Invalid --format."));
      }
    }
    const count = getNumberFlag(flags, "count", 1);
    if (count === undefined || !Number.isInteger(count) || count < 1 || count > FLOWMUSIC_MAX_COUNT) {
      throw new WabError(
        createErrorPayload(ErrorCode.INVALID_ARGS, `--count must be an integer between 1 and ${FLOWMUSIC_MAX_COUNT}.`)
      );
    }
    const rawConversationId = getStringFlag(flags, "conversation");
    let conversationId;
    if (rawConversationId !== undefined) {
      try {
        conversationId = normalizeFlowMusicConversationId(rawConversationId);
      } catch (err) {
        throw new WabError(createErrorPayload(ErrorCode.INVALID_ARGS, err instanceof Error ? err.message : "Invalid --conversation."));
      }
    }
    jobInput = {
      prompt: prompt.trim(),
      ...(instrumental !== undefined ? { instrumental } : {}),
      ...(lyrics ? { lyrics } : {}),
      ...(rawDuration !== undefined ? { durationSec: rawDuration } : {}),
      format,
      count,
      ...(conversationId ? { conversationId } : {})
    };
  }

  const outRaw = getStringFlag(flags, "out");
  const out = outRaw ? path.resolve(outRaw) : undefined;
  const isAsync = getBooleanFlag(flags, "async");
  const timeoutSec = getNumberFlag(flags, "timeout");
  const connectWaitSec = getNumberFlag(flags, "connect-wait", DEFAULT_CONNECT_WAIT_SEC) ?? DEFAULT_CONNECT_WAIT_SEC;

  const { config } = await ensureDaemonRunning();
  await waitForExtensionConnection(config, connectWaitSec);

  const effectiveTimeoutSec = timeoutSec ?? config.defaultTimeoutSec;
  const submitRes = await daemonRequest(config, "POST", "/v1/jobs", {
    body: { site, kind, input: jobInput, ...(out ? { out } : {}), timeoutSec: effectiveTimeoutSec }
  });
  const job = submitRes.job;

  if (isAsync) {
    emitJson({ ok: true, jobId: job.id, status: job.status, job });
    return 0;
  }

  const pollDeadline = Date.now() + (effectiveTimeoutSec + 15) * 1000;
  let currentJob = job;
  while (
    currentJob.status !== "completed" &&
    currentJob.status !== "failed" &&
    currentJob.status !== "cancelled"
  ) {
    const remainingMs = pollDeadline - Date.now();
    if (remainingMs <= 0) {
      throw new WabError(
        createErrorPayload(ErrorCode.TIMEOUT, `CLI timed out waiting for job ${currentJob.id}.`, {
          userAction: `Check job status later with: wab job ${currentJob.id}`,
          retryable: true
        })
      );
    }
    const waitMs = Math.min(remainingMs, 25_000);
    const pollRes = await daemonRequest(
      config,
      "GET",
      `/v1/jobs/${encodeURIComponent(currentJob.id)}?wait=true&timeoutMs=${waitMs}`,
      { timeoutMs: waitMs + 5000 }
    );
    currentJob = pollRes.job;
  }

  if (currentJob.status === "completed") {
    emitJson({
      ok: true,
      jobId: currentJob.id,
      site: currentJob.site,
      kind: currentJob.kind,
      status: currentJob.status,
      durationMs: currentJob.durationMs ?? 0,
      artifacts: currentJob.artifacts,
      ...(currentJob.metadata ? { metadata: currentJob.metadata } : {}),
      job: currentJob
    });
    return 0;
  }

  emitJson({
    ok: false,
    jobId: currentJob.id,
    status: currentJob.status,
    error:
      currentJob.error ??
      createErrorPayload(ErrorCode.INTERNAL_ERROR, `Job ended with status ${currentJob.status}.`),
    job: currentJob
  });
  return 1;
}

async function cmdJob(jobId) {
  if (!jobId) throw new WabError(createErrorPayload(ErrorCode.INVALID_ARGS, "Usage: wab job <id>"));
  const { config } = loadOrCreateConfig();
  emitJson(await daemonRequest(config, "GET", `/v1/jobs/${encodeURIComponent(jobId)}`));
  return 0;
}

async function cmdJobs() {
  const { config } = loadOrCreateConfig();
  emitJson(await daemonRequest(config, "GET", "/v1/jobs"));
  return 0;
}

async function cmdCapture(positionals, flags) {
  const sub = positionals[1];
  const clearFlag = getBooleanFlag(flags, "clear");
  const latestFlag = getBooleanFlag(flags, "latest");
  if (clearFlag || sub === "clear") {
    const { config } = loadOrCreateConfig();
    emitJson(await daemonRequest(config, "DELETE", "/v1/captures"));
    return 0;
  }
  if (sub === "start") {
    const { config } = await ensureDaemonRunning();
    emitJson(await daemonRequest(config, "POST", "/v1/capture-mode", { body: { enabled: true } }));
    return 0;
  }
  if (sub === "stop") {
    const { config } = loadOrCreateConfig();
    emitJson(await daemonRequest(config, "POST", "/v1/capture-mode", { body: { enabled: false } }));
    return 0;
  }
  if (sub === "list" || !sub) {
    const { config } = loadOrCreateConfig();
    const limit = getNumberFlag(flags, "limit");
    const qs = limit !== undefined ? `?limit=${Math.floor(limit)}` : "";
    emitJson(await daemonRequest(config, "GET", `/v1/captures${qs}`));
    return 0;
  }
  if (sub === "show") {
    const { config } = loadOrCreateConfig();
    const targetId = latestFlag || !positionals[2] ? "latest" : positionals[2];
    emitJson(await daemonRequest(config, "GET", `/v1/captures/${encodeURIComponent(targetId)}`));
    return 0;
  }
  throw new WabError(
    createErrorPayload(ErrorCode.INVALID_ARGS, `Unknown capture subcommand "${sub}".`)
  );
}

export async function runCli(argv = process.argv.slice(2)) {
  let parsed;
  try {
    parsed = parseCliArgs(argv);
  } catch (err) {
    throw new WabError(createErrorPayload(ErrorCode.INVALID_ARGS, err instanceof Error ? err.message : String(err)));
  }
  const command = parsed.positionals[0];
  if (!command || getBooleanFlag(parsed.flags, "help") || command === "help") {
    emitUsage();
    return 0;
  }
  switch (command) {
    case "setup": {
      const result = await runSetup(parsed.positionals, parsed.flags);
      emitJson(result);
      return result.ok ? 0 : 1;
    }
    case "start":
      return cmdStart();
    case "stop":
      return cmdStop();
    case "status":
      return cmdStatus(getBooleanFlag(parsed.flags, "show-token"));
    case "doctor":
      return cmdDoctor(parsed.flags);
    case "repair":
      return cmdRepair(parsed.flags);
    case "generate":
      return cmdGenerate(parsed.positionals, parsed.flags);
    case "job":
      return cmdJob(parsed.positionals[1]);
    case "jobs":
      return cmdJobs();
    case "capture":
      return cmdCapture(parsed.positionals, parsed.flags);
    default:
      throw new WabError(
        createErrorPayload(ErrorCode.INVALID_ARGS, `Unknown command "${command}".`, {
          userAction: "Run 'wab --help' to list available commands."
        })
      );
  }
}

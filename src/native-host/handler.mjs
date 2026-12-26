import { EXTENSION_ID, NATIVE_HOST_NAME, WAB_VERSION } from "../protocol/constants.mjs";
import { getWabHome, loadOrCreateConfig } from "../daemon/config.mjs";
import { checkDaemonHealth, ensureDaemonRunning } from "../cli/daemon-client.mjs";

export async function handleNativeRequest(request, deps = {}) {
  const msg = request && typeof request === "object" ? request : {};
  const type = typeof msg.type === "string" ? msg.type : "bootstrap";
  const wabHome = deps.wabHome ?? getWabHome();
  const loadConfigFn = deps.loadOrCreateConfig ?? loadOrCreateConfig;
  const checkHealthFn = deps.checkDaemonHealth ?? checkDaemonHealth;
  const ensureDaemonFn = deps.ensureDaemonRunning ?? ensureDaemonRunning;

  if (type === "ping") {
    return {
      ok: true,
      type: "pong",
      hostName: NATIVE_HOST_NAME,
      version: WAB_VERSION,
      pid: process.pid
    };
  }

  const { config } = loadConfigFn(wabHome);

  if (type === "ensure_daemon") {
    const ensured = await ensureDaemonFn({ wabHome, startupTimeoutMs: 12_000 });
    return {
      ok: true,
      type: "daemon_result",
      host: config.host,
      port: config.port,
      version: WAB_VERSION,
      daemon: {
        running: true,
        started: ensured.started,
        alreadyRunning: ensured.alreadyRunning,
        pid: ensured.status?.pid ?? null
      }
    };
  }

  if (type === "bootstrap" || type === "get_config") {
    const wantDaemon = msg.startDaemon !== false;
    let daemon = {
      running: false,
      started: false,
      alreadyRunning: false,
      pid: null,
      error: null
    };

    if (wantDaemon) {
      try {
        const ensured = await ensureDaemonFn({ wabHome, startupTimeoutMs: 12_000 });
        daemon = {
          running: true,
          started: ensured.started,
          alreadyRunning: ensured.alreadyRunning,
          pid: ensured.status?.pid ?? null,
          error: null
        };
      } catch (err) {
        daemon.error = err instanceof Error ? err.message : String(err);
      }
    } else {
      const health = await checkHealthFn(config);
      if (health) {
        daemon = {
          running: true,
          started: false,
          alreadyRunning: true,
          pid: health.pid,
          error: null
        };
      }
    }

    return {
      ok: true,
      type: "bootstrap_result",
      host: config.host,
      port: config.port,
      token: config.token,
      extensionId: EXTENSION_ID,
      version: WAB_VERSION,
      daemon
    };
  }

  return {
    ok: false,
    error: `Unsupported native host request type "${type}".`
  };
}

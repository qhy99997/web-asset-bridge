import { WAB_VERSION } from "../protocol/constants.mjs";
import {
  cleanStaleDaemonLock,
  getWabHome,
  loadOrCreateConfig,
  removeDaemonLock,
  writeDaemonLock
} from "./config.mjs";
import { DaemonServer } from "./server.mjs";

async function isHealthy(host, port) {
  try {
    const res = await fetch(`http://${host}:${port}/v1/health`, {
      signal: AbortSignal.timeout(1500)
    });
    if (!res.ok) return false;
    const data = await res.json();
    return data.ok === true;
  } catch {
    return false;
  }
}

export async function runDaemonMain() {
  const wabHome = getWabHome();
  const { config } = loadOrCreateConfig(wabHome);
  const { activeLock } = cleanStaleDaemonLock(wabHome);
  if (activeLock) {
    const healthy = await isHealthy(activeLock.host, activeLock.port);
    if (healthy) process.exit(0);
    removeDaemonLock(wabHome, activeLock.pid);
  }

  let shuttingDown = false;
  const server = new DaemonServer({
    wabHome,
    config,
    onShutdownRequested: () => {
      removeDaemonLock(wabHome, process.pid);
      process.exit(0);
    }
  });

  const handleSignal = async () => {
    if (shuttingDown) return;
    shuttingDown = true;
    try {
      await server.stop();
    } finally {
      removeDaemonLock(wabHome, process.pid);
      process.exit(0);
    }
  };
  process.on("SIGINT", () => void handleSignal());
  process.on("SIGTERM", () => void handleSignal());

  const { host, port } = await server.start();
  writeDaemonLock(
    {
      pid: process.pid,
      host,
      port,
      startedAt: new Date().toISOString(),
      version: WAB_VERSION
    },
    wabHome
  );
}

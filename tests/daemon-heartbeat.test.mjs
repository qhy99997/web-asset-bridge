import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { DaemonServer } from "../src/daemon/server.mjs";
import { EXTENSION_ID, PROTOCOL_VERSION } from "../src/protocol/constants.mjs";

function makeMinimalPng(width = 640, height = 360) {
  const png = Buffer.alloc(32);
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(png, 0);
  png.writeUInt32BE(13, 8);
  png.write("IHDR", 12, "ascii");
  png.writeUInt32BE(width, 16);
  png.writeUInt32BE(height, 20);
  return png;
}

test("DaemonServer handles ext:hello, ext:ping/daemon:pong, repair RPC, and end-to-end job artifact save", async () => {
  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "wab-daemon-test-"));
  const daemon = new DaemonServer({ wabHome: tmpHome, portOverride: 0 });
  const { host, port } = await daemon.start();
  const baseUrl = `http://${host}:${port}`;
  const token = daemon.config.token;

  try {
    // Health endpoint requires no auth
    const healthRes = await fetch(`${baseUrl}/v1/health`);
    assert.equal(healthRes.status, 200);
    assert.equal((await healthRes.json()).ok, true);

    // Status requires valid Bearer token
    const unauthRes = await fetch(`${baseUrl}/v1/status`);
    assert.equal(unauthRes.status, 401);

    // Connect mock extension over WS
    const ws = new WebSocket(`ws://${host}:${port}/ws?token=${encodeURIComponent(token)}`);
    const received = [];
    await new Promise((resolve, reject) => {
      ws.addEventListener("open", resolve, { once: true });
      ws.addEventListener("error", reject, { once: true });
    });

    ws.addEventListener("message", async (ev) => {
      const msg = JSON.parse(String(ev.data));
      received.push(msg);
      if (msg.type === "daemon:ping") {
        ws.send(JSON.stringify({ type: "ext:pong", protocolVersion: PROTOCOL_VERSION, ts: msg.ts }));
      } else if (msg.type === "daemon:repair") {
        ws.send(
          JSON.stringify({
            type: "ext:status",
            protocolVersion: PROTOCOL_VERSION,
            captureMode: false,
            sites: [
              {
                site: "flow",
                supportedKinds: ["image"],
                ready: true,
                channelReady: true,
                status: "ready",
                tabUrl: "https://flow.google.com/project/00000000-0000-0000-0000-000000000001"
              }
            ]
          })
        );
      } else if (msg.type === "daemon:dispatch_job") {
        const job = msg.job;
        ws.send(
          JSON.stringify({
            type: "ext:job_progress",
            protocolVersion: PROTOCOL_VERSION,
            jobId: job.id,
            stage: "generating",
            message: "Mock generating"
          })
        );
        const png = makeMinimalPng(1024, 576);
        const uploadRes = await fetch(`${baseUrl}/internal/jobs/${job.id}/artifacts?index=0`, {
          method: "POST",
          headers: { Authorization: `Bearer ${token}`, "Content-Type": "image/png" },
          body: png
        });
        assert.equal(uploadRes.status, 201);
        ws.send(
          JSON.stringify({
            type: "ext:job_complete",
            protocolVersion: PROTOCOL_VERSION,
            jobId: job.id,
            artifactCount: 1,
            metadata: { site: "flow", domAutoWarmupUsed: true }
          })
        );
      }
    });

    // Immediate ext:hello & ext:ping
    ws.send(
      JSON.stringify({
        type: "ext:hello",
        protocolVersion: PROTOCOL_VERSION,
        extensionId: EXTENSION_ID,
        extensionVersion: "0.3.0",
        captureMode: false,
        sites: [
          {
            site: "flow",
            supportedKinds: ["image"],
            ready: true,
            channelReady: false,
            status: "ready"
          }
        ]
      })
    );
    ws.send(JSON.stringify({ type: "ext:ping", protocolVersion: PROTOCOL_VERSION, ts: 12345 }));

    const waitUntil = async (pred, ms = 3000) => {
      const end = Date.now() + ms;
      while (!pred() && Date.now() < end) await new Promise((r) => setTimeout(r, 20));
    };
    await waitUntil(() => received.some((m) => m.type === "daemon:welcome") && received.some((m) => m.type === "daemon:pong"));
    assert.ok(received.some((m) => m.type === "daemon:welcome"));
    assert.ok(received.some((m) => m.type === "daemon:pong" && m.ts === 12345));

    // POST /v1/repair triggers daemon:repair and updates channelReady to true
    const repairRes = await fetch(`${baseUrl}/v1/repair`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ site: "flow", autoOpen: true })
    });
    assert.equal(repairRes.status, 200);
    const repairJson = await repairRes.json();
    assert.equal(repairJson.ok, true);
    assert.equal(repairJson.status.extension.sites.flow.channelReady, true);

    // Full image generation job flow
    const outFile = path.join(tmpHome, "out", "hero.png");
    const createRes = await fetch(`${baseUrl}/v1/jobs`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        site: "flow",
        kind: "image",
        input: { prompt: "A misty mountain peak", aspectRatio: "16:9" },
        out: outFile
      })
    });
    assert.equal(createRes.status, 202);
    const { job } = await createRes.json();

    const waitRes = await fetch(`${baseUrl}/v1/jobs/${job.id}?wait=true&timeoutMs=5000`, {
      headers: { Authorization: `Bearer ${token}` }
    });
    const finalJob = (await waitRes.json()).job;
    assert.equal(finalJob.status, "completed");
    assert.equal(finalJob.artifacts.length, 1);
    assert.equal(finalJob.artifacts[0].width, 1024);
    assert.equal(finalJob.artifacts[0].height, 576);
    assert.equal(fs.existsSync(outFile), true);
    assert.equal(finalJob.metadata.domAutoWarmupUsed, true);

    ws.close(1000, "test complete");
  } finally {
    await daemon.stop();
    fs.rmSync(tmpHome, { recursive: true, force: true });
  }
});

test("DaemonServer heartbeat watchdog terminates silent half-open extension socket", async () => {
  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "wab-watchdog-test-"));
  const daemon = new DaemonServer({
    wabHome: tmpHome,
    portOverride: 0,
    heartbeatIntervalMs: 80,
    heartbeatTimeoutMs: 220
  });
  const { host, port } = await daemon.start();
  const token = daemon.config.token;

  try {
    // Raw TCP WebSocket client that never replies to WS pings or daemon:ping
    const ws = new WebSocket(`ws://${host}:${port}/ws?token=${encodeURIComponent(token)}`);
    await new Promise((resolve) => ws.addEventListener("open", resolve, { once: true }));
    // Force lastExtActivityMs backward to simulate a frozen / half-open socket without Node auto-pong keeping it fresh
    daemon.lastExtActivityMs = Date.now() - 500;
    daemon.runHeartbeatTick();

    await new Promise((r) => setTimeout(r, 80));
    assert.equal(daemon.getStatus().extension.connected, false);
    try {
      ws.close();
    } catch {
    }
  } finally {
    await daemon.stop();
    fs.rmSync(tmpHome, { recursive: true, force: true });
  }
});

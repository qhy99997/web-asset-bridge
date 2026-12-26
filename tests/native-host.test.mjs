import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createNativeMessageReader, encodeNativeMessage } from "../src/native-host/framing.mjs";
import { handleNativeRequest } from "../src/native-host/handler.mjs";
import { buildNativeHostManifest, buildWindowsLauncherContent } from "../src/native-host/register.mjs";
import { EXTENSION_ID, NATIVE_HOST_NAME } from "../src/protocol/constants.mjs";

test("Native Messaging 4-byte LE framing handles split chunks and back-to-back messages", () => {
  const m1 = { type: "ping", seq: 1 };
  const m2 = { type: "bootstrap", text: "中文消息" };
  const combined = Buffer.concat([encodeNativeMessage(m1), encodeNativeMessage(m2)]);

  const received = [];
  const errors = [];
  const push = createNativeMessageReader(
    (msg) => received.push(msg),
    (err) => errors.push(err)
  );

  // Feed byte-by-byte / tiny chunks to test partial header and partial payload reassembly
  for (let i = 0; i < combined.length; i += 3) {
    push(combined.subarray(i, Math.min(i + 3, combined.length)));
  }

  assert.equal(errors.length, 0);
  assert.deepEqual(received, [m1, m2]);
});

test("handleNativeRequest returns config token and auto-starts daemon on bootstrap", async () => {
  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "wab-native-test-"));
  let daemonStarted = false;
  try {
    const pingRes = await handleNativeRequest({ type: "ping" }, { wabHome: tmpHome });
    assert.equal(pingRes.ok, true);
    assert.equal(pingRes.hostName, NATIVE_HOST_NAME);

    const bootRes = await handleNativeRequest(
      { type: "bootstrap", startDaemon: true },
      {
        wabHome: tmpHome,
        ensureDaemonRunning: async () => {
          daemonStarted = true;
          return { started: true, alreadyRunning: false, status: { pid: 4242 } };
        }
      }
    );
    assert.equal(daemonStarted, true);
    assert.equal(bootRes.ok, true);
    assert.equal(bootRes.host, "127.0.0.1");
    assert.equal(bootRes.extensionId, EXTENSION_ID);
    assert.ok(bootRes.token.length >= 32);
    assert.equal(bootRes.daemon.running, true);
    assert.equal(bootRes.daemon.pid, 4242);
  } finally {
    fs.rmSync(tmpHome, { recursive: true, force: true });
  }
});

test("buildNativeHostManifest pins allowed_origins strictly to EXTENSION_ID", () => {
  const manifest = buildNativeHostManifest("C:\\plugins\\web-asset-bridge\\bin\\wab-native-host.cmd");
  assert.equal(manifest.name, NATIVE_HOST_NAME);
  assert.equal(manifest.type, "stdio");
  assert.deepEqual(manifest.allowed_origins, [`chrome-extension://${EXTENSION_ID}/`]);

  const cmd = buildWindowsLauncherContent(process.execPath);
  assert.match(cmd, /wab-native-host\.mjs/);
  assert.match(cmd, /fnm\\aliases\\default\\node\.exe/);
});

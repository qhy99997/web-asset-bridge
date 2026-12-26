import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  buildFlowChannelCreateUrl,
  buildFlowMusicDownloadUrl,
  composeFlowMusicPrompt,
  computeNextIdleKeepaliveMs,
  EXTENSION_ID,
  EXTENSION_MANIFEST_KEY,
  FLOW_KEEPALIVE_MESSAGE,
  IDLE_KEEPALIVE_MAX_MINUTES,
  IDLE_KEEPALIVE_MIN_MINUTES,
  inspectAudioBytes,
  inspectImageBytes,
  parseBatchexecuteResponse,
  parseFlowChannelUrl,
  parseFlowMusicConversationState,
  refreshSapisidAuthorization,
  sanitizeCaptureEvent,
  sanitizeErrorDetails
} from "../src/protocol/index.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

test("manifest.json key deterministically maps to EXTENSION_ID", () => {
  const manifest = JSON.parse(
    fs.readFileSync(path.join(ROOT, "extension", "manifest.json"), "utf8")
  );
  assert.equal(manifest.key, EXTENSION_MANIFEST_KEY);
  const der = Buffer.from(manifest.key, "base64");
  const hex = crypto.createHash("sha256").update(der).digest("hex").slice(0, 32);
  const derivedId = Array.from(hex, (c) => String.fromCharCode(97 + parseInt(c, 16))).join("");
  assert.equal(derivedId, EXTENSION_ID);
});

test("manifest.json and plugin.json reference existing icons and scripts", () => {
  const extRoot = path.join(ROOT, "extension");
  const manifest = JSON.parse(fs.readFileSync(path.join(extRoot, "manifest.json"), "utf8"));
  const iconPaths = new Set([
    ...Object.values(manifest.icons ?? {}),
    ...Object.values(manifest.action?.default_icon ?? {})
  ]);
  assert.ok(iconPaths.size >= 3);
  for (const rel of iconPaths) {
    const full = path.join(extRoot, rel);
    assert.equal(fs.existsSync(full), true, `Missing icon: ${rel}`);
    const meta = inspectImageBytes(fs.readFileSync(full));
    assert.equal(meta?.mimeType, "image/png", `Invalid PNG icon: ${rel}`);
  }
  assert.equal(fs.existsSync(path.join(extRoot, manifest.background.service_worker)), true);
  assert.equal(fs.existsSync(path.join(extRoot, manifest.action.default_popup)), true);
  for (const cs of manifest.content_scripts ?? []) {
    for (const jsFile of cs.js ?? []) {
      assert.equal(fs.existsSync(path.join(extRoot, jsFile)), true, `Missing content script: ${jsFile}`);
    }
  }
  const pluginManifest = JSON.parse(fs.readFileSync(path.join(ROOT, "plugin.json"), "utf8"));
  assert.equal(fs.existsSync(path.join(ROOT, pluginManifest.logo)), true);
});

test("computeNextIdleKeepaliveMs returns randomized delay within configured range", () => {
  assert.equal(IDLE_KEEPALIVE_MIN_MINUTES, 55);
  assert.equal(IDLE_KEEPALIVE_MAX_MINUTES, 65);
  assert.equal(FLOW_KEEPALIVE_MESSAGE, "hi");
  assert.equal(computeNextIdleKeepaliveMs(IDLE_KEEPALIVE_MIN_MINUTES, IDLE_KEEPALIVE_MAX_MINUTES, () => 0), 55 * 60_000);
  assert.equal(computeNextIdleKeepaliveMs(IDLE_KEEPALIVE_MIN_MINUTES, IDLE_KEEPALIVE_MAX_MINUTES, () => 0.5), 60 * 60_000);
  assert.equal(computeNextIdleKeepaliveMs(IDLE_KEEPALIVE_MIN_MINUTES, IDLE_KEEPALIVE_MAX_MINUTES, () => 1), 65 * 60_000);
  assert.equal(computeNextIdleKeepaliveMs(15, 10, () => 0.8), 15 * 60_000);
});

test("extension/shared mirrors src/protocol without drift", () => {
  for (const name of ["constants", "errors", "ws", "image", "audio", "flow", "flowmusic", "sanitize"]) {
    const src = fs.readFileSync(path.join(ROOT, "src", "protocol", `${name}.mjs`), "utf8");
    const ext = fs.readFileSync(path.join(ROOT, "extension", "shared", `${name}.js`), "utf8");
    assert.equal(ext, src.replaceAll(/from "(\.\/[^"]+)\.mjs"/g, 'from "$1.js"'), `Mismatch in ${name}`);
  }
});

test("inspectImageBytes parses minimal PNG header", () => {
  const png = Buffer.alloc(24);
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(png, 0);
  png.writeUInt32BE(13, 8);
  png.write("IHDR", 12, "ascii");
  png.writeUInt32BE(1920, 16);
  png.writeUInt32BE(1080, 20);
  assert.deepEqual(inspectImageBytes(png), {
    mimeType: "image/png",
    ext: ".png",
    width: 1920,
    height: 1080
  });
});

test("inspectAudioBytes parses 48kHz stereo 16-bit WAV header and duration", () => {
  const dataBytes = 48000 * 2 * 2 * 2; // 2 seconds
  const wav = Buffer.alloc(44 + 8);
  wav.write("RIFF", 0, "ascii");
  wav.writeUInt32LE(36 + dataBytes, 4);
  wav.write("WAVE", 8, "ascii");
  wav.write("fmt ", 12, "ascii");
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20); // PCM
  wav.writeUInt16LE(2, 22); // stereo
  wav.writeUInt32LE(48000, 24);
  wav.writeUInt32LE(48000 * 4, 28); // byteRate
  wav.writeUInt16LE(4, 32);
  wav.writeUInt16LE(16, 34);
  wav.write("data", 36, "ascii");
  wav.writeUInt32LE(8, 40);
  const meta = inspectAudioBytes(wav);
  assert.equal(meta?.mimeType, "audio/wav");
  assert.equal(meta?.ext, ".wav");
  assert.equal(meta?.sampleRate, 48000);
  assert.equal(meta?.channels, 2);
  assert.equal(meta?.bitsPerSample, 16);
});

test("Flow WebChannel seed parsing and SAPISIDHASH refresh work cleanly", async () => {
  const url =
    "https://aisandbox-pa-webchannel.clients6.google.com/v1/flowCreationAgent/streamCreationAgentChat/channel?VER=8&CVER=22&%24httpHeaders=Authorization%3A%20SAPISIDHASH%201700000000_0123456789abcdef0123456789abcdef01234567%0D%0AX-Server-Token%3A%20secret_tok";
  const seed = parseFlowChannelUrl(url);
  assert.ok(seed);
  assert.equal(seed.httpHeaders["X-Server-Token"], "secret_tok");
  const createUrl = buildFlowChannelCreateUrl(seed, 41234, "abc1234567890");
  assert.ok(createUrl.includes("X-HTTP-Session-Id=gsessionid"));

  const refreshed = await refreshSapisidAuthorization({
    cookieHeader: "SAPISID=cookie_val_1; __Secure-1PAPISID=cookie_val_2",
    origin: "https://flow.google.com",
    nowSec: 1750000000
  });
  assert.equal(refreshed.refreshed, true);
  assert.match(refreshed.authorization, /^SAPISIDHASH 1750000000_[0-9a-f]{40} SAPISID1PHASH 1750000000_[0-9a-f]{40}$/);
});

test("batchexecute response parser extracts wrb.fr payload", () => {
  const raw = ")]}'\n\n45\n[[\"wrb.fr\",\"UpteDb\",\"[[\\\"proj-1\\\"]]\",null,null]]\n";
  const parsed = parseBatchexecuteResponse(raw);
  assert.equal(parsed.payloads.length, 1);
  assert.equal(parsed.payloads[0].rpcId, "UpteDb");
  assert.deepEqual(parsed.payloads[0].payload, [["proj-1"]]);
});

test("Flow Music prompt composer, conversation parser, and download URL builder work", () => {
  const prompt = composeFlowMusicPrompt("sfx", { prompt: "rain on roof", durationSec: 30 });
  assert.match(prompt, /\[Instrumental\]/);
  assert.match(prompt, /30 seconds/);

  const clipId = "11111111-2222-3333-4444-555555555555";
  const dlUrl = buildFlowMusicDownloadUrl(clipId, "wav");
  assert.equal(dlUrl, `https://www.flowmusic.app/__api/download/audio/${clipId}?format=wav`);

  const state = parseFlowMusicConversationState({
    messages: [
      {
        kind: "response",
        parts: [
          {
            part_kind: "tool-return",
            tool_name: "lyria__generate_song_async",
            content: JSON.stringify({ state: "running", task_id: "t1", clip_id: clipId })
          },
          {
            part_kind: "tool-return",
            tool_name: "synthetic__task_result",
            content: JSON.stringify({
              task_id: "t1",
              outcome: "success",
              result: { output: { clip_id: clipId } }
            })
          }
        ]
      }
    ]
  });
  assert.equal(state.status, "completed");
  assert.deepEqual(state.clipIds, [clipId]);
});

test("sanitization redacts secrets idempotently and strips forbidden error detail keys", () => {
  const event = sanitizeCaptureEvent({
    source: "fetch",
    site: "flow",
    method: "POST",
    url: "https://flow.google.com/api?token=supersecret1234567890&at=myxsrftoken",
    requestHeaders: {
      Authorization: "Bearer super_secret_token_value_1234567890",
      "X-Server-Token": "srv_tok_9876543210"
    }
  });
  assert.doesNotMatch(JSON.stringify(event), /supersecret1234567890|super_secret_token_value|srv_tok_9876543210|myxsrftoken/);

  const details = sanitizeErrorDetails({
    httpHeaders: { Authorization: "Bearer leak" },
    safeKey: "ok",
    token: "secret_token_value_abcdef"
  });
  assert.equal("httpHeaders" in details, false);
  assert.equal(details.safeKey, "ok");
  assert.match(details.token, /^\[REDACTED/);
});

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { getNumberFlag, getStringArrayFlag, parseCliArgs } from "../src/cli/args.mjs";
import { EXTENSION_ID } from "../src/protocol/constants.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const WAB_BIN = path.join(ROOT, "bin", "wab.mjs");

test("parseCliArgs parses repeatable --ref, flags, and numbers", () => {
  const parsed = parseCliArgs([
    "generate",
    "image",
    "--prompt",
    "sunset harbor",
    "--ref",
    "a.png",
    "--ref",
    "b.jpg",
    "--count",
    "2"
  ]);
  assert.deepEqual(parsed.positionals, ["generate", "image"]);
  assert.deepEqual(getStringArrayFlag(parsed.flags, "ref"), ["a.png", "b.jpg"]);
  assert.equal(getNumberFlag(parsed.flags, "count"), 2);
});

test("wab --help and wab doctor --no-auto-start execute cleanly with isolated WAB_HOME", () => {
  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "wab-cli-test-"));
  // Use an unlikely free port so test never collides with real daemon
  fs.writeFileSync(
    path.join(tmpHome, "config.json"),
    JSON.stringify({
      host: "127.0.0.1",
      port: 29871,
      token: "a".repeat(64),
      maxConcurrency: 2,
      defaultOutDir: path.join(tmpHome, "outputs"),
      defaultTimeoutSec: 180
    })
  );

  try {
    const helpOut = execFileSync(process.execPath, [WAB_BIN, "--help"], {
      encoding: "utf8",
      env: { ...process.env, WAB_HOME: tmpHome }
    });
    const helpJson = JSON.parse(helpOut);
    assert.equal(helpJson.ok, true);
    assert.equal(helpJson.extensionId, EXTENSION_ID);
    assert.ok(helpJson.commands.some((c) => c.startsWith("wab repair")));

    let doctorExitCode = 0;
    let doctorOut = "";
    try {
      doctorOut = execFileSync(process.execPath, [WAB_BIN, "doctor", "--no-auto-start"], {
        encoding: "utf8",
        env: { ...process.env, WAB_HOME: tmpHome }
      });
    } catch (err) {
      doctorExitCode = err.status;
      doctorOut = err.stdout;
    }
    assert.equal(doctorExitCode, 1);
    const doctorJson = JSON.parse(doctorOut);
    assert.equal(doctorJson.ok, false);
    assert.ok(doctorJson.checks.some((c) => c.name === "daemon" && c.ok === false));
  } finally {
    fs.rmSync(tmpHome, { recursive: true, force: true });
  }
});

test("all plugin JS/MJS files pass Node syntax verification", () => {
  const dirs = [
    path.join(ROOT, "bin"),
    path.join(ROOT, "src"),
    path.join(ROOT, "extension")
  ];
  const files = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith(".mjs") || entry.name.endsWith(".js")) files.push(full);
    }
  };
  for (const d of dirs) walk(d);
  assert.ok(files.length >= 25, `Expected at least 25 JS/MJS files, found ${files.length}`);
  for (const file of files) {
    execFileSync(process.execPath, ["--check", file], { stdio: "pipe" });
  }
});

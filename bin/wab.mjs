#!/usr/bin/env node
import { WabError } from "../src/protocol/errors.mjs";
import { runCli } from "../src/cli/index.mjs";

runCli(process.argv.slice(2))
  .then((exitCode) => {
    process.exit(exitCode);
  })
  .catch((err) => {
    const wabErr = WabError.fromUnknown(err);
    process.stdout.write(JSON.stringify({ ok: false, error: wabErr.toPayload() }, null, 2) + "\n");
    process.exit(1);
  });

#!/usr/bin/env node
import { runDaemonMain } from "../src/daemon/main.mjs";

runDaemonMain().catch((err) => {
  console.error(err instanceof Error ? err.stack ?? err.message : String(err));
  process.exit(1);
});

import fs from "node:fs";
import path from "node:path";

const MAX_LOG_BYTES = 5 * 1024 * 1024;

export class DaemonLogger {
  constructor(logFilePath) {
    this.logFilePath = logFilePath;
    fs.mkdirSync(path.dirname(logFilePath), { recursive: true });
  }

  rotateIfNeeded() {
    try {
      const stat = fs.statSync(this.logFilePath);
      if (stat.size >= MAX_LOG_BYTES) {
        const backup = `${this.logFilePath}.1`;
        try {
          fs.unlinkSync(backup);
        } catch {
        }
        fs.renameSync(this.logFilePath, backup);
      }
    } catch {
    }
  }

  log(level, msg, meta) {
    const entry = {
      ts: new Date().toISOString(),
      level,
      msg,
      ...(meta ?? {})
    };
    try {
      this.rotateIfNeeded();
      fs.appendFileSync(this.logFilePath, JSON.stringify(entry) + "\n", "utf8");
    } catch {
    }
  }

  debug(msg, meta) {
    this.log("debug", msg, meta);
  }

  info(msg, meta) {
    this.log("info", msg, meta);
  }

  warn(msg, meta) {
    this.log("warn", msg, meta);
  }

  error(msg, meta) {
    this.log("error", msg, meta);
  }
}

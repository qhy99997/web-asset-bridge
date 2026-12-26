import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { sanitizeCaptureEvent } from "../protocol/sanitize.mjs";

const INDEX_FILENAME = "index.json";
const MAX_STORED_CAPTURES = 500;

export class CaptureStore {
  constructor(capturesDir) {
    this.capturesDir = capturesDir;
    this.indexPath = path.join(capturesDir, INDEX_FILENAME);
    this.index = [];
    fs.mkdirSync(this.capturesDir, { recursive: true });
    this.loadIndex();
  }

  loadIndex() {
    if (!fs.existsSync(this.indexPath)) {
      this.index = [];
      return;
    }
    try {
      const parsed = JSON.parse(fs.readFileSync(this.indexPath, "utf8"));
      if (Array.isArray(parsed)) {
        this.index = parsed.filter(
          (item) =>
            typeof item === "object" &&
            item !== null &&
            typeof item.id === "string" &&
            typeof item.file === "string"
        );
      } else {
        this.index = [];
      }
    } catch {
      this.index = [];
    }
  }

  persistIndex() {
    fs.mkdirSync(this.capturesDir, { recursive: true });
    fs.writeFileSync(this.indexPath, JSON.stringify(this.index, null, 2) + "\n", "utf8");
  }

  add(rawEvent) {
    const id = `cap_${Date.now()}_${crypto.randomBytes(4).toString("hex")}`;
    const sanitized = sanitizeCaptureEvent({
      ...rawEvent,
      id,
      recordedAt: rawEvent.recordedAt || new Date().toISOString()
    });
    const file = `${id}.json`;
    const filePath = path.join(this.capturesDir, file);
    fs.mkdirSync(this.capturesDir, { recursive: true });
    fs.writeFileSync(filePath, JSON.stringify(sanitized, null, 2) + "\n", "utf8");

    const entry = {
      id,
      recordedAt: sanitized.recordedAt,
      savedAt: new Date().toISOString(),
      site: sanitized.site,
      source: sanitized.source,
      method: sanitized.method,
      url: sanitized.url,
      path: sanitized.path,
      ...(sanitized.status !== undefined ? { status: sanitized.status } : {}),
      file
    };
    this.index.unshift(entry);
    while (this.index.length > MAX_STORED_CAPTURES) {
      const removed = this.index.pop();
      if (removed) {
        try {
          fs.unlinkSync(path.join(this.capturesDir, removed.file));
        } catch {
        }
      }
    }
    this.persistIndex();
    return { entry, event: sanitized };
  }

  list(limit) {
    if (limit !== undefined && Number.isFinite(limit) && limit > 0) {
      return this.index.slice(0, Math.floor(limit));
    }
    return [...this.index];
  }

  count() {
    return this.index.length;
  }

  get(id) {
    const entry = this.index.find((e) => e.id === id);
    if (!entry) return null;
    const filePath = path.join(this.capturesDir, entry.file);
    if (!fs.existsSync(filePath)) return null;
    try {
      return JSON.parse(fs.readFileSync(filePath, "utf8"));
    } catch {
      return null;
    }
  }

  getLatest() {
    const latest = this.index[0];
    return latest ? this.get(latest.id) : null;
  }

  clear() {
    const deleted = this.index.length;
    for (const entry of this.index) {
      try {
        fs.unlinkSync(path.join(this.capturesDir, entry.file));
      } catch {
      }
    }
    this.index = [];
    this.persistIndex();
    return deleted;
  }
}

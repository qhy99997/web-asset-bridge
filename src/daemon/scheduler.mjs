import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { inspectAudioBytes } from "../protocol/audio.mjs";
import {
  createErrorPayload,
  ErrorCode,
  isNonRetryableErrorCode,
  WabError
} from "../protocol/errors.mjs";
import {
  FLOW_ASPECT_RATIO_ENUM,
  normalizeFlowProjectId,
  normalizeImageResolution,
  resolveFlowAspectRatioEnum
} from "../protocol/flow.mjs";
import {
  FLOWMUSIC_DEFAULT_FORMAT,
  FLOWMUSIC_MAX_COUNT,
  normalizeFlowMusicAudioFormat,
  normalizeFlowMusicConversationId
} from "../protocol/flowmusic.mjs";
import { getMimeForExtension, inspectImageBytes } from "../protocol/image.mjs";
import { sanitizeErrorDetails, sanitizeErrorText } from "../protocol/sanitize.mjs";

const MAX_ARTIFACT_INDEX = 32;
const KNOWN_MEDIA_EXTENSIONS = new Set([
  ".wav",
  ".m4a",
  ".mp3",
  ".ogg",
  ".flac",
  ".png",
  ".jpg",
  ".jpeg",
  ".webp",
  ".gif"
]);

function isTerminalStatus(status) {
  return status === "completed" || status === "failed" || status === "cancelled";
}

function sanitizeErrorPayload(error) {
  return {
    ...error,
    message: sanitizeErrorText(error.message),
    ...(error.userAction !== undefined ? { userAction: sanitizeErrorText(error.userAction) } : {}),
    ...(error.details !== undefined ? { details: sanitizeErrorDetails(error.details) } : {})
  };
}

function formatDateFolder(date) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export class JobScheduler {
  constructor(options) {
    this.maxConcurrency = Math.max(1, Math.min(3, Math.floor(options.maxConcurrency)));
    this.defaultOutDir = options.defaultOutDir;
    this.defaultTimeoutSec = options.defaultTimeoutSec;
    const envCooldown = Number(process.env.WAB_RATE_LIMIT_COOLDOWN_MS);
    this.rateLimitCooldownMs =
      options.rateLimitCooldownMs ??
      (Number.isFinite(envCooldown) && envCooldown > 0 ? envCooldown : 15e3);
    this.maxRateLimitRetries = options.maxRateLimitRetries ?? 2;
    this.logger = options.logger;
    this.callbacks = options.callbacks;
    this.jobs = new Map();
    this.jobOrder = [];
    this.queuesBySite = new Map();
    this.runningBySite = new Map();
    this.cooldownBySite = new Map();
  }

  createJob(req) {
    if (!req || typeof req !== "object" || Array.isArray(req)) {
      throw new WabError(
        createErrorPayload(ErrorCode.INVALID_ARGS, "Job request body must be a JSON object.")
      );
    }
    if (req.kind !== "image" && req.kind !== "sfx" && req.kind !== "music") {
      throw new WabError(
        createErrorPayload(
          ErrorCode.INVALID_ARGS,
          `Unsupported asset kind "${String(req.kind)}". Expected "image", "sfx", or "music".`
        )
      );
    }
    if (req.site !== undefined && (typeof req.site !== "string" || req.site.trim().length === 0)) {
      throw new WabError(createErrorPayload(ErrorCode.INVALID_ARGS, "site must be a non-empty string."));
    }
    const defaultSite = req.kind === "image" ? "flow" : "flowmusic";
    const site = (req.site ?? defaultSite).trim();
    if (!this.callbacks.isSiteSupported(site)) {
      throw new WabError(
        createErrorPayload(ErrorCode.SITE_NOT_SUPPORTED, `Site "${site}" is not supported.`, {
          userAction: 'Use a supported site such as "flow" (image) or "flowmusic" (music/sfx).'
        })
      );
    }
    const kindSupported = this.callbacks.isSiteKindSupported
      ? this.callbacks.isSiteKindSupported(site, req.kind)
      : site === "flow"
        ? req.kind === "image"
        : site === "flowmusic"
          ? req.kind === "music" || req.kind === "sfx"
          : true;
    if (!kindSupported) {
      throw new WabError(
        createErrorPayload(
          ErrorCode.SITE_NOT_SUPPORTED,
          `Site "${site}" does not support asset kind "${req.kind}".`,
          {
            userAction:
              req.kind === "image"
                ? "Use --site flow for image generation."
                : "Use --site flowmusic for music and sfx generation."
          }
        )
      );
    }
    if (!req.input || typeof req.input !== "object" || Array.isArray(req.input)) {
      throw new WabError(createErrorPayload(ErrorCode.INVALID_ARGS, "input must be a JSON object."));
    }
    const rawInput = req.input;
    if (typeof rawInput.prompt !== "string" || rawInput.prompt.trim().length === 0) {
      throw new WabError(
        createErrorPayload(ErrorCode.INVALID_ARGS, "input.prompt must be a non-empty string.")
      );
    }

    const trimmedPrompt = rawInput.prompt.trim();
    let normalizedInput;
    const storedRefs = [];
    let count = 1;
    let resolution;

    if (req.kind === "image") {
      count = rawInput.count ?? 1;
      if (!Number.isInteger(count) || count < 1 || count > 8) {
        throw new WabError(
          createErrorPayload(ErrorCode.INVALID_ARGS, "input.count must be an integer between 1 and 8.")
        );
      }
      let aspectRatio;
      if (rawInput.aspectRatio !== undefined) {
        if (typeof rawInput.aspectRatio !== "string") {
          throw new WabError(createErrorPayload(ErrorCode.INVALID_ARGS, "input.aspectRatio must be a string."));
        }
        const trimmedAspect = rawInput.aspectRatio.trim();
        if (trimmedAspect.length === 0) {
          throw new WabError(
            createErrorPayload(
              ErrorCode.INVALID_ARGS,
              site === "flow"
                ? `Unsupported Flow aspect ratio "". Supported values: ${Object.keys(FLOW_ASPECT_RATIO_ENUM).join(", ")}.`
                : "input.aspectRatio must be a non-empty string.",
              site === "flow"
                ? { details: { aspectRatio: rawInput.aspectRatio, supported: Object.keys(FLOW_ASPECT_RATIO_ENUM) } }
                : undefined
            )
          );
        }
        if (site === "flow" && resolveFlowAspectRatioEnum(trimmedAspect) === null) {
          throw new WabError(
            createErrorPayload(
              ErrorCode.INVALID_ARGS,
              `Unsupported Flow aspect ratio "${trimmedAspect}". Supported values: ${Object.keys(FLOW_ASPECT_RATIO_ENUM).join(", ")}.`,
              { details: { aspectRatio: trimmedAspect, supported: Object.keys(FLOW_ASPECT_RATIO_ENUM) } }
            )
          );
        }
        aspectRatio = trimmedAspect;
      }
      let projectId;
      if (rawInput.projectId !== undefined) {
        try {
          projectId = normalizeFlowProjectId(rawInput.projectId);
        } catch (err) {
          throw new WabError(
            createErrorPayload(
              ErrorCode.INVALID_ARGS,
              err instanceof Error ? err.message : "input.projectId must be a valid UUID string."
            )
          );
        }
      }
      if (rawInput.resolution !== undefined) {
        try {
          resolution = normalizeImageResolution(rawInput.resolution);
        } catch (err) {
          throw new WabError(
            createErrorPayload(
              ErrorCode.INVALID_ARGS,
              err instanceof Error ? err.message : "input.resolution must be one of 1k, 2k, 4k, 8k."
            )
          );
        }
      }
      const resolvedRefPaths = [];
      if (rawInput.refs !== undefined) {
        if (!Array.isArray(rawInput.refs)) {
          throw new WabError(
            createErrorPayload(ErrorCode.INVALID_ARGS, "input.refs must be an array of file paths.")
          );
        }
        for (let i = 0; i < rawInput.refs.length; i++) {
          const rawRef = rawInput.refs[i];
          if (typeof rawRef !== "string" || rawRef.trim().length === 0) {
            throw new WabError(
              createErrorPayload(ErrorCode.INVALID_ARGS, `Reference path at index ${i} is invalid.`)
            );
          }
          const absPath = path.resolve(rawRef.trim());
          if (!fs.existsSync(absPath)) {
            throw new WabError(
              createErrorPayload(ErrorCode.INVALID_ARGS, `Reference file does not exist: ${absPath}`, {
                userAction: "Check the --ref file path and try again."
              })
            );
          }
          const stat = fs.statSync(absPath);
          if (!stat.isFile()) {
            throw new WabError(
              createErrorPayload(ErrorCode.INVALID_ARGS, `Reference path is not a regular file: ${absPath}`)
            );
          }
          const headerBuf = Buffer.alloc(Math.min(stat.size, 64));
          const fd = fs.openSync(absPath, "r");
          try {
            fs.readSync(fd, headerBuf, 0, headerBuf.length, 0);
          } finally {
            fs.closeSync(fd);
          }
          const detected = inspectImageBytes(headerBuf);
          const mimeType = detected?.mimeType ?? getMimeForExtension(path.extname(absPath));
          storedRefs.push({
            index: i,
            absPath,
            filename: path.basename(absPath),
            mimeType,
            bytes: stat.size
          });
          resolvedRefPaths.push(absPath);
        }
      }
      normalizedInput = {
        prompt: trimmedPrompt,
        ...(resolvedRefPaths.length > 0 ? { refs: resolvedRefPaths } : {}),
        ...(aspectRatio ? { aspectRatio } : {}),
        ...(resolution ? { resolution } : {}),
        count,
        ...(projectId ? { projectId } : {})
      };
    } else {
      const hasRefs = Array.isArray(rawInput.refs) ? rawInput.refs.length > 0 : rawInput.refs !== undefined;
      if (hasRefs) {
        throw new WabError(
          createErrorPayload(ErrorCode.INVALID_ARGS, `input.refs is not supported for "${req.kind}" audio jobs.`)
        );
      }
      if (rawInput.aspectRatio !== undefined || rawInput.resolution !== undefined || rawInput.projectId !== undefined) {
        throw new WabError(
          createErrorPayload(
            ErrorCode.INVALID_ARGS,
            `Image-only fields (aspectRatio, resolution, projectId) are not supported for "${req.kind}" audio jobs.`
          )
        );
      }
      count = rawInput.count ?? 1;
      if (!Number.isInteger(count) || count < 1 || count > FLOWMUSIC_MAX_COUNT) {
        throw new WabError(
          createErrorPayload(
            ErrorCode.INVALID_ARGS,
            `input.count must be an integer between 1 and ${FLOWMUSIC_MAX_COUNT} for audio jobs.`
          )
        );
      }
      let instrumental;
      if (rawInput.instrumental !== undefined) {
        if (typeof rawInput.instrumental !== "boolean") {
          throw new WabError(
            createErrorPayload(ErrorCode.INVALID_ARGS, "input.instrumental must be a boolean.")
          );
        }
        instrumental = rawInput.instrumental;
      }
      let lyrics;
      if (rawInput.lyrics !== undefined) {
        if (typeof rawInput.lyrics !== "string") {
          throw new WabError(createErrorPayload(ErrorCode.INVALID_ARGS, "input.lyrics must be a string."));
        }
        const trimmedLyrics = rawInput.lyrics.trim();
        if (trimmedLyrics.length > 0) lyrics = trimmedLyrics;
      }
      if (req.kind === "sfx" && lyrics) {
        throw new WabError(
          createErrorPayload(ErrorCode.INVALID_ARGS, 'input.lyrics is not supported for "sfx" jobs.', {
            userAction: 'Use kind "music" when supplying lyrics, or remove --lyrics for sfx.'
          })
        );
      }
      if (lyrics && instrumental === true) {
        throw new WabError(
          createErrorPayload(
            ErrorCode.INVALID_ARGS,
            "input.instrumental cannot be true when input.lyrics is provided.",
            { userAction: "Remove either --instrumental or --lyrics and try again." }
          )
        );
      }
      if (req.kind === "sfx" && instrumental === undefined && !lyrics) instrumental = true;
      let durationSec;
      if (rawInput.durationSec !== undefined) {
        if (
          typeof rawInput.durationSec !== "number" ||
          !Number.isFinite(rawInput.durationSec) ||
          rawInput.durationSec < 3 ||
          rawInput.durationSec > 300
        ) {
          throw new WabError(
            createErrorPayload(
              ErrorCode.INVALID_ARGS,
              "input.durationSec must be a finite number between 3 and 300."
            )
          );
        }
        durationSec = rawInput.durationSec;
      }
      let format = FLOWMUSIC_DEFAULT_FORMAT;
      if (rawInput.format !== undefined) {
        try {
          format = normalizeFlowMusicAudioFormat(rawInput.format);
        } catch (err) {
          throw new WabError(
            createErrorPayload(
              ErrorCode.INVALID_ARGS,
              err instanceof Error ? err.message : 'input.format must be "wav" or "m4a".'
            )
          );
        }
      }
      let conversationId;
      if (rawInput.conversationId !== undefined) {
        try {
          conversationId = normalizeFlowMusicConversationId(rawInput.conversationId);
        } catch (err) {
          throw new WabError(
            createErrorPayload(
              ErrorCode.INVALID_ARGS,
              err instanceof Error ? err.message : "input.conversationId must be a valid UUID string."
            )
          );
        }
      }
      if (rawInput.seed !== undefined) {
        throw new WabError(
          createErrorPayload(ErrorCode.INVALID_ARGS, `input.seed is not supported for "${req.kind}" audio jobs.`)
        );
      }
      normalizedInput = {
        prompt: trimmedPrompt,
        ...(instrumental !== undefined ? { instrumental } : {}),
        ...(lyrics ? { lyrics } : {}),
        ...(durationSec !== undefined ? { durationSec } : {}),
        format,
        count,
        ...(conversationId ? { conversationId } : {})
      };
    }

    const timeoutSec =
      req.timeoutSec !== undefined ? Math.floor(Number(req.timeoutSec)) : this.defaultTimeoutSec;
    if (!Number.isFinite(timeoutSec) || timeoutSec < 1 || timeoutSec > 1800) {
      throw new WabError(
        createErrorPayload(ErrorCode.INVALID_ARGS, "timeoutSec must be between 1 and 1800.")
      );
    }

    const out = typeof req.out === "string" && req.out.trim().length > 0 ? path.resolve(req.out.trim()) : undefined;
    const jobId = `job_${Date.now()}_${crypto.randomBytes(4).toString("hex")}`;
    const createdAt = new Date().toISOString();
    const record = {
      id: jobId,
      site,
      kind: req.kind,
      status: "queued",
      input: normalizedInput,
      ...(out ? { out } : {}),
      timeoutSec,
      createdAt,
      artifacts: [],
      ...(storedRefs.length > 0
        ? {
            refFiles: storedRefs.map(({ index, filename, mimeType, bytes }) => ({
              index,
              filename,
              mimeType,
              bytes
            }))
          }
        : {}),
      attempts: 0
    };

    const internal = {
      record,
      refs: storedRefs,
      rateLimitRetries: 0,
      waiters: new Set()
    };
    this.jobs.set(jobId, internal);
    this.jobOrder.unshift(jobId);

    internal.timeoutTimer = setTimeout(() => {
      this.handleJobTimeout(jobId);
    }, timeoutSec * 1e3);
    internal.timeoutTimer.unref?.();

    const siteQueue = this.queuesBySite.get(site) ?? [];
    siteQueue.push(jobId);
    this.queuesBySite.set(site, siteQueue);

    this.logger.info("job_queued", {
      jobId,
      site,
      kind: req.kind,
      count,
      refCount: storedRefs.length,
      ...(resolution ? { resolution } : {})
    });
    this.pump(site);
    return this.cloneRecord(internal.record);
  }

  getJob(jobId) {
    const internal = this.jobs.get(jobId);
    return internal ? this.cloneRecord(internal.record) : null;
  }

  listJobs() {
    return this.jobOrder
      .map((id) => this.jobs.get(id))
      .filter((item) => item !== undefined)
      .map((item) => this.cloneRecord(item.record));
  }

  getActiveJobsSummary() {
    const active = [];
    for (const id of this.jobOrder) {
      const internal = this.jobs.get(id);
      if (!internal) continue;
      if (internal.record.status === "running" || internal.record.status === "queued") {
        active.push({
          id: internal.record.id,
          site: internal.record.site,
          kind: internal.record.kind,
          status: internal.record.status,
          progress: internal.record.progress ?? null
        });
      }
      if (active.length >= 5) break;
    }
    return active;
  }

  async waitForJob(jobId, timeoutMs) {
    const internal = this.jobs.get(jobId);
    if (!internal) return null;
    if (isTerminalStatus(internal.record.status)) return this.cloneRecord(internal.record);
    const clampedTimeout = Math.max(100, Math.min(timeoutMs, 3e5));
    await new Promise((resolve) => {
      let settled = false;
      const onDone = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        internal.waiters.delete(onDone);
        resolve();
      };
      const timer = setTimeout(onDone, clampedTimeout);
      timer.unref?.();
      internal.waiters.add(onDone);
    });
    return this.cloneRecord(internal.record);
  }

  cancelJob(jobId, reason = "Cancelled by user") {
    const internal = this.jobs.get(jobId);
    if (!internal) return null;
    if (isTerminalStatus(internal.record.status)) return this.cloneRecord(internal.record);
    const wasRunning = internal.record.status === "running";
    const site = internal.record.site;
    const queue = this.queuesBySite.get(site);
    if (queue) {
      const idx = queue.indexOf(jobId);
      if (idx !== -1) queue.splice(idx, 1);
    }
    if (wasRunning) {
      this.runningBySite.get(site)?.delete(jobId);
      this.callbacks.cancelJobOnExtension(jobId, reason);
    }
    this.finalizeJob(internal, "cancelled", {
      error: createErrorPayload(ErrorCode.INTERNAL_ERROR, reason, { retryable: false })
    });
    this.logger.info("job_cancelled", { jobId, site, wasRunning, reason });
    this.pump(site);
    return this.cloneRecord(internal.record);
  }

  getRefFile(jobId, index) {
    const internal = this.jobs.get(jobId);
    if (!internal || !Number.isInteger(index) || index < 0 || index >= internal.refs.length) {
      return null;
    }
    return internal.refs[index] ?? null;
  }

  saveArtifact(jobId, rawBytes, requestedIndex) {
    const internal = this.jobs.get(jobId);
    if (!internal) {
      throw new WabError(createErrorPayload(ErrorCode.INVALID_ARGS, `Job not found: ${jobId}`));
    }
    if (internal.record.status !== "running") {
      throw new WabError(
        createErrorPayload(
          ErrorCode.INVALID_ARGS,
          `Job ${jobId} is not running (current status: ${internal.record.status}).`
        )
      );
    }
    if (
      requestedIndex !== undefined &&
      (!Number.isInteger(requestedIndex) || requestedIndex < 0 || requestedIndex >= MAX_ARTIFACT_INDEX)
    ) {
      throw new WabError(
        createErrorPayload(
          ErrorCode.INVALID_ARGS,
          `Artifact index must be an integer between 0 and ${MAX_ARTIFACT_INDEX - 1}.`
        )
      );
    }
    const index = requestedIndex !== undefined ? requestedIndex : internal.record.artifacts.length;
    if (index >= MAX_ARTIFACT_INDEX) {
      throw new WabError(
        createErrorPayload(
          ErrorCode.INVALID_ARGS,
          `Artifact count exceeds maximum limit of ${MAX_ARTIFACT_INDEX}.`
        )
      );
    }

    const isAudio = internal.record.kind === "music" || internal.record.kind === "sfx";
    const sha256 = crypto.createHash("sha256").update(rawBytes).digest("hex");
    let info;

    if (isAudio) {
      const audioMeta = inspectAudioBytes(rawBytes);
      if (!audioMeta) {
        throw new WabError(
          createErrorPayload(
            ErrorCode.INVALID_ARGS,
            "Uploaded artifact is not a recognized WAV, M4A, MP3, OGG, or FLAC audio file."
          )
        );
      }
      if (internal.record.site === "flowmusic") {
        const requestedFormat = internal.record.input.format ?? FLOWMUSIC_DEFAULT_FORMAT;
        const expectedExt = `.${requestedFormat}`;
        if (audioMeta.ext !== expectedExt) {
          throw new WabError(
            createErrorPayload(
              ErrorCode.PROTOCOL_CHANGED,
              `Uploaded Flow Music audio format mismatch: expected ${expectedExt} (${requestedFormat}), got ${audioMeta.ext}.`
            )
          );
        }
      }
      const targetPath = this.resolveArtifactPath(internal.record, index, audioMeta.ext);
      fs.mkdirSync(path.dirname(targetPath), { recursive: true });
      fs.writeFileSync(targetPath, rawBytes);
      info = {
        index,
        path: path.resolve(targetPath),
        mimeType: audioMeta.mimeType,
        bytes: rawBytes.byteLength,
        ...(audioMeta.durationSec !== undefined ? { durationSec: audioMeta.durationSec } : {}),
        ...(audioMeta.sampleRate !== undefined ? { sampleRate: audioMeta.sampleRate } : {}),
        ...(audioMeta.channels !== undefined ? { channels: audioMeta.channels } : {}),
        ...(audioMeta.bitsPerSample !== undefined ? { bitsPerSample: audioMeta.bitsPerSample } : {}),
        sha256
      };
    } else {
      const imageMeta = inspectImageBytes(rawBytes);
      if (!imageMeta) {
        throw new WabError(
          createErrorPayload(
            ErrorCode.INVALID_ARGS,
            "Uploaded artifact is not a recognized PNG, JPEG, WebP, or GIF image."
          )
        );
      }
      const targetPath = this.resolveArtifactPath(internal.record, index, imageMeta.ext);
      fs.mkdirSync(path.dirname(targetPath), { recursive: true });
      fs.writeFileSync(targetPath, rawBytes);
      info = {
        index,
        path: path.resolve(targetPath),
        mimeType: imageMeta.mimeType,
        bytes: rawBytes.byteLength,
        width: imageMeta.width,
        height: imageMeta.height,
        sha256
      };
    }

    const existingIdx = internal.record.artifacts.findIndex((a) => a.index === index);
    if (existingIdx >= 0) internal.record.artifacts[existingIdx] = info;
    else {
      internal.record.artifacts.push(info);
      internal.record.artifacts.sort((a, b) => a.index - b.index);
    }

    this.logger.info("artifact_saved", {
      jobId,
      index,
      path: info.path,
      mimeType: info.mimeType,
      bytes: info.bytes
    });
    return info;
  }

  resolveArtifactPath(record, index, detectedExt) {
    const expectedCount = record.input.count ?? 1;
    const seq = String(index + 1).padStart(2, "0");
    if (!record.out) {
      const dateDir = formatDateFolder(new Date(record.createdAt));
      return path.join(this.defaultOutDir, dateDir, record.id, `${seq}${detectedExt}`);
    }
    const rawOut = record.out;
    let isDirectory = rawOut.endsWith("/") || rawOut.endsWith("\\");
    if (!isDirectory && fs.existsSync(rawOut)) {
      try {
        isDirectory = fs.statSync(rawOut).isDirectory();
      } catch {
        isDirectory = false;
      }
    }
    const parsedExt = path.extname(rawOut);
    if (!isDirectory && parsedExt === "") isDirectory = true;
    if (isDirectory) return path.join(rawOut, `${record.id}-${seq}${detectedExt}`);
    const hasKnownMediaExt = KNOWN_MEDIA_EXTENSIONS.has(parsedExt.toLowerCase());
    if (expectedCount > 1 || index > 0) {
      const dir = path.dirname(rawOut);
      const base = hasKnownMediaExt ? path.basename(rawOut, parsedExt) : path.basename(rawOut);
      return path.join(dir, `${base}-${seq}${detectedExt}`);
    }
    if ((record.kind === "music" || record.kind === "sfx") && parsedExt.toLowerCase() !== detectedExt.toLowerCase()) {
      if (hasKnownMediaExt) {
        return path.join(path.dirname(rawOut), `${path.basename(rawOut, parsedExt)}${detectedExt}`);
      }
      return `${rawOut}${detectedExt}`;
    }
    return rawOut;
  }

  onJobProgress(msg) {
    const internal = this.jobs.get(msg.jobId);
    if (!internal || internal.record.status !== "running") return;
    internal.record.progress = {
      stage: msg.stage,
      ...(msg.message ? { message: msg.message } : {}),
      ...(msg.completedCount !== undefined ? { completedCount: msg.completedCount } : {}),
      ...(msg.totalCount !== undefined ? { totalCount: msg.totalCount } : {}),
      updatedAt: new Date().toISOString()
    };
  }

  onJobComplete(msg) {
    const internal = this.jobs.get(msg.jobId);
    if (!internal || internal.record.status !== "running") return;
    const site = internal.record.site;
    this.runningBySite.get(site)?.delete(msg.jobId);
    const savedCount = internal.record.artifacts.length;
    const reportedCount =
      typeof msg.artifactCount === "number" && Number.isFinite(msg.artifactCount)
        ? Math.floor(msg.artifactCount)
        : 0;
    if (savedCount === 0 || savedCount < reportedCount) {
      const errPayload = createErrorPayload(
        ErrorCode.PROTOCOL_CHANGED,
        savedCount === 0
          ? `Job completed with 0 saved artifacts (reported=${reportedCount}).`
          : `Job reported ${reportedCount} artifacts, but only ${savedCount} were saved.`,
        { retryable: false, details: { savedCount, reportedCount } }
      );
      this.finalizeJob(internal, "failed", { error: errPayload });
      this.pump(site);
      return;
    }
    const cooldown = this.cooldownBySite.get(site);
    if (cooldown && cooldown.until <= Date.now()) cooldown.streak = 0;
    if (
      msg.metadata &&
      typeof msg.metadata === "object" &&
      !Array.isArray(msg.metadata) &&
      Object.keys(msg.metadata).length > 0
    ) {
      const sanitizedMeta = sanitizeErrorDetails(msg.metadata);
      if (
        sanitizedMeta &&
        typeof sanitizedMeta === "object" &&
        !Array.isArray(sanitizedMeta) &&
        Object.keys(sanitizedMeta).length > 0
      ) {
        internal.record.metadata = structuredClone(sanitizedMeta);
      }
    }
    this.finalizeJob(internal, "completed");
    this.logger.info("job_completed", {
      jobId: msg.jobId,
      site,
      artifactCount: savedCount,
      durationMs: internal.record.durationMs
    });
    this.pump(site);
  }

  onJobFailed(msg) {
    const internal = this.jobs.get(msg.jobId);
    if (!internal || internal.record.status !== "running") return;
    const site = internal.record.site;
    this.runningBySite.get(site)?.delete(msg.jobId);
    const errPayload = sanitizeErrorPayload(msg.error);
    if (isNonRetryableErrorCode(errPayload.code)) {
      this.finalizeJob(internal, "failed", { error: errPayload });
      this.logger.warn("job_failed_non_retryable", {
        jobId: msg.jobId,
        site,
        code: errPayload.code,
        message: errPayload.message
      });
      this.pump(site);
      return;
    }
    if (errPayload.code === ErrorCode.RATE_LIMITED && errPayload.retryable !== false) {
      const cooldownUntil = this.triggerSiteCooldown(site, msg.retryAfterMs);
      if (internal.rateLimitRetries < this.maxRateLimitRetries) {
        internal.rateLimitRetries += 1;
        internal.record.status = "queued";
        internal.record.progress = {
          stage: "rate_limited_backoff",
          message: `Site rate limited; cooling down until ${new Date(cooldownUntil).toISOString()}`,
          updatedAt: new Date().toISOString()
        };
        const queue = this.queuesBySite.get(site) ?? [];
        queue.unshift(msg.jobId);
        this.queuesBySite.set(site, queue);
        return;
      }
    }
    this.finalizeJob(internal, "failed", { error: errPayload });
    this.logger.warn("job_failed", {
      jobId: msg.jobId,
      site,
      code: errPayload.code,
      message: errPayload.message
    });
    this.pump(site);
  }

  triggerSiteCooldown(site, retryAfterMs) {
    const existing = this.cooldownBySite.get(site) ?? { until: 0, streak: 0 };
    if (existing.timer) {
      clearTimeout(existing.timer);
      existing.timer = undefined;
    }
    existing.streak += 1;
    const baseDelay =
      retryAfterMs !== undefined && Number.isFinite(retryAfterMs) && retryAfterMs > 0
        ? Math.floor(retryAfterMs)
        : Math.min(6e4, this.rateLimitCooldownMs * Math.pow(2, existing.streak - 1));
    const until = Date.now() + baseDelay;
    existing.until = Math.max(existing.until, until);
    existing.timer = setTimeout(() => {
      existing.timer = undefined;
      this.pump(site);
    }, Math.max(10, existing.until - Date.now()));
    existing.timer.unref?.();
    this.cooldownBySite.set(site, existing);
    return existing.until;
  }

  getSiteCooldownUntil(site) {
    const state = this.cooldownBySite.get(site);
    if (!state || state.until <= Date.now()) return undefined;
    return new Date(state.until).toISOString();
  }

  onExtensionConnected() {
    this.pumpAll();
  }

  onExtensionDisconnected() {
    for (const [site, runningSet] of this.runningBySite.entries()) {
      for (const jobId of Array.from(runningSet)) {
        runningSet.delete(jobId);
        const internal = this.jobs.get(jobId);
        if (!internal || internal.record.status !== "running") continue;
        this.finalizeJob(internal, "failed", {
          error: createErrorPayload(
            ErrorCode.EXTENSION_OFFLINE,
            "Browser extension disconnected while executing the job.",
            {
              userAction:
                "Ensure Chrome/Edge is open with the Web Asset Bridge extension enabled and reconnected, then retry.",
              retryable: true
            }
          )
        });
        this.logger.warn("job_failed_extension_disconnected", { jobId, site });
      }
    }
  }

  pumpAll() {
    for (const site of this.queuesBySite.keys()) this.pump(site);
  }

  pump(site) {
    if (!this.callbacks.isExtensionConnected()) return;
    const cooldown = this.cooldownBySite.get(site);
    if (cooldown && cooldown.until > Date.now()) return;
    const queue = this.queuesBySite.get(site);
    if (!queue || queue.length === 0) return;
    let runningSet = this.runningBySite.get(site);
    if (!runningSet) {
      runningSet = new Set();
      this.runningBySite.set(site, runningSet);
    }
    while (runningSet.size < this.maxConcurrency && queue.length > 0) {
      const nextJobId = queue.shift();
      const internal = this.jobs.get(nextJobId);
      if (!internal || internal.record.status !== "queued") continue;
      internal.record.status = "running";
      internal.record.startedAt = internal.record.startedAt ?? new Date().toISOString();
      internal.record.attempts = (internal.record.attempts ?? 0) + 1;
      runningSet.add(nextJobId);
      const dispatched = this.callbacks.dispatchJob({
        id: internal.record.id,
        site: internal.record.site,
        kind: internal.record.kind,
        input: internal.record.input,
        refs: internal.refs.map(({ index, filename, mimeType, bytes }) => ({
          index,
          filename,
          mimeType,
          bytes
        })),
        timeoutSec: internal.record.timeoutSec
      });
      if (!dispatched) {
        runningSet.delete(nextJobId);
        internal.record.status = "queued";
        queue.unshift(nextJobId);
        break;
      }
      this.logger.info("job_dispatched", {
        jobId: nextJobId,
        site,
        attempt: internal.record.attempts
      });
    }
  }

  handleJobTimeout(jobId) {
    const internal = this.jobs.get(jobId);
    if (!internal || isTerminalStatus(internal.record.status)) return;
    const site = internal.record.site;
    const wasRunning = internal.record.status === "running";
    const queue = this.queuesBySite.get(site);
    if (queue) {
      const idx = queue.indexOf(jobId);
      if (idx !== -1) queue.splice(idx, 1);
    }
    if (wasRunning) {
      this.runningBySite.get(site)?.delete(jobId);
      this.callbacks.cancelJobOnExtension(jobId, "Job timed out");
    }
    this.finalizeJob(internal, "failed", {
      error: createErrorPayload(
        ErrorCode.TIMEOUT,
        `Job timed out after ${internal.record.timeoutSec}s.`,
        { userAction: "Retry with a longer --timeout or check the browser tab.", retryable: true }
      )
    });
    this.pump(site);
  }

  finalizeJob(internal, status, opts) {
    if (internal.timeoutTimer) {
      clearTimeout(internal.timeoutTimer);
      internal.timeoutTimer = undefined;
    }
    internal.record.status = status;
    internal.record.finishedAt = new Date().toISOString();
    const startRef = internal.record.startedAt ?? internal.record.createdAt;
    internal.record.durationMs = Math.max(
      0,
      new Date(internal.record.finishedAt).getTime() - new Date(startRef).getTime()
    );
    if (opts?.error) internal.record.error = sanitizeErrorPayload(opts.error);
    for (const notify of Array.from(internal.waiters)) notify();
  }

  getQueueStats() {
    let queued = 0;
    let running = 0;
    let completed = 0;
    let failed = 0;
    let cancelled = 0;
    for (const internal of this.jobs.values()) {
      switch (internal.record.status) {
        case "queued":
          queued++;
          break;
        case "running":
          running++;
          break;
        case "completed":
          completed++;
          break;
        case "failed":
          failed++;
          break;
        case "cancelled":
          cancelled++;
          break;
      }
    }
    return { queued, running, completed, failed, cancelled, total: this.jobs.size };
  }

  dispose() {
    for (const internal of this.jobs.values()) {
      if (internal.timeoutTimer) {
        clearTimeout(internal.timeoutTimer);
        internal.timeoutTimer = undefined;
      }
      for (const notify of Array.from(internal.waiters)) notify();
    }
    for (const state of this.cooldownBySite.values()) {
      if (state.timer) {
        clearTimeout(state.timer);
        state.timer = undefined;
      }
    }
  }

  cloneRecord(record) {
    return structuredClone(record);
  }
}

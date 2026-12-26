export const FLOWMUSIC_ORIGIN = "https://www.flowmusic.app";
export const FLOWMUSIC_API_PREFIX = "/__api/";
export const FLOWMUSIC_MEDIA_ORIGIN = "https://media.flowmusic.app";
export const FLOWMUSIC_AUDIO_FORMATS = Object.freeze(["wav", "m4a"]);
export const FLOWMUSIC_DEFAULT_FORMAT = "wav";
export const FLOWMUSIC_MAX_COUNT = 4;
const FLOWMUSIC_CONVERSATION_PAGE_LIMIT = 80;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const OPTIONS_TAG_RE = /<options[\s>]/i;

function isValidUuid(value) {
  return typeof value === "string" && UUID_RE.test(value.trim());
}

function asRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value : null;
}

function parseMaybeJsonRecord(value) {
  const rec = asRecord(value);
  if (rec) return rec;
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
      try {
        return asRecord(JSON.parse(trimmed));
      } catch {
        return null;
      }
    }
  }
  return null;
}

function pushUniqueUuid(target, candidate) {
  if (!isValidUuid(candidate)) return;
  const normalized = candidate.trim().toLowerCase();
  if (!target.includes(normalized)) target.push(normalized);
}

function sanitizeFlowMusicMediaUrl(raw) {
  if (typeof raw !== "string" || raw.trim().length === 0) return undefined;
  try {
    const parsed = new URL(raw.trim());
    if (parsed.username || parsed.password) return undefined;
    if (parsed.origin === FLOWMUSIC_MEDIA_ORIGIN || parsed.origin === FLOWMUSIC_ORIGIN) {
      return parsed.href;
    }
    return undefined;
  } catch {
    return undefined;
  }
}

export function normalizeFlowMusicAudioFormat(raw) {
  if (typeof raw !== "string") {
    throw new Error(
      `Unsupported Flow Music audio format "${String(raw)}". Supported values: ${FLOWMUSIC_AUDIO_FORMATS.join(", ")}.`
    );
  }
  const normalized = raw.trim().toLowerCase();
  if (normalized === "wav" || normalized === "m4a") return normalized;
  throw new Error(
    `Unsupported Flow Music audio format "${raw}". Supported values: ${FLOWMUSIC_AUDIO_FORMATS.join(", ")}.`
  );
}

export function normalizeFlowMusicConversationId(raw) {
  if (typeof raw !== "string") {
    throw new Error(
      "Invalid Flow Music conversationId: expected a UUID string (or conversations/<uuid>)."
    );
  }
  const bare = raw.trim().replace(/^conversations\//i, "");
  if (!UUID_RE.test(bare)) {
    throw new Error(
      `Invalid Flow Music conversationId "${raw}". Expected a standard UUID (e.g. 00000000-0000-0000-0000-000000000000) or conversations/<uuid>.`
    );
  }
  return bare.toLowerCase();
}

export function buildFlowMusicDownloadUrl(clipId, format = FLOWMUSIC_DEFAULT_FORMAT) {
  if (typeof clipId !== "string" || !UUID_RE.test(clipId.trim())) {
    throw new Error(`Invalid Flow Music clipId "${String(clipId)}". Expected a standard UUID.`);
  }
  const normalizedId = clipId.trim().toLowerCase();
  const normalizedFormat = normalizeFlowMusicAudioFormat(format);
  return `${FLOWMUSIC_ORIGIN}${FLOWMUSIC_API_PREFIX}download/audio/${normalizedId}?format=${normalizedFormat}`;
}

export function composeFlowMusicPrompt(kind, input) {
  const basePrompt = input.prompt.trim();
  const lyrics = typeof input.lyrics === "string" ? input.lyrics.trim() : "";
  const lines = [];
  if (kind === "sfx") {
    lines.push(
      `Create an ambient sound effect / environmental soundscape (not a vocal song): ${basePrompt}`
    );
    if (input.instrumental !== false && lyrics.length === 0) {
      lines.push("[Instrumental] Pure non-vocal audio only. No vocals, no singing, no speech.");
    }
  } else {
    lines.push(`Create a music track: ${basePrompt}`);
    if (input.instrumental === true) {
      lines.push("[Instrumental] Pure instrumental track only. No vocals, no singing.");
    } else if (input.instrumental === false && lyrics.length === 0) {
      lines.push("[Vocals] Include expressive lead vocals and singing.");
    }
  }
  if (lyrics.length > 0) {
    lines.push("Sing the track using these exact lyrics:");
    lines.push(lyrics);
  }
  if (input.durationSec !== undefined && Number.isFinite(input.durationSec)) {
    lines.push(`Target duration: approximately ${Math.round(input.durationSec)} seconds.`);
  }
  lines.push("Do not ask clarifying questions; generate the audio immediately.");
  return lines.join("\n\n");
}

export function buildFlowMusicConversationPayload(promptText, options) {
  const payload = {
    parts: [{ content: promptText, part_kind: "user-prompt" }],
    reply_to: null,
    onboarding_pick_version: null,
    client_context: {
      selected_model: "Lyria 4",
      lyrics_id_map: {},
      ghostwriter_version: "standard",
      onboarding_variant: null,
      client_platform: "web",
      supports_ab_comparison: Boolean(options.supportsAbComparison),
      clarifying_questions: {
        supports_question_options: false,
        supports_multi_question_options: false
      },
      is_mono_app: true
    },
    model_name: "producer:standard",
    mode: "standard",
    client_send_id: options.clientSendId
  };
  if (options.conversationId !== undefined) {
    payload.conversation_id = normalizeFlowMusicConversationId(options.conversationId);
  }
  return payload;
}

function normalizeTaskOutcome(raw) {
  if (typeof raw !== "string") return undefined;
  const lower = raw.trim().toLowerCase();
  if (!lower) return undefined;
  if (lower === "success") return "succeeded";
  if (lower === "canceled") return "cancelled";
  return lower;
}

function isFailedStatusWord(value) {
  if (!value) return false;
  const lower = value.trim().toLowerCase();
  return lower === "failed" || lower === "error" || lower === "cancelled" || lower === "canceled";
}

function getMessageId(msg) {
  if (typeof msg.id === "string" && msg.id.trim().length > 0) return msg.id.trim();
  if (typeof msg.message_id === "string" && msg.message_id.trim().length > 0) {
    return msg.message_id.trim();
  }
  return null;
}

function messageHasUserPrompt(msg, targetPrompt) {
  const parts = Array.isArray(msg.parts) ? msg.parts : [];
  for (const rawPart of parts) {
    const part = asRecord(rawPart);
    if (!part) continue;
    if (part.part_kind === "user-prompt" && typeof part.content === "string") {
      if (part.content.trim() === targetPrompt) return true;
    }
  }
  return false;
}

export function parseFlowMusicConversationState(conversationPayload, options) {
  const root = asRecord(conversationPayload);
  const messages = Array.isArray(root?.messages) ? root.messages : [];
  const rawStart = options?.startMessageIndex;
  const safeStartIndex =
    typeof rawStart === "number" && Number.isFinite(rawStart) && rawStart >= 0
      ? Math.floor(rawStart)
      : 0;
  let sliceStart = safeStartIndex;
  let anchorLocated = false;
  const afterMessageId =
    typeof options?.afterMessageId === "string" && options.afterMessageId.trim().length > 0
      ? options.afterMessageId.trim()
      : undefined;
  const anchorPrompt =
    typeof options?.anchorPrompt === "string" && options.anchorPrompt.trim().length > 0
      ? options.anchorPrompt.trim()
      : undefined;

  if (afterMessageId) {
    for (let i = messages.length - 1; i >= 0; i--) {
      const msg = asRecord(messages[i]);
      if (msg && getMessageId(msg) === afterMessageId) {
        sliceStart = i + 1;
        anchorLocated = true;
        break;
      }
    }
  }
  if (!anchorLocated && anchorPrompt) {
    for (let i = messages.length - 1; i >= 0; i--) {
      const msg = asRecord(messages[i]);
      if (msg && messageHasUserPrompt(msg, anchorPrompt)) {
        sliceStart = i;
        anchorLocated = true;
        break;
      }
    }
  }

  const anchorNotFound =
    !anchorLocated &&
    messages.length >= FLOWMUSIC_CONVERSATION_PAGE_LIMIT &&
    safeStartIndex >= messages.length;
  const slice = messages.slice(sliceStart);

  let songPlan;
  const generateCalls = [];
  let generateCall;
  const taskResults = [];
  let assistantText;
  let hasOptionsPrompt = false;

  for (const rawMsg of slice) {
    const msg = asRecord(rawMsg);
    if (!msg) continue;
    const parts = Array.isArray(msg.parts) ? msg.parts : [];
    const msgKind = typeof msg.kind === "string" ? msg.kind : "";
    const msgTextParts = [];

    for (const rawPart of parts) {
      const part = asRecord(rawPart);
      if (!part) continue;
      const partKind = typeof part.part_kind === "string" ? part.part_kind : "";
      if (msgKind === "response" && partKind === "text" && typeof part.content === "string") {
        msgTextParts.push(part.content);
        continue;
      }
      if (partKind !== "tool-return") continue;
      const toolName = typeof part.tool_name === "string" ? part.tool_name : "";
      const content = parseMaybeJsonRecord(part.content);
      if (!content) {
        if (typeof part.content === "string" && part.content.trim().length > 0) {
          if (toolName === "lyria__generate_song_async") {
            const failedCall = {
              state: "failed",
              status: "failed",
              clipIds: [],
              errorMessage: part.content.trim()
            };
            generateCalls.push(failedCall);
            generateCall = failedCall;
          } else if (toolName === "synthetic__task_result") {
            taskResults.push({ outcome: "failed", clipIds: [], message: part.content.trim() });
          }
        }
        continue;
      }

      if (toolName === "lyria__write_song_plan") {
        songPlan = {
          ...(typeof content.title === "string" ? { title: content.title } : {}),
          ...(typeof content.song_plan_id === "string" ? { songPlanId: content.song_plan_id } : {}),
          ...(typeof content.sound_prompt === "string" ? { soundPrompt: content.sound_prompt } : {}),
          ...(typeof content.lyrics === "string" ? { lyrics: content.lyrics } : {})
        };
        continue;
      }

      if (toolName === "lyria__generate_song_async") {
        const callClipIds = [];
        pushUniqueUuid(callClipIds, content.clip_id);
        pushUniqueUuid(callClipIds, content.clip_id_b);
        const callError =
          typeof content.message === "string" && content.message.trim().length > 0
            ? content.message.trim()
            : typeof content.error === "string" && content.error.trim().length > 0
              ? content.error.trim()
              : undefined;
        const parsedCall = {
          ...(typeof content.state === "string" ? { state: content.state } : {}),
          ...(typeof content.status === "string" ? { status: content.status } : {}),
          ...(typeof content.task_id === "string" ? { taskId: content.task_id } : {}),
          clipIds: callClipIds,
          ...(typeof content.title === "string" ? { title: content.title } : {}),
          ...(typeof content.estimated_time === "number" && Number.isFinite(content.estimated_time)
            ? { estimatedTime: content.estimated_time }
            : {}),
          ...(typeof content.operation_id === "string" ? { operationId: content.operation_id } : {}),
          ...(callError ? { errorMessage: callError } : {})
        };
        generateCalls.push(parsedCall);
        generateCall = parsedCall;
        continue;
      }

      if (toolName === "synthetic__task_result") {
        const resultObj = asRecord(content.result);
        const outputObj = asRecord(resultObj?.output) ?? resultObj;
        const resultClipIds = [];
        pushUniqueUuid(resultClipIds, outputObj?.clip_id);
        pushUniqueUuid(resultClipIds, outputObj?.clip_id_b);
        const normalizedOutcome = normalizeTaskOutcome(content.outcome);
        taskResults.push({
          ...(typeof content.task_id === "string" ? { taskId: content.task_id } : {}),
          ...(normalizedOutcome !== undefined ? { outcome: normalizedOutcome } : {}),
          ...(typeof outputObj?.status === "string" ? { status: outputObj.status } : {}),
          clipIds: resultClipIds,
          ...(typeof content.message === "string" ? { message: content.message } : {})
        });
      }
    }

    if (msgTextParts.length > 0) {
      const combined = msgTextParts.join("\n");
      assistantText = combined;
      hasOptionsPrompt = OPTIONS_TAG_RE.test(combined);
    }
  }

  let matchedTaskResult;
  if (generateCall?.taskId) {
    for (let i = taskResults.length - 1; i >= 0; i--) {
      if (taskResults[i].taskId === generateCall.taskId) {
        matchedTaskResult = taskResults[i];
        break;
      }
    }
  } else if (taskResults.length > 0) {
    for (let i = taskResults.length - 1; i >= 0; i--) {
      if (taskResults[i].clipIds.length > 0) {
        matchedTaskResult = taskResults[i];
        break;
      }
    }
    if (!matchedTaskResult) {
      for (let i = taskResults.length - 1; i >= 0; i--) {
        const outcome = taskResults[i].outcome;
        if (outcome && outcome !== "succeeded") {
          matchedTaskResult = taskResults[i];
          break;
        }
      }
    }
  }

  const baseFields = {
    ...(songPlan ? { songPlan } : {}),
    ...(generateCall?.taskId ?? matchedTaskResult?.taskId
      ? { taskId: generateCall?.taskId ?? matchedTaskResult?.taskId }
      : {}),
    ...(generateCall?.operationId ? { operationId: generateCall.operationId } : {}),
    ...(generateCall?.estimatedTime !== undefined ? { estimatedTime: generateCall.estimatedTime } : {}),
    ...(generateCall?.title ?? songPlan?.title ? { title: generateCall?.title ?? songPlan?.title } : {}),
    ...(assistantText !== undefined ? { assistantText, hasOptionsPrompt } : {}),
    ...(anchorNotFound ? { anchorNotFound: true } : {}),
    messageCount: messages.length
  };

  if (matchedTaskResult) {
    const outcome = matchedTaskResult.outcome;
    if (outcome === "succeeded") {
      const clipIds = [];
      for (const id of matchedTaskResult.clipIds) pushUniqueUuid(clipIds, id);
      if (clipIds.length === 0) {
        const matchingCall = matchedTaskResult.taskId
          ? [...generateCalls].reverse().find((c) => c.taskId === matchedTaskResult.taskId)
          : generateCall;
        if (matchingCall) {
          for (const id of matchingCall.clipIds) pushUniqueUuid(clipIds, id);
        }
      }
      if (clipIds.length > 0) return { status: "completed", clipIds, ...baseFields };
      return {
        status: "failed",
        clipIds: [],
        errorMessage:
          matchedTaskResult.message ??
          "Flow Music generation task succeeded without returning any valid clip ID.",
        ...baseFields
      };
    }
    if (outcome === "failed" || outcome === "error" || outcome === "cancelled") {
      return {
        status: "failed",
        clipIds: [],
        errorMessage:
          matchedTaskResult.message ??
          matchedTaskResult.status ??
          `Flow Music generation task ${outcome}.`,
        ...baseFields
      };
    }
    if (outcome) {
      return {
        status: "failed",
        clipIds: [],
        protocolMismatch: true,
        errorMessage:
          matchedTaskResult.message ??
          `Flow Music generation task returned unexpected outcome "${outcome}".`,
        ...baseFields
      };
    }
  }

  if (generateCall) {
    if (isFailedStatusWord(generateCall.state) || isFailedStatusWord(generateCall.status)) {
      return {
        status: "failed",
        clipIds: [],
        errorMessage:
          generateCall.errorMessage ??
          `Flow Music generation call failed (${generateCall.state ?? generateCall.status}).`,
        ...baseFields
      };
    }
    if (
      generateCall.state === "running" ||
      Boolean(generateCall.taskId) ||
      generateCall.clipIds.length > 0
    ) {
      return { status: "generating", clipIds: [...generateCall.clipIds], ...baseFields };
    }
  }

  if (
    Array.isArray(options?.inboxItems) &&
    options.inboxItems.length === 0 &&
    assistantText !== undefined &&
    !generateCall
  ) {
    return { status: hasOptionsPrompt ? "needs_nudge" : "no_generation", clipIds: [], ...baseFields };
  }

  return {
    status: "pending",
    clipIds: generateCall ? [...generateCall.clipIds] : [],
    ...baseFields
  };
}

export function parseFlowMusicClipsResponse(clipsPayload, expectedClipIds) {
  const root = asRecord(clipsPayload);
  const clipsMap = asRecord(root?.clips);
  if (!clipsMap) return [];
  const entriesByLowerId = new Map();
  for (const [key, rawClip] of Object.entries(clipsMap)) {
    const rec = asRecord(rawClip);
    if (!rec) continue;
    const explicitId = typeof rec.id === "string" && rec.id.trim().length > 0 ? rec.id.trim() : null;
    entriesByLowerId.set((explicitId ?? key).toLowerCase(), rec);
  }
  const orderedClips = [];
  if (expectedClipIds !== undefined) {
    const seen = new Set();
    for (const rawId of expectedClipIds) {
      if (!isValidUuid(rawId)) continue;
      const lower = rawId.trim().toLowerCase();
      if (seen.has(lower)) continue;
      seen.add(lower);
      const rec = entriesByLowerId.get(lower);
      if (rec) {
        const explicitId =
          typeof rec.id === "string" && rec.id.trim().length > 0 ? rec.id.trim().toLowerCase() : null;
        if (explicitId === null || explicitId === lower) orderedClips.push({ id: lower, rec });
      }
    }
  } else {
    for (const [key, rawClip] of Object.entries(clipsMap)) {
      const rec = asRecord(rawClip);
      if (!rec) continue;
      const clipId = typeof rec.id === "string" && rec.id.trim().length > 0 ? rec.id.trim() : key;
      orderedClips.push({ id: clipId, rec });
    }
  }
  const results = [];
  for (const { id, rec } of orderedClips) {
    const durationObj = asRecord(rec.duration);
    const lyricsObj = asRecord(rec.lyrics);
    const lyricsVal = asRecord(lyricsObj?.value);
    const opObj = asRecord(rec.operation);
    const audioUrl = sanitizeFlowMusicMediaUrl(rec.audio_url);
    const wavUrl = sanitizeFlowMusicMediaUrl(rec.wav_url);
    const lyricsText =
      typeof lyricsVal?.text === "string"
        ? lyricsVal.text
        : typeof opObj?.lyrics === "string"
          ? opObj.lyrics
          : undefined;
    results.push({
      id: typeof rec.id === "string" && rec.id.trim().length > 0 ? rec.id.trim() : id,
      ...(typeof rec.title === "string" ? { title: rec.title } : {}),
      ...(typeof rec.op_type === "string" ? { opType: rec.op_type } : {}),
      ...(typeof durationObj?.status === "string" ? { durationStatus: durationObj.status } : {}),
      ...(typeof durationObj?.value === "number" && Number.isFinite(durationObj.value)
        ? { durationSec: durationObj.value }
        : {}),
      ...(typeof lyricsObj?.status === "string" ? { lyricsStatus: lyricsObj.status } : {}),
      ...(lyricsText !== undefined ? { lyrics: lyricsText } : {}),
      ...(typeof opObj?.sound_prompt === "string" ? { soundPrompt: opObj.sound_prompt } : {}),
      ...(typeof opObj?.seed === "number" && Number.isFinite(opObj.seed) ? { seed: opObj.seed } : {}),
      ...(typeof rec.short_description === "string" ? { shortDescription: rec.short_description } : {}),
      ...(typeof rec.medium_description === "string" ? { mediumDescription: rec.medium_description } : {}),
      ...(audioUrl ? { audioUrl } : {}),
      ...(wavUrl ? { wavUrl } : {})
    });
  }
  return results;
}

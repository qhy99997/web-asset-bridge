import { createErrorPayload, ErrorCode, WabError } from "../protocol/errors.mjs";

const VALUE_FLAGS = new Set([
  "prompt",
  "ref",
  "aspect",
  "aspect-ratio",
  "resolution",
  "res",
  "lyrics",
  "duration",
  "duration-sec",
  "format",
  "conversation",
  "count",
  "out",
  "project",
  "site",
  "timeout",
  "connect-wait",
  "limit",
  "skill-dir"
]);

const OPTIONAL_VALUE_FLAGS = new Set(["install-skill", "wait-extension"]);
const REPEATABLE_FLAGS = new Set(["ref"]);
const STRICT_NUMBER_RE = /^-?\d+(\.\d+)?$/;

function assignFlag(flags, key, value) {
  if (REPEATABLE_FLAGS.has(key)) {
    const existing = flags[key];
    if (Array.isArray(existing)) existing.push(value);
    else if (typeof existing === "string") flags[key] = [existing, value];
    else flags[key] = [value];
    return;
  }
  flags[key] = value;
}

export function parseCliArgs(argv) {
  const positionals = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token === "--") {
      positionals.push(...argv.slice(i + 1));
      break;
    }
    if (token.startsWith("--")) {
      const eqIdx = token.indexOf("=");
      if (eqIdx !== -1) {
        assignFlag(flags, token.slice(2, eqIdx), token.slice(eqIdx + 1));
      } else {
        const key = token.slice(2);
        if (VALUE_FLAGS.has(key)) {
          const next = argv[i + 1];
          if (next === undefined || next.startsWith("--")) {
            throw new WabError(
              createErrorPayload(ErrorCode.INVALID_ARGS, `Missing value for option --${key}`)
            );
          }
          i++;
          assignFlag(flags, key, next);
        } else if (OPTIONAL_VALUE_FLAGS.has(key)) {
          const next = argv[i + 1];
          if (next !== undefined && !next.startsWith("-")) {
            i++;
            assignFlag(flags, key, next);
          } else {
            flags[key] = true;
          }
        } else {
          flags[key] = true;
        }
      }
      continue;
    }
    if (token === "-h") {
      flags.help = true;
      continue;
    }
    positionals.push(token);
  }
  return { positionals, flags };
}

export function getStringFlag(flags, key) {
  const v = flags[key];
  if (typeof v === "string") return v;
  if (Array.isArray(v) && v.length > 0) return v[v.length - 1];
  return undefined;
}

export function getStringArrayFlag(flags, key) {
  const v = flags[key];
  if (Array.isArray(v)) return v;
  if (typeof v === "string") return [v];
  return [];
}

export function getBooleanFlag(flags, key) {
  const v = flags[key];
  if (v === undefined) return false;
  if (typeof v === "boolean") return v;
  if (typeof v === "string") {
    const normalized = v.trim().toLowerCase();
    if (normalized === "true" || normalized === "1") return true;
    if (normalized === "false" || normalized === "0") return false;
  }
  throw new WabError(
    createErrorPayload(
      ErrorCode.INVALID_ARGS,
      `Invalid boolean value for --${key}: "${String(v)}". Expected true, false, 1, or 0.`
    )
  );
}

export function getNumberFlag(flags, key, defaultValue) {
  if (flags[key] === true) {
    throw new WabError(
      createErrorPayload(ErrorCode.INVALID_ARGS, `Missing numeric value for --${key}.`)
    );
  }
  const raw = getStringFlag(flags, key);
  if (raw === undefined) return defaultValue;
  if (!STRICT_NUMBER_RE.test(raw)) {
    throw new WabError(
      createErrorPayload(ErrorCode.INVALID_ARGS, `Invalid numeric value for --${key}: ${raw}`)
    );
  }
  const num = Number(raw);
  if (!Number.isFinite(num)) {
    throw new WabError(
      createErrorPayload(ErrorCode.INVALID_ARGS, `Invalid numeric value for --${key}: ${raw}`)
    );
  }
  return num;
}

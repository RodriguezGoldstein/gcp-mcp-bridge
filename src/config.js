import dotenv from "dotenv";

dotenv.config();

const GOOGLE_MCP_ENDPOINT = "https://developerknowledge.googleapis.com/mcp";

function readInteger(value, fallback, { min = Number.MIN_SAFE_INTEGER, max = Number.MAX_SAFE_INTEGER } = {}) {
  if (value === undefined || value === null || String(value).trim() === "") {
    return fallback;
  }

  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}

function readBoolean(value, fallback) {
  if (value === undefined || value === null || value === "") return fallback;
  return String(value).toLowerCase() === "true";
}

function readString(value, fallback = "") {
  return typeof value === "string" ? value.trim() : fallback;
}

export function loadConfig(env = process.env) {
  return {
    googleMcpEndpoint: GOOGLE_MCP_ENDPOINT,
    targetServiceAccount: readString(env.GOOGLE_IMPERSONATE_SERVICE_ACCOUNT),
    quotaProject: readString(env.GOOGLE_QUOTA_PROJECT_ID),
    debug: readBoolean(env.DEBUG_MCP, false),
    cacheTtlMs: readInteger(env.CACHE_TTL_MS, 300000, { min: 0 }),
    requestTimeoutMs: readInteger(env.REQUEST_TIMEOUT_MS, 20000, { min: 1000 }),
    maxRetries: readInteger(env.MAX_RETRIES, 2, { min: 0 }),
    backoffBaseMs: readInteger(env.BACKOFF_BASE_MS, 400, { min: 0 }),
    autoExpandSearch: readBoolean(env.AUTO_EXPAND_SEARCH, true),
    expandTopN: readInteger(env.EXPAND_TOP_N, 4, { min: 1, max: 20 }),
    expandMaxChars: readInteger(env.EXPAND_MAX_CHARS, 9000, { min: 2000 }),
    expandPerDocMaxChars: readInteger(env.EXPAND_PER_DOC_MAX_CHARS, 2600, { min: 800 }),
  };
}

export function validateConfig(config) {
  if (!config.targetServiceAccount) {
    throw new Error("GOOGLE_IMPERSONATE_SERVICE_ACCOUNT is required.");
  }
}

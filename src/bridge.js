import readline from "readline";
import { LRUCache } from "lru-cache";

import { buildContextPack, normalizeQuery, parseToolCallTextJson } from "./content-pack.js";
import { createGoogleClient } from "./google-client.js";

function createLogger(debugEnabled) {
  return (...args) => {
    if (debugEnabled) {
      console.error("[google-mcp-bridge]", ...args);
    }
  };
}

function redact(value) {
  try {
    const clone = JSON.parse(JSON.stringify(value));
    if (clone?.headers?.Authorization) clone.headers.Authorization = "[REDACTED]";
    if (clone?.headers?.["X-Goog-Api-Key"]) clone.headers["X-Goog-Api-Key"] = "[REDACTED]";
    if (clone?.headers?.["X-goog-user-project"]) clone.headers["X-goog-user-project"] = "[REDACTED]";
    return clone;
  } catch {
    return "[unserializable]";
  }
}

function cacheKey(request, config) {
  if (
    request?.method === "tools/call" &&
    request?.params?.name === "search_documents" &&
    request?.params?.arguments?.query
  ) {
    const normalizedQuery = normalizeQuery(request.params.arguments.query);
    const mode = config.autoExpandSearch ? `expanded+extract:n=${config.expandTopN}` : "raw";
    return `search_documents:${mode}:${normalizedQuery}`;
  }

  return JSON.stringify(request);
}

function writeJsonLine(payload) {
  process.stdout.write(`${JSON.stringify(payload)}\n`);
}

function toJsonRpcErrorResponse(request, message) {
  return {
    jsonrpc: "2.0",
    id: request?.id ?? null,
    error: { message: String(message || "Unknown error") },
  };
}

export function runBridge(config) {
  const log = createLogger(config.debug);
  const cache = new LRUCache({ max: 800, ttl: config.cacheTtlMs });
  const googleClient = createGoogleClient({ config, log, redact });
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
    terminal: false,
  });

  async function smartSearchAndExpand(originalRequest) {
    const query = originalRequest?.params?.arguments?.query || "";
    const rawSearchResponse = await googleClient.callGoogleWithRetry(originalRequest);
    if (rawSearchResponse?.result?.isError) return rawSearchResponse;

    const parsed = parseToolCallTextJson(rawSearchResponse);
    const results = parsed?.results;
    if (!Array.isArray(results)) return rawSearchResponse;

    const documentNames = Array.from(
      new Set(
        results
          .map((result) => result?.parent)
          .filter((parent) => typeof parent === "string" && parent.startsWith("documents/"))
      )
    ).slice(0, config.expandTopN);

    let documents = [];
    if (documentNames.length > 0) {
      const batchRequest = {
        jsonrpc: "2.0",
        id: `batch_${originalRequest?.id ?? "x"}`,
        method: "tools/call",
        params: {
          name: "batch_get_documents",
          arguments: { names: documentNames },
        },
      };

      const batchResponse = await googleClient.callGoogleWithRetry(batchRequest);
      if (!batchResponse?.result?.isError) {
        const parsedBatch = parseToolCallTextJson(batchResponse);
        if (Array.isArray(parsedBatch?.documents)) {
          documents = parsedBatch.documents;
        }
      }
    }

    return {
      jsonrpc: "2.0",
      id: originalRequest?.id ?? null,
      result: {
        content: [
          {
            type: "text",
            text: JSON.stringify(
              buildContextPack({
                query,
                chunks: results,
                documents,
                options: config,
              })
            ),
          },
        ],
        isError: false,
      },
    };
  }

  rl.on("line", async (line) => {
    if (!line.trim()) return;

    let request;
    try {
      request = JSON.parse(line);
    } catch (error) {
      writeJsonLine(toJsonRpcErrorResponse(null, `Invalid JSON: ${error?.message || "parse error"}`));
      return;
    }

    log("incoming", { id: request?.id, method: request?.method, tool: request?.params?.name });

    const requestCacheKey = cacheKey(request, config);
    if (cache.has(requestCacheKey)) {
      log("cache hit", { key: requestCacheKey });
      writeJsonLine(cache.get(requestCacheKey));
      return;
    }

    try {
      const isSearchDocuments =
        request?.method === "tools/call" && request?.params?.name === "search_documents";

      const response =
        config.autoExpandSearch && isSearchDocuments
          ? await smartSearchAndExpand(request)
          : await googleClient.callGoogleWithRetry(request);

      cache.set(requestCacheKey, response);
      writeJsonLine(response);
    } catch (error) {
      const message = String(error?.message || "");
      if (message.includes("401") || message.toLowerCase().includes("invalid")) {
        googleClient.resetTokenCache();
      }
      writeJsonLine(toJsonRpcErrorResponse(request, message || "Unknown error"));
    }
  });

  function shutdown(signal) {
    log("shutdown", { signal });
    try {
      rl.close();
    } catch {}
    process.exit(0);
  }

  log("bridge started", {
    endpoint: config.googleMcpEndpoint,
    targetServiceAccountConfigured: Boolean(config.targetServiceAccount),
    quotaProjectConfigured: Boolean(config.quotaProject),
    timeoutMs: config.requestTimeoutMs,
    cacheTtlMs: config.cacheTtlMs,
    autoExpandSearch: config.autoExpandSearch,
    expandTopN: config.expandTopN,
    expandMaxChars: config.expandMaxChars,
    expandPerDocMaxChars: config.expandPerDocMaxChars,
  });

  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
}

import { GoogleAuth, Impersonated } from "google-auth-library";

const CLOUD_PLATFORM_SCOPE = "https://www.googleapis.com/auth/cloud-platform";

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function shouldRetry(error, statusCode) {
  if (error?.name === "AbortError") return true;
  if (typeof statusCode !== "number") return false;
  return statusCode === 429 || (statusCode >= 500 && statusCode <= 599);
}

export function createGoogleClient({ config, log, redact }) {
  const baseAuth = new GoogleAuth({ scopes: [CLOUD_PLATFORM_SCOPE] });
  let tokenCache = { token: "", expMs: 0 };

  async function getImpersonatedAccessToken() {
    const now = Date.now();
    if (tokenCache.token && tokenCache.expMs - now > 60_000) {
      return tokenCache.token;
    }

    const sourceClient = await baseAuth.getClient();
    const impersonated = new Impersonated({
      sourceClient,
      targetPrincipal: config.targetServiceAccount,
      targetScopes: [CLOUD_PLATFORM_SCOPE],
      lifetime: 3600,
    });

    const { token } = await impersonated.getAccessToken();
    if (!token) throw new Error("Failed to acquire impersonated access token");

    tokenCache = { token, expMs: now + 55 * 60_000 };
    return token;
  }

  async function buildHeaders() {
    const token = await getImpersonatedAccessToken();
    const headers = {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    };

    if (config.quotaProject) {
      headers["X-goog-user-project"] = config.quotaProject;
    }

    return headers;
  }

  async function callGoogleOnce(payload) {
    const headers = await buildHeaders();
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), config.requestTimeoutMs);

    try {
      const request = {
        method: "POST",
        headers,
        body: JSON.stringify(payload),
        signal: controller.signal,
      };

      log("HTTP request", redact({ url: config.googleMcpEndpoint, ...request }));

      const response = await fetch(config.googleMcpEndpoint, request);
      if (!response.ok) {
        const body = await response.text();
        const error = new Error(`Google MCP error ${response.status}: ${body}`);
        error.statusCode = response.status;
        throw error;
      }

      return await response.json();
    } finally {
      clearTimeout(timeout);
    }
  }

  async function callGoogleWithRetry(payload) {
    let attempt = 0;

    while (true) {
      try {
        return await callGoogleOnce(payload);
      } catch (error) {
        attempt += 1;

        const statusCode = error?.statusCode;
        const retry = attempt <= config.maxRetries && shouldRetry(error, statusCode);

        log("call failed", {
          attempt,
          maxAttempts: config.maxRetries + 1,
          status: statusCode,
          message: error?.message,
          retry,
        });

        if (!retry) throw error;

        const backoff = config.backoffBaseMs * Math.pow(2, attempt - 1);
        const jitter = Math.floor(Math.random() * 200);
        await sleep(backoff + jitter);
      }
    }
  }

  function resetTokenCache() {
    tokenCache = { token: "", expMs: 0 };
  }

  return {
    callGoogleWithRetry,
    resetTokenCache,
  };
}

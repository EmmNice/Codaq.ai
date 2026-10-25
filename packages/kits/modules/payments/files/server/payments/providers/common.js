// Shared helpers for payment providers. Codaq module: payments.
import { safeEqual } from "../../lib/crypto.js";

export { safeEqual };

export class ProviderError extends Error {
  constructor(provider, status, message, code = null) {
    super(message);
    this.provider = provider;
    this.status = status;
    this.code = code;
  }
}

/** JSON request to a provider with a timeout; the key goes only in the Authorization header. */
export async function callProvider(provider, url, { key, method = "GET", body, idempotencyKey, timeoutMs = 20_000 }) {
  let res;
  try {
    res = await fetch(url, {
      method,
      headers: {
        authorization: `Bearer ${key}`,
        "content-type": "application/json",
        accept: "application/json",
        ...(idempotencyKey ? { "idempotency-key": String(idempotencyKey).slice(0, 255) } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (e) {
    throw new ProviderError(provider, 0, `${provider} could not be reached (${e?.name === "TimeoutError" ? "timed out" : "network error"}).`, "NETWORK");
  }
  let json = null;
  try {
    json = await res.json();
  } catch {
    /* not JSON */
  }
  if (!res.ok) {
    // Provider messages never contain our key, but keep them short.
    const detail = typeof json?.detail === "string" ? json.detail : json?.message;
    throw new ProviderError(provider, res.status, `${provider}: ${String(detail ?? `HTTP ${res.status}`).slice(0, 200)}`, json?.error_code ?? null);
  }
  return json;
}

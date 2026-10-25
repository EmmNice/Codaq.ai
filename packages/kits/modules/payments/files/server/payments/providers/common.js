// Shared helpers for payment providers. Codaq module: payments.
import { safeEqual } from "../../lib/crypto.js";

export { safeEqual };

export class ProviderError extends Error {
  constructor(provider, status, message) {
    super(message);
    this.provider = provider;
    this.status = status;
  }
}

/** JSON request to a provider with a timeout; the key goes only in the Authorization header. */
export async function callProvider(provider, url, { key, method = "GET", body, timeoutMs = 15_000 }) {
  let res;
  try {
    res = await fetch(url, {
      method,
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json", accept: "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (e) {
    throw new ProviderError(provider, 0, `${provider} could not be reached (${e?.name === "TimeoutError" ? "timed out" : "network error"}).`);
  }
  let json = null;
  try {
    json = await res.json();
  } catch {
    /* not JSON */
  }
  if (!res.ok || json?.status === false || json?.status === "error") {
    // Provider messages never contain our key, but keep them short.
    const message = String(json?.message ?? `HTTP ${res.status}`).slice(0, 200);
    throw new ProviderError(provider, res.status, `${provider}: ${message}`);
  }
  return json;
}

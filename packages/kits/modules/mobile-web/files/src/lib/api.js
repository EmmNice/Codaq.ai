// API client for slow and unreliable networks: timeouts, retries for reads, clear errors.
// With no API_URL set (previews, demos), requests go to the in-browser demo backend instead.
// Codaq module: mobile-web.
import { API_URL } from "../config.js";
import { demoRequest } from "./demo.js";
import { ApiError } from "./errors.js";
import { getToken } from "./session.js";

const env = (typeof import.meta !== "undefined" && import.meta.env) || {};
const BASE = String(env.VITE_API_URL || API_URL || "").replace(/\/$/, "");

/** "server" when the app talks to a real backend, "demo" when it runs on sample data in the browser. */
export const backendMode = BASE ? "server" : "demo";

export { ApiError };

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function api(path, { method = "GET", body, headers = {}, timeoutMs = 15_000, retries = method === "GET" ? 2 : 0 } = {}) {
  if (!BASE) return demoRequest(method, path, body, getToken());
  const token = getToken();
  for (let attempt = 0; ; attempt++) {
    let res;
    try {
      res = await fetch(BASE + path, {
        method,
        headers: { accept: "application/json", ...(body !== undefined ? { "content-type": "application/json" } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (e) {
      if (attempt < retries) {
        await sleep(600 * 2 ** attempt);
        continue;
      }
      const offline = typeof navigator !== "undefined" && navigator.onLine === false;
      throw new ApiError(0, offline ? "OFFLINE" : "NETWORK", offline ? "You're offline. Check your connection and try again." : e?.name === "TimeoutError" ? "The network is slow. Please try again." : "Couldn't reach the server. Please try again.");
    }
    if (res.status >= 500 && attempt < retries) {
      await sleep(600 * 2 ** attempt);
      continue;
    }
    const data = res.status === 204 ? {} : await res.json().catch(() => ({}));
    if (!res.ok) throw new ApiError(res.status, data.error ?? "ERROR", data.message ?? "Something went wrong.", data.details);
    return data;
  }
}

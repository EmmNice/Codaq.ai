/**
 * Turns any thrown value into a sentence a customer can act on. Raw platform text (Java
 * exception names, "fetch failed", stack traces, HTTP codes) is never shown: on 2026-10-24 the
 * sign-in screen displayed `fetch failed: java.net.UnknownHostException: Unable to resolve host
 * "cognito-idp…"` because the Cognito library only recognises the exact message "Network error".
 */
export const OFFLINE_MESSAGE = "Can't reach Codaq. Check that you're connected to the internet (Wi-Fi or mobile data), then try again.";
export const TIMEOUT_MESSAGE = "Codaq is taking too long to respond. Check your connection and try again.";
export const GENERIC_MESSAGE = "Something went wrong. Please try again.";

const NETWORK = /network ?(error|request failed)|fetch failed|failed to fetch|unknownhost|unable to resolve host|no address associated|enotfound|eai_again|econnrefused|econnreset|enetunreach|ehostunreach|socket|connectexception|sslhandshake|ssl|internet connection|offline|could not connect|connection (was )?(lost|refused|reset|failed|abort)/i;
const TIMEOUT = /timed? ?out|timeout|sockettimeout|etimedout/i;
/** Text that is clearly from the platform, not written for people. */
const RAW = /java\.|kotlin\.|android\.|exception|\bat [\w$.]+\(|typeerror|referenceerror|undefined is not|cannot read propert|null is not|\{|\[object|^\d{3}$|^error$/i;

export function isNetworkError(err: unknown): boolean {
  const e = err as { code?: string; name?: string; message?: string } | null;
  if (!e) return false;
  if (e.code === "NetworkError" || e.code === "NETWORK" || e.name === "NetworkError") return true;
  return NETWORK.test(`${e.name ?? ""} ${e.message ?? String(err)}`);
}

/** The message to show. `known` maps error codes to custom text. */
export function userMessage(err: unknown, known: Record<string, string> = {}): string {
  const e = (err ?? {}) as { code?: string; name?: string; message?: string };
  const code = e.code ?? e.name ?? "";
  if (code && known[code]) return known[code];
  if (TIMEOUT.test(`${code} ${e.message ?? ""}`)) return TIMEOUT_MESSAGE;
  if (isNetworkError(err)) return OFFLINE_MESSAGE;
  if (typeof err === "string" && err.length > 300) return GENERIC_MESSAGE;
  const msg = (e.message ?? (typeof err === "string" ? err : "")).trim();
  if (!msg || RAW.test(msg) || msg.length > 300) return GENERIC_MESSAGE;
  return msg;
}

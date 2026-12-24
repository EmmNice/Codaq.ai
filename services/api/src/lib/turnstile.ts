/**
 * Cloudflare Turnstile verification (server side). Used only for high-risk sign-ups when keys are
 * configured. Fails OPEN when Cloudflare can't be reached: the proof-of-work check still applies,
 * so an outage never stops real people signing up.
 */
export type TurnstileResult = "ok" | "invalid" | "unavailable";

const VERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify";

export async function verifyTurnstile(token: string, secret: string, ip?: string, fetchImpl: typeof fetch = fetch, timeoutMs = 5000): Promise<TurnstileResult> {
  if (typeof token !== "string" || !token || token.length > 2048) return "invalid";
  const body = new URLSearchParams({ secret, response: token, ...(ip ? { remoteip: ip } : {}) });
  try {
    const res = await fetchImpl(VERIFY_URL, { method: "POST", body, signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) return "unavailable";
    const data = (await res.json()) as { success?: boolean; "error-codes"?: string[] };
    if (data.success === true) return "ok";
    // Our own misconfiguration (bad secret) must not lock real people out.
    if ((data["error-codes"] ?? []).some((c) => c === "invalid-input-secret" || c === "missing-input-secret" || c === "internal-error")) {
      console.error("turnstile misconfigured or unavailable", data["error-codes"]);
      return "unavailable";
    }
    return "invalid";
  } catch (e) {
    console.warn("turnstile unavailable", (e as Error).name);
    return "unavailable";
  }
}

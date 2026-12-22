import { GetSecretValueCommand, SecretsManagerClient } from "@aws-sdk/client-secrets-manager";
import { createHmac, timingSafeEqual } from "node:crypto";
import { env } from "./env.js";

/**
 * One platform secret (JSON) holds every system credential. Cached per Lambda container for
 * 5 minutes so we pay for ~1 API call per container, not per request.
 */
export interface AppSecret {
  signupHmacKey: string;
  /** Bachs secret API key (sk_live_… / sk_sandbox_…; the prefix picks the environment). */
  bachsSecretKey?: string;
  /** Anthropic API key, one per stage. Used when the anthropicApi capability is on. */
  anthropicApiKey?: string;
  /** Signing secret of Codaq's Bachs webhook endpoint (scripts/bachs-webhook.ts sets it). */
  bachsWebhookSecret?: string;
  githubClientId?: string;
  githubClientSecret?: string;
  /**
   * Cloudflare Turnstile (optional CAPTCHA for high-risk sign-ups, on top of the proof-of-work
   * check). Both empty = off. The site key is public; it is sent to clients in the 428 response.
   */
  turnstileSiteKey?: string;
  turnstileSecretKey?: string;
}

const sm = new SecretsManagerClient({});
let cache: { value: AppSecret; at: number } | null = null;

export async function appSecret(): Promise<AppSecret> {
  if (cache && Date.now() - cache.at < 300_000) return cache.value;
  const res = await sm.send(new GetSecretValueCommand({ SecretId: env.appSecretArn }));
  const value = JSON.parse(res.SecretString ?? "{}") as AppSecret;
  if (!value.signupHmacKey) throw new Error("App secret missing signupHmacKey");
  cache = { value, at: Date.now() };
  return value;
}

/** Short-lived signature proving a sign-up went through our API (and its fraud checks). */
export function signSignup(key: string, email: string, ip: string, issuedAtMs = Date.now()): string {
  const payload = `${email.toLowerCase()}|${ip}|${issuedAtMs}`;
  const mac = createHmac("sha256", key).update(payload).digest("base64url");
  return `${issuedAtMs}.${Buffer.from(ip).toString("base64url")}.${mac}`;
}

export function verifySignup(key: string, email: string, token: string, maxAgeMs = 10 * 60_000): { ip: string } | null {
  const [ts, ipB64, mac] = token.split(".");
  if (!ts || !ipB64 || !mac) return null;
  const issued = Number(ts);
  if (!Number.isFinite(issued) || Date.now() - issued > maxAgeMs || issued > Date.now() + 60_000) return null;
  const ip = Buffer.from(ipB64, "base64url").toString();
  const expected = signSignup(key, email, ip, issued).split(".")[2]!;
  const a = Buffer.from(mac);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b) ? { ip } : null;
}

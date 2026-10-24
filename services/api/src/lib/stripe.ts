import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Minimal Stripe REST client (no SDK = smaller, faster Lambda). Only what Codaq needs:
 * checkout sessions, billing portal, subscriptions and webhook signature verification.
 */
export class Stripe {
  constructor(private readonly key: string) {}

  async request<T = Record<string, any>>(method: "GET" | "POST" | "DELETE", path: string, params?: Record<string, string>): Promise<T> {
    const body = params ? new URLSearchParams(params).toString() : undefined;
    const res = await fetch(`https://api.stripe.com/v1${path}${method === "GET" && body ? `?${body}` : ""}`, {
      method,
      headers: {
        authorization: `Bearer ${this.key}`,
        "content-type": "application/x-www-form-urlencoded",
        "stripe-version": "2024-06-20",
      },
      body: method === "POST" ? body : undefined,
    });
    const data = (await res.json()) as T & { error?: { message: string } };
    if (!res.ok) throw new Error(`Stripe ${path}: ${data.error?.message ?? res.status}`);
    return data;
  }
}

/** Verifies the Stripe-Signature header (v1 scheme, 5-minute tolerance). */
export function verifyStripeSignature(payload: string, header: string | undefined, secret: string, toleranceSec = 300): boolean {
  if (!header) return false;
  const parts = Object.fromEntries(
    header.split(",").map((kv) => {
      const i = kv.indexOf("=");
      return [kv.slice(0, i), kv.slice(i + 1)];
    }),
  ) as Record<string, string>;
  const t = Number(parts.t);
  if (!Number.isFinite(t) || Math.abs(Date.now() / 1000 - t) > toleranceSec) return false;
  const expected = createHmac("sha256", secret).update(`${t}.${payload}`).digest("hex");
  const sigs = header
    .split(",")
    .filter((kv) => kv.startsWith("v1="))
    .map((kv) => kv.slice(3));
  return sigs.some((s) => s.length === expected.length && timingSafeEqual(Buffer.from(s), Buffer.from(expected)));
}

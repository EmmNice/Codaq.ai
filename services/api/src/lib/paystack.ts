/**
 * Minimal Paystack client (https://paystack.com/docs/api). Amounts are in the currency's minor
 * unit. The secret key lives in the app secret (paystackSecretKey); webhooks are signed with the
 * same key (HMAC-SHA512 of the raw body in x-paystack-signature).
 */
import { createHmac, timingSafeEqual } from "node:crypto";

const API = process.env.PAYSTACK_API_BASE ?? "https://api.paystack.co";

export interface PaystackAuthorization {
  authorization_code: string;
  card_type?: string;
  last4?: string;
  exp_month?: string;
  exp_year?: string;
  bank?: string;
  brand?: string;
  channel?: string;
  reusable?: boolean;
  signature?: string;
}

export interface PaystackTransaction {
  id: number;
  reference: string;
  status: "success" | "failed" | "abandoned" | "pending" | "ongoing" | "processing" | "queued" | "reversed" | string;
  amount: number;
  currency: string;
  gateway_response?: string;
  paid_at?: string;
  metadata?: Record<string, unknown> | string | null;
  authorization?: PaystackAuthorization;
  customer?: { email?: string; customer_code?: string };
}

export class PaystackError extends Error {
  constructor(
    message: string,
    public readonly status: number,
  ) {
    super(message);
  }
}

export class Paystack {
  constructor(private readonly secretKey: string) {}

  private async call<T>(method: "GET" | "POST", path: string, body?: Record<string, unknown>): Promise<T> {
    const res = await fetch(`${API}${path}`, {
      method,
      headers: { authorization: `Bearer ${this.secretKey}`, "content-type": "application/json" },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(25_000),
    });
    const json = (await res.json().catch(() => ({}))) as { status?: boolean; message?: string; data?: T };
    if (!res.ok || json.status === false) throw new PaystackError(json.message ?? `Paystack ${res.status}`, res.status);
    return json.data as T;
  }

  /** Starts a hosted checkout. The customer pays on Paystack's page and returns to callbackUrl. */
  initialize(input: { email: string; amount: number; currency: string; reference: string; callbackUrl: string; metadata: Record<string, unknown>; cardOnly?: boolean }) {
    return this.call<{ authorization_url: string; reference: string; access_code: string }>("POST", "/transaction/initialize", {
      email: input.email,
      amount: input.amount,
      currency: input.currency,
      reference: input.reference,
      callback_url: input.callbackUrl,
      metadata: input.metadata,
      // Subscriptions take cards only (only a card can be charged again later); one-off top-ups take any channel.
      ...(input.cardOnly === false ? {} : { channels: ["card"] }),
    });
  }

  verify(reference: string) {
    return this.call<PaystackTransaction>("GET", `/transaction/verify/${encodeURIComponent(reference)}`);
  }

  /** Charges a saved card. The result may be success, failed, or still pending (then a webhook follows). */
  chargeAuthorization(input: { email: string; amount: number; currency: string; authorizationCode: string; reference: string; metadata: Record<string, unknown> }) {
    return this.call<PaystackTransaction>("POST", "/transaction/charge_authorization", {
      email: input.email,
      amount: input.amount,
      currency: input.currency,
      authorization_code: input.authorizationCode,
      reference: input.reference,
      metadata: JSON.stringify(input.metadata),
    });
  }

  refund(input: { reference: string; amount?: number; merchantNote?: string }) {
    return this.call<{ status: string }>("POST", "/refund", { transaction: input.reference, amount: input.amount, merchant_note: input.merchantNote });
  }

  /** Forgets a saved card on Paystack's side; it can never be charged again. */
  deactivateAuthorization(authorizationCode: string) {
    return this.call<unknown>("POST", "/customer/authorization/deactivate", { authorization_code: authorizationCode });
  }
}

export function verifyPaystackSignature(rawBody: string, signature: string | undefined, secretKey: string): boolean {
  if (!signature) return false;
  const expected = createHmac("sha512", secretKey).update(rawBody).digest("hex");
  const a = Buffer.from(expected);
  const b = Buffer.from(signature);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Metadata comes back as an object or a JSON string depending on how it was sent. */
export function metadataOf(tx: PaystackTransaction): Record<string, unknown> {
  if (!tx.metadata) return {};
  if (typeof tx.metadata === "string") {
    try {
      return JSON.parse(tx.metadata) as Record<string, unknown>;
    } catch {
      return {};
    }
  }
  return tx.metadata;
}

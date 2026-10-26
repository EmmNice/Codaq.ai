/**
 * Minimal Bachs client (https://docs.bachs.io). Only what Codaq uses: customers, hosted checkout
 * (with card saving), off-session charges on a saved card, payments, refunds and webhook
 * verification. The official @bachs/sdk doesn't cover customers, charges or refunds yet, so this
 * talks to the REST API directly.
 *
 * Conventions (Bachs API standards):
 *  - money is a decimal string in the currency's major unit ("20.00"); Codaq keeps integer minor
 *    units internally and converts at this boundary (toDecimal / toMinor),
 *  - every write carries an Idempotency-Key; a timeout or 5xx is an UNKNOWN outcome, never retried
 *    here with a new key (the caller reconciles first),
 *  - the key's prefix picks the host: sk_sandbox_ → sandbox-api.bachs.io, sk_live_ → api.bachs.io.
 */
import { createHmac, timingSafeEqual } from "node:crypto";

export class BachsError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly code: string,
    /** The write may have happened (timeout, network failure, 5xx). Reconcile before retrying. */
    public readonly outcomeUnknown = false,
  ) {
    super(message);
  }
}

export interface BachsCustomer {
  customer_id: string;
  email: string;
  name?: string | null;
  metadata?: Record<string, unknown>;
}

export interface BachsCheckout {
  checkout_id: string;
  checkout_url?: string;
  status: string;
  payment_status?: string | null;
  amount?: string;
  currency?: string;
  reference?: string | null;
  metadata?: Record<string, unknown> | null;
  customer?: { id?: string | null; email?: string | null } | null;
  charge?: BachsPayment | null;
  completed_at?: string | null;
}

export interface BachsPayment {
  payment_id: string;
  status: string;
  amount: string;
  amount_paid?: string | null;
  currency: string;
  reference?: string | null;
  checkout_id?: string | null;
  is_refundable?: boolean | null;
  payment_method?: string | null;
  meta?: Record<string, unknown> | null;
  message?: string | null;
  fees?: { amount?: string; currency?: string } | null;
  refunds?: string[] | null;
  completed_at?: string | null;
  created_at?: string;
}

export interface BachsPaymentMethod {
  id: string;
  customer_id: string;
  type: string;
  card_brand?: string;
  card_last4?: string;
  card_exp_month?: number;
  card_exp_year?: number;
  currency?: string;
  status: string;
  is_default?: boolean;
  created_at?: string;
}

export interface BachsRefund {
  refund_id: string;
  charge_id: string;
  reference: string;
  status: "processing" | "success" | "failed" | string;
  requested_amount: string;
  refunded_amount?: string | null;
}

/** Charge states that mean the money was collected (Bachs: fulfil on these). */
export const PAID_STATUSES = new Set(["succeeded", "overpaid"]);
/** Still in progress: wait for the webhook or check again later. */
export const PENDING_STATUSES = new Set(["created", "open", "processing", "pending"]);

/** Minor units → Bachs decimal string. */
export const toDecimal = (minor: number) => (minor / 100).toFixed(2);
/** Bachs decimal string → minor units (rounded to the cent). */
export const toMinor = (decimal: string | null | undefined) => Math.round(Number(decimal ?? 0) * 100);

export function baseUrlFor(key: string): string {
  if (process.env.BACHS_API_BASE) return process.env.BACHS_API_BASE;
  if (key.startsWith("sk_live_")) return "https://api.bachs.io";
  if (key.startsWith("sk_sandbox_")) return "https://sandbox-api.bachs.io";
  throw new BachsError("Unrecognised Bachs key (expected sk_live_… or sk_sandbox_…)", 0, "CONFIG");
}

export class Bachs {
  private readonly base: string;
  constructor(private readonly key: string) {
    this.base = baseUrlFor(key);
  }

  get mode(): "live" | "sandbox" {
    return this.key.startsWith("sk_live_") ? "live" : "sandbox";
  }

  private async call<T>(method: "GET" | "POST" | "PATCH" | "DELETE", path: string, body?: unknown, idempotencyKey?: string): Promise<T> {
    let res: Response;
    try {
      res = await fetch(`${this.base}${path}`, {
        method,
        headers: {
          authorization: `Bearer ${this.key}`,
          accept: "application/json",
          ...(body ? { "content-type": "application/json" } : {}),
          ...(idempotencyKey ? { "idempotency-key": idempotencyKey.slice(0, 255) } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(25_000),
      });
    } catch (e) {
      throw new BachsError(`Bachs unreachable: ${(e as Error).name}`, 0, "NETWORK", method !== "GET");
    }
    const json = (await res.json().catch(() => ({}))) as T & { detail?: unknown; error_code?: string };
    if (!res.ok) {
      const detail = typeof json.detail === "string" ? json.detail : `Bachs ${res.status}`;
      throw new BachsError(detail, res.status, json.error_code ?? `HTTP_${res.status}`, method !== "GET" && res.status >= 500);
    }
    return json;
  }

  createCustomer(input: { email: string; name?: string; metadata?: Record<string, string> }, idempotencyKey: string) {
    return this.call<BachsCustomer>("POST", "/v1/customers", { email: input.email, ...(input.name ? { name: input.name } : {}), ...(input.metadata ? { metadata: input.metadata } : {}) }, idempotencyKey);
  }

  /** Hosted checkout for a raw amount. `saveCard` keeps the card for later off-session charges. */
  createCheckout(
    input: {
      amountMinor: number;
      currency: string;
      customerId: string;
      reference: string;
      successUrl: string;
      cancelUrl: string;
      metadata: Record<string, string>;
      saveCard: boolean;
      /** Payment method corridors to offer (cards only when the card must be saved). */
      methods?: string[];
    },
    idempotencyKey: string,
  ) {
    return this.call<BachsCheckout & { checkout_url: string }>(
      "POST",
      "/v1/checkout-sessions",
      {
        pricing: { currency: input.currency, amount: toDecimal(input.amountMinor) },
        customer: { customer_id: input.customerId },
        save_payment_method: input.saveCard,
        ...(input.methods ? { payment_method_types: input.methods } : {}),
        success_url: input.successUrl,
        cancel_url: input.cancelUrl,
        reference: input.reference,
        metadata: input.metadata,
        expires_in_minutes: 60,
      },
      idempotencyKey,
    );
  }

  getCheckout(checkoutId: string) {
    return this.call<BachsCheckout>("GET", `/v1/checkout-sessions/${encodeURIComponent(checkoutId)}`);
  }

  getPayment(paymentId: string) {
    return this.call<BachsPayment>("GET", `/v1/payments/${encodeURIComponent(paymentId)}`);
  }

  async listCards(customerId: string): Promise<BachsPaymentMethod[]> {
    const r = await this.call<{ items: BachsPaymentMethod[] }>("GET", `/v1/customers/${encodeURIComponent(customerId)}/payment-methods`);
    return (r.items ?? []).filter((m) => m.type === "card" && m.status === "active");
  }

  removeCard(customerId: string, paymentMethodId: string) {
    return this.call<BachsPaymentMethod>("DELETE", `/v1/customers/${encodeURIComponent(customerId)}/payment-methods/${encodeURIComponent(paymentMethodId)}`);
  }

  /**
   * Off-session charge on a saved card. A declined card is a normal answer (status "failed"),
   * not an error. Use the same idempotency key to repeat the same charge safely.
   */
  charge(input: { customerId: string; paymentMethodId: string; amountMinor: number; currency: string; reference: string; description: string; metadata: Record<string, string> }, idempotencyKey: string) {
    return this.call<BachsPayment>(
      "POST",
      "/v1/charges",
      {
        customer: input.customerId,
        payment_method: input.paymentMethodId,
        amount: toDecimal(input.amountMinor),
        currency: input.currency,
        description: input.description,
        reference: input.reference,
        metadata: input.metadata,
      },
      idempotencyKey,
    );
  }

  /** Refunds a charge in full, or `amountMinor` of it (in the charge's settlement currency). One refund per charge. */
  refund(input: { chargeId: string; reference: string; amountMinor?: number; reason?: string }, idempotencyKey: string) {
    return this.call<BachsRefund>(
      "POST",
      "/v1/refunds",
      { charge_id: input.chargeId, reference: input.reference, ...(input.amountMinor ? { amount: toDecimal(input.amountMinor) } : {}), ...(input.reason ? { reason: input.reason.slice(0, 255) } : {}) },
      idempotencyKey,
    );
  }

  getRefund(refundId: string) {
    return this.call<BachsRefund>("GET", `/v1/refunds/${encodeURIComponent(refundId)}`);
  }

  listWebhookEndpoints() {
    return this.call<{ items: { endpoint_id: string; url: string; enabled: boolean; event_types: string[] }[] }>("GET", "/v1/webhooks/endpoints");
  }

  /**
   * Creates the endpoint and returns its signing secret. Bachs may or may not include the secret in
   * the create/rotate response, so it is read from GET …/secret when missing.
   */
  async createWebhookEndpoint(input: { name: string; url: string; eventTypes: string[] }) {
    const ep = await this.call<{ endpoint_id: string; signing_secret?: string; secret?: string }>("POST", "/v1/webhooks/endpoints", { name: input.name, url: input.url, event_types: input.eventTypes, event_source: "account" });
    return { endpoint_id: ep.endpoint_id, signing_secret: ep.signing_secret ?? ep.secret ?? (await this.webhookSecret(ep.endpoint_id)) };
  }

  /** Rotates the signing secret (Bachs keeps the old one valid for a while) and returns the new one. */
  async rotateWebhookSecret(endpointId: string) {
    const ep = await this.call<{ endpoint_id: string; signing_secret?: string; secret?: string }>("POST", `/v1/webhooks/endpoints/${encodeURIComponent(endpointId)}/rotate-secret`, {});
    return { endpoint_id: endpointId, signing_secret: ep.signing_secret ?? ep.secret ?? (await this.webhookSecret(endpointId)) };
  }

  /** The endpoint's current signing secret (whsec_…). */
  async webhookSecret(endpointId: string): Promise<string> {
    const r = await this.call<{ secret?: string; signing_secret?: string }>("GET", `/v1/webhooks/endpoints/${encodeURIComponent(endpointId)}/secret`);
    return r.secret ?? r.signing_secret ?? "";
  }
}

export interface BachsEvent {
  id: string;
  type: string;
  created_at: string;
  organization_id: string;
  data: Record<string, unknown>;
}

/**
 * Verifies a Bachs webhook (same rules as the official SDK's constructEvent): HMAC-SHA256 of
 * "<timestamp>.<raw body>" with the endpoint's signing secret, X-Bachs-Signature-V2 preferred
 * (any v1= value may match, which keeps deliveries valid while a secret is rotated), timestamps
 * older or newer than `toleranceSeconds` refused (replay protection). Returns the parsed event,
 * or null when it can't be trusted.
 */
export function verifyBachsWebhook(rawBody: string, headers: Record<string, string | undefined>, secret: string, toleranceSeconds = 300, nowMs = Date.now()): BachsEvent | null {
  if (!secret) return null;
  const h = (name: string) => {
    const found = Object.entries(headers).filter(([k]) => k.toLowerCase() === name.toLowerCase());
    return found.length === 1 ? found[0]![1] : undefined;
  };
  let timestamp: string | undefined;
  let signatures: string[] = [];
  const v2 = h("x-bachs-signature-v2");
  if (v2 !== undefined) {
    const parts = v2.split(",").map((p) => p.trim());
    const ts = parts.filter((p) => p.startsWith("t="));
    if (ts.length !== 1) return null;
    timestamp = ts[0]!.slice(2);
    signatures = parts.filter((p) => p.startsWith("v1=")).map((p) => p.slice(3));
  } else {
    timestamp = h("x-bachs-timestamp");
    const s = h("x-bachs-signature");
    signatures = s ? [s] : [];
  }
  if (!timestamp || !/^\d{1,12}$/.test(timestamp)) return null;
  if (Math.abs(nowMs / 1000 - Number(timestamp)) > toleranceSeconds) return null;
  const expected = createHmac("sha256", secret).update(`${timestamp}.`, "utf8").update(rawBody, "utf8").digest();
  const ok = signatures.some((s) => /^[a-fA-F0-9]{64}$/.test(s) && timingSafeEqual(expected, Buffer.from(s, "hex")));
  if (!ok) return null;
  try {
    const e = JSON.parse(rawBody) as BachsEvent;
    return e && typeof e.id === "string" && typeof e.type === "string" && e.data && typeof e.data === "object" ? e : null;
  } catch {
    return null;
  }
}

/** The events Codaq subscribes to (scripts/bachs-webhook.ts registers them). */
export const BACHS_EVENTS = ["checkout.completed", "collection.succeeded", "collection.failed", "refund.paid", "refund.failed", "dispute.created", "dispute.updated"] as const;

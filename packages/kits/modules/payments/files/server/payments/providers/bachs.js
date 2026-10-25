// Bachs (https://docs.bachs.io): hosted checkout, server-side verification, signed webhooks, refunds.
// Amounts: Bachs takes decimal strings in the major unit ("1500.00"); this app keeps integer minor
// units and converts exactly at this boundary (no floats).
// Webhooks: X-Bachs-Signature-V2 = "t=<unix>,v1=<hex>", HMAC-SHA256 of "<t>.<raw body>" with the
// endpoint's signing secret (BACHS_WEBHOOK_SECRET); older than 5 minutes is refused (replays).
// Codaq module: payments.
import { createHmac } from "node:crypto";
import { fromMajor, toMajorString } from "../../../shared/money.js";
import { baseUrl, webhookSecret } from "../config.js";
import { callProvider, safeEqual } from "./common.js";

const PAID = new Set(["succeeded", "overpaid"]);
const PENDING = new Set(["created", "open", "processing", "pending"]);
const TOLERANCE_SEC = 300;

function status(checkout) {
  const charge = checkout?.charge;
  if (charge && PAID.has(charge.status)) return "success";
  if (checkout?.status === "open" || (charge && PENDING.has(charge.status))) return "pending";
  if (checkout?.status === "expired" || checkout?.status === "cancelled") return "abandoned";
  return charge ? "failed" : "pending";
}

/** Verifies a delivery; returns true only for a fresh, correctly signed body. */
export function verifyBachsSignature(rawBody, headers, secret, nowMs = Date.now()) {
  if (!secret) return false;
  const header = headers["x-bachs-signature-v2"];
  if (typeof header !== "string") return false;
  const parts = header.split(",").map((p) => p.trim());
  const ts = parts.filter((p) => p.startsWith("t=")).map((p) => p.slice(2));
  if (ts.length !== 1 || !/^\d{1,12}$/.test(ts[0])) return false;
  if (Math.abs(nowMs / 1000 - Number(ts[0])) > TOLERANCE_SEC) return false;
  const expected = createHmac("sha256", secret).update(`${ts[0]}.`).update(rawBody).digest("hex");
  // Any v1= may match, so deliveries stay valid while a secret is being rotated.
  return parts.filter((p) => p.startsWith("v1=")).some((p) => safeEqual(expected, p.slice(3).toLowerCase()));
}

export function bachs(key) {
  const url = (path) => `${baseUrl("bachs", key)}${path}`;
  return {
    id: "bachs",

    async initialize({ reference, amountMinor, currency, email, name, callbackUrl, metadata }) {
      const back = `${callbackUrl}${callbackUrl.includes("?") ? "&" : "?"}reference=${encodeURIComponent(reference)}`;
      const r = await callProvider("bachs", url("/v1/checkout-sessions"), {
        key,
        method: "POST",
        idempotencyKey: `checkout-${reference}`,
        body: {
          pricing: { currency, amount: toMajorString(amountMinor, currency) },
          // Without an email the hosted page asks the buyer for one (Bachs refuses made-up addresses).
          ...(email ? { customer: { email, ...(name ? { name } : {}) } } : {}),
          success_url: back,
          cancel_url: back,
          reference,
          metadata: metadata ?? {},
          expires_in_minutes: 60,
        },
      });
      return { authorizationUrl: r.checkout_url, providerCheckoutId: r.checkout_id };
    },

    /** The truth about a payment, read from Bachs (never from the browser or the webhook body). */
    async verify(reference, { providerCheckoutId } = {}) {
      if (!providerCheckoutId) return { status: "pending", amountMinor: NaN, currency: null, reference, providerTransactionId: null, paidAt: null, channel: null };
      const c = await callProvider("bachs", url(`/v1/checkout-sessions/${encodeURIComponent(providerCheckoutId)}`), { key });
      return {
        status: status(c),
        // What the checkout was priced at: with local pricing the buyer may pay in their own
        // currency, and Bachs converts. The charge must have succeeded for it to count.
        amountMinor: c.amount === undefined ? NaN : fromMajor(c.amount, c.currency),
        currency: c.currency,
        reference: c.reference ?? null,
        providerTransactionId: c.charge?.payment_id ?? null,
        paidAt: c.charge?.completed_at ?? c.completed_at ?? null,
        channel: c.charge?.payment_method ?? c.payment_method ?? null,
      };
    },

    verifyWebhook(rawBody, headers) {
      return verifyBachsSignature(rawBody, headers, webhookSecret());
    },

    /** { eventId, kind: "charge" | "refund" | "other", reference, checkoutId, refundId, refundStatus } */
    parseWebhook(body) {
      const d = body?.data ?? {};
      const type = String(body?.type ?? "");
      const kind = type === "checkout.completed" || type === "collection.succeeded" || type === "collection.failed" ? "charge" : type.startsWith("refund.") ? "refund" : "other";
      return {
        eventId: typeof body?.id === "string" ? body.id : "",
        kind,
        // A charge event's reference is ours; a refund's reference is the refund's own.
        reference: kind === "charge" && typeof d.reference === "string" ? d.reference : null,
        checkoutId: typeof d.checkout_id === "string" ? d.checkout_id : null,
        refundId: typeof d.refund_id === "string" ? d.refund_id : null,
        refundStatus: type === "refund.paid" ? "processed" : type === "refund.failed" ? "failed" : null,
      };
    },

    /** Bachs allows one refund per payment: the whole payment (amountMinor omitted) or part of it. */
    async refund({ reference, providerTransactionId, amountMinor, currency, full, idempotencyKey }) {
      if (!providerTransactionId) throw new Error("Bachs refunds need the charge id");
      const r = await callProvider("bachs", url("/v1/refunds"), {
        key,
        method: "POST",
        idempotencyKey: `refund-${idempotencyKey}`,
        body: { charge_id: providerTransactionId, reference: `${reference}-rf`, ...(full ? {} : { amount: toMajorString(amountMinor, currency) }) },
      });
      return { providerRefundId: r.refund_id ?? null, status: r.status === "success" ? "processed" : r.status === "failed" ? "failed" : "pending" };
    },
  };
}

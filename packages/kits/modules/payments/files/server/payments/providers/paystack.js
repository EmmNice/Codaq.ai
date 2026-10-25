// Paystack: amounts are in the currency's subunit (kobo, pesewas, cents), so minor units go as-is.
// Webhooks: HMAC-SHA512 of the raw body with the secret key, hex, in x-paystack-signature.
// Codaq module: payments.
import { createHmac } from "node:crypto";
import { baseUrl } from "../config.js";
import { callProvider, safeEqual } from "./common.js";

const STATUS = { success: "success", failed: "failed", abandoned: "abandoned", reversed: "refunded" };

export function paystack(key) {
  const url = (path) => `${baseUrl("paystack")}${path}`;
  return {
    id: "paystack",

    async initialize({ reference, amountMinor, currency, email, callbackUrl, metadata }) {
      const r = await callProvider("paystack", url("/transaction/initialize"), {
        key,
        method: "POST",
        body: { reference, amount: amountMinor, currency, email, callback_url: callbackUrl, metadata: JSON.stringify(metadata ?? {}) },
      });
      return { authorizationUrl: r.data.authorization_url };
    },

    async verify(reference) {
      const r = await callProvider("paystack", url(`/transaction/verify/${encodeURIComponent(reference)}`), { key });
      const d = r.data ?? {};
      return {
        status: STATUS[d.status] ?? "pending",
        amountMinor: Number(d.amount),
        currency: d.currency,
        reference: d.reference,
        providerTransactionId: d.id === undefined ? null : String(d.id),
        paidAt: d.paid_at ?? null,
        channel: d.channel ?? null,
      };
    },

    verifyWebhook(rawBody, headers) {
      const signature = headers["x-paystack-signature"];
      if (!signature || !key) return false;
      const expected = createHmac("sha512", key).update(rawBody).digest("hex");
      return safeEqual(expected, signature);
    },

    /** { eventId, kind: "charge" | "refund" | "other", reference } from a verified webhook body. */
    parseWebhook(body) {
      const d = body?.data ?? {};
      const kind = body?.event === "charge.success" ? "charge" : String(body?.event ?? "").startsWith("refund.") ? "refund" : "other";
      const reference = kind === "refund" ? d.transaction_reference ?? d.transaction?.reference : d.reference;
      return { eventId: `${body?.event}:${d.id ?? d.reference ?? ""}`, kind, reference: reference ?? null };
    },

    async refund({ reference, amountMinor }) {
      const r = await callProvider("paystack", url("/refund"), { key, method: "POST", body: { transaction: reference, amount: amountMinor } });
      return { providerRefundId: r.data?.id === undefined ? null : String(r.data.id), status: r.data?.status === "processed" ? "processed" : "pending" };
    },
  };
}

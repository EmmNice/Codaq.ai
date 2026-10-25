// Flutterwave (v3 API): amounts are in major units, so minor units are converted exactly (no floats).
// Webhooks: the "secret hash" set in the dashboard arrives in verif-hash; newer deliveries also sign
// the raw body with HMAC-SHA256 (base64) in flutterwave-signature. Either must match.
// Codaq module: payments.
import { createHmac } from "node:crypto";
import { fromMajor, toMajorString } from "../../../shared/money.js";
import { baseUrl } from "../config.js";
import { callProvider, safeEqual } from "./common.js";

const STATUS = { successful: "success", failed: "failed", cancelled: "abandoned" };

export function flutterwave(key) {
  const url = (path) => `${baseUrl("flutterwave")}${path}`;
  const webhookHash = () => process.env.FLUTTERWAVE_WEBHOOK_HASH?.trim();
  return {
    id: "flutterwave",

    async initialize({ reference, amountMinor, currency, email, phone, name, callbackUrl, metadata, description }) {
      const r = await callProvider("flutterwave", url("/payments"), {
        key,
        method: "POST",
        body: {
          tx_ref: reference,
          amount: toMajorString(amountMinor, currency),
          currency,
          redirect_url: callbackUrl,
          customer: { email, phonenumber: phone ?? undefined, name: name ?? undefined },
          customizations: { title: description ?? "Payment" },
          meta: metadata ?? {},
        },
      });
      return { authorizationUrl: r.data.link };
    },

    async verify(reference) {
      const r = await callProvider("flutterwave", url(`/transactions/verify_by_reference?tx_ref=${encodeURIComponent(reference)}`), { key });
      const d = r.data ?? {};
      return {
        status: STATUS[d.status] ?? "pending",
        amountMinor: d.amount === undefined ? NaN : fromMajor(d.amount, d.currency),
        currency: d.currency,
        reference: d.tx_ref,
        providerTransactionId: d.id === undefined ? null : String(d.id),
        paidAt: d.created_at ?? null,
        channel: d.payment_type ?? null,
      };
    },

    verifyWebhook(rawBody, headers) {
      const secret = webhookHash();
      if (!secret) return false;
      const signature = headers["flutterwave-signature"];
      if (signature) return safeEqual(createHmac("sha256", secret).update(rawBody).digest("base64"), signature);
      return safeEqual(secret, headers["verif-hash"]);
    },

    parseWebhook(body) {
      const d = body?.data ?? {};
      const event = body?.event ?? body?.type ?? "";
      const kind = event === "charge.completed" ? "charge" : /refund/.test(event) ? "refund" : "other";
      return { eventId: `${event}:${d.id ?? d.tx_ref ?? ""}`, kind, reference: d.tx_ref ?? null };
    },

    async refund({ providerTransactionId, amountMinor, currency }) {
      if (!providerTransactionId) throw new Error("Flutterwave refunds need the transaction id");
      const r = await callProvider("flutterwave", url(`/transactions/${encodeURIComponent(providerTransactionId)}/refund`), {
        key,
        method: "POST",
        body: { amount: toMajorString(amountMinor, currency) },
      });
      return { providerRefundId: r.data?.id === undefined ? null : String(r.data.id), status: r.data?.status === "completed" ? "processed" : "pending" };
    },
  };
}

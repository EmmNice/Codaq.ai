// Test-mode checkout used when no provider key is set, so the whole flow (checkout → return →
// server verification → fulfilment) can be tried without an account. Refused in live mode.
// Codaq module: payments.
import { apiUrl, paymentsMode } from "../config.js";

const results = new Map(); // reference → { status, amountMinor, currency }

export function mock(providerId) {
  if (paymentsMode() === "live") throw new Error("The test checkout is not available in live mode.");
  return {
    id: providerId,
    mock: true,

    async initialize({ reference, amountMinor, currency, callbackUrl }) {
      results.set(reference, { status: "pending", amountMinor, currency, callbackUrl });
      return { authorizationUrl: `${apiUrl()}/api/payments/test-checkout/${encodeURIComponent(reference)}` };
    },

    async verify(reference) {
      const r = results.get(reference);
      return {
        status: r?.status ?? "pending",
        amountMinor: r?.amountMinor ?? NaN,
        currency: r?.currency,
        reference,
        providerTransactionId: r ? `test_${reference}` : null,
        paidAt: r?.status === "success" ? new Date().toISOString() : null,
        channel: "test",
      };
    },

    verifyWebhook: () => false,
    parseWebhook: () => ({ eventId: "", kind: "other", reference: null }),
    async refund() {
      return { providerRefundId: `test_refund_${Date.now()}`, status: "processed" };
    },

    /** Used by the test checkout page. */
    complete(reference, outcome) {
      const r = results.get(reference);
      if (!r) return null;
      r.status = outcome === "success" ? "success" : "abandoned";
      return r.callbackUrl;
    },
    peek: (reference) => results.get(reference),
  };
}

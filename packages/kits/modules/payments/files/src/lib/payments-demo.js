// Demo payments (no server): a simulated checkout page in the app, clearly labelled.
// Mirrors the server: the amount comes from resolveCharge, never from the caller.
// Codaq module: payments.
import { demoError, demoRoute, demoTable } from "./demo.js";

export function registerPaymentDemo({ resolveCharge, onPaid = () => {} }) {
  const payments = demoTable("payments", []);

  demoRoute("POST", "/api/payments/checkout", async ({ body, token }) => {
    const charge = await resolveCharge({ purpose: body.purpose, purposeId: body.purposeId, token });
    if (!charge || !Number.isSafeInteger(charge.amountMinor) || charge.amountMinor <= 0) throw demoError(400, "INVALID_AMOUNT", "Nothing to pay.");
    const reference = `pay_${Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(16).padStart(2, "0")).join("")}`;
    payments.insert({ id: reference, reference, status: "pending", purpose: body.purpose, purposeId: body.purposeId, userId: charge.userId ?? null, amountMinor: charge.amountMinor, currency: charge.currency ?? "NGN", description: charge.description ?? "" });
    return { reference, authorizationUrl: `#/demo-checkout/${reference}`, provider: "demo", mode: "test", testCheckout: true };
  });

  demoRoute("GET", "/api/payments/:reference", ({ params }) => {
    const p = payments.get(params.reference);
    if (!p) throw demoError(404, "PAYMENT_NOT_FOUND", "Payment not found.");
    return { reference: p.reference, status: p.status, amountMinor: p.amountMinor, currency: p.currency, purpose: p.purpose, purposeId: p.purposeId, description: p.description };
  });

  demoRoute("POST", "/api/payments/demo/:reference", async ({ params, body }) => {
    const p = payments.get(params.reference);
    if (!p || p.status !== "pending") throw demoError(404, "PAYMENT_NOT_FOUND", "Payment not found.");
    const status = body.outcome === "success" ? "success" : "abandoned";
    payments.update(p.reference, { status, paidAt: status === "success" ? new Date().toISOString() : null });
    if (status === "success") await onPaid(payments.get(p.reference));
    return { status };
  });
}

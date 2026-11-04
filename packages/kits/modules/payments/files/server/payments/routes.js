// HTTP routes for payments. Wire them in server/index.js:
//
//   registerPaymentRoutes(app, {
//     // Works out what to charge from YOUR data (never from the request's amount):
//     resolveCharge: async (req, { purpose, purposeId }) => ({ amountMinor, currency, description, email, phone, name }),
//     requireAdmin,                   // middleware for refunds and the payments list
//   });
//   onPaid(async (payment) => { /* mark the order paid, send a receipt */ });
//
// Codaq module: payments.
import { HttpError } from "../lib/http.js";
import { hit } from "../lib/rate-limit.js";
import { PROVIDERS, paymentsMode } from "./config.js";
import { createCheckout, getPayment, handleWebhook, listPayments, provider, refundPayment, verifyPayment } from "./service.js";

const publicView = (p) => ({
  reference: p.reference,
  status: p.status,
  amountMinor: p.amountMinor,
  currency: p.currency,
  purpose: p.purpose,
  purposeId: p.purposeId,
  paidAt: p.paidAt,
});

const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

export function registerPaymentRoutes(app, { resolveCharge, requireAdmin, currentUser = async () => null }) {
  if (typeof resolveCharge !== "function") throw new Error("registerPaymentRoutes needs resolveCharge (the server decides the amount)");
  if (typeof requireAdmin !== "function") throw new Error("registerPaymentRoutes needs requireAdmin (refunds are admin-only)");

  app.post("/api/payments/checkout", async (req) => {
    await hit(`checkout:${req.ip}`, { limit: 30, windowSec: 600 });
    const { purpose, purposeId, provider: providerId } = req.body ?? {};
    if (typeof purpose !== "string" || !/^[a-z_]{2,30}$/.test(purpose)) throw new HttpError(400, "INVALID_PURPOSE", "Unknown purchase.");
    if (typeof purposeId !== "string" || purposeId.length > 80) throw new HttpError(400, "INVALID_PURPOSE", "Unknown purchase.");
    if (providerId !== undefined && !PROVIDERS.includes(providerId)) throw new HttpError(400, "UNKNOWN_PROVIDER", "Unknown payment provider.");
    const user = await currentUser(req);
    // Any "amount" in the request body is ignored on purpose.
    const charge = await resolveCharge(req, { purpose, purposeId, user });
    return createCheckout({ ...charge, providerId, purpose, purposeId, userId: user?.id ?? null });
  });

  // The return page calls this; the answer always comes from the provider, never from the URL.
  app.get("/api/payments/:reference", async (req) => {
    await hit(`verify:${req.ip}`, { limit: 120, windowSec: 600 });
    if (!/^pay_[0-9a-f]{24}$/.test(req.params.reference)) throw new HttpError(404, "PAYMENT_NOT_FOUND", "Payment not found.");
    return publicView(await verifyPayment(req.params.reference));
  });

  app.post("/api/payments/webhooks/:provider", async (req, res) => {
    const r = await handleWebhook(req.params.provider, req.rawBody ?? Buffer.alloc(0), req.headers);
    res.json(r.status, r.body);
  });

  app.get("/api/admin/payments", requireAdmin, async (req) => ({
    payments: await listPayments({ status: req.query.status, purpose: req.query.purpose, limit: Number(req.query.limit ?? 50) }),
    mode: paymentsMode(),
  }));

  app.post("/api/admin/payments/:reference/refunds", requireAdmin, async (req) => {
    const amountMinor = req.body?.amountMinor === undefined ? undefined : Number(req.body.amountMinor);
    if (amountMinor !== undefined && !Number.isSafeInteger(amountMinor)) throw new HttpError(400, "INVALID_AMOUNT", "amountMinor must be a whole number.");
    return refundPayment(req.params.reference, {
      amountMinor,
      idempotencyKey: String(req.headers["idempotency-key"] ?? ""),
      reason: typeof req.body?.reason === "string" ? req.body.reason.slice(0, 200) : undefined,
      actor: req.user?.id,
    });
  });

  // Test mode only: a simple checkout page standing in for the provider when no key is set.
  if (paymentsMode() === "test") {
    app.get("/api/payments/test-checkout/:reference", async (req, res) => {
      await hit(`test-checkout:${req.ip}`, { limit: 60, windowSec: 600 });
      const payment = await getPayment(req.params.reference);
      const p = payment && provider(payment.provider);
      if (!payment || !p?.mock) throw new HttpError(404, "NOT_FOUND", "Not found.");
      const amount = new Intl.NumberFormat("en-NG", { style: "currency", currency: payment.currency }).format(payment.amountMinor / 100);
      const action = `/api/payments/test-checkout/${encodeURIComponent(payment.reference)}`;
      res.html(
        200,
        `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><title>Test checkout</title>
<body style="font:16px system-ui;max-width:420px;margin:40px auto;padding:0 16px;color:#111">
<p style="background:#fef3c7;padding:8px 12px;border-radius:8px">Test mode: no real money moves.</p>
<h1 style="font-size:22px">Pay ${escapeHtml(amount)}</h1><p>${escapeHtml(payment.description ?? payment.purpose)}</p>
<form method="post" action="${action}"><input type="hidden" name="outcome" value="success">
<button style="width:100%;padding:14px;border:0;border-radius:10px;background:#16a34a;color:#fff;font-size:16px">Pay (test)</button></form>
<form method="post" action="${action}" style="margin-top:12px"><input type="hidden" name="outcome" value="cancel">
<button style="width:100%;padding:12px;border:1px solid #ccc;border-radius:10px;background:#fff">Cancel</button></form></body>`,
      );
    });
    app.post("/api/payments/test-checkout/:reference", async (req, res) => {
      await hit(`test-checkout:${req.ip}`, { limit: 60, windowSec: 600 });
      const payment = await getPayment(req.params.reference);
      const p = payment && provider(payment.provider);
      if (!payment || !p?.mock) throw new HttpError(404, "NOT_FOUND", "Not found.");
      const outcome = new URLSearchParams(req.rawBody?.toString("utf8") ?? "").get("outcome");
      const back = p.complete(payment.reference, outcome === "success" ? "success" : "cancel");
      res.redirect(`${back}${back.includes("?") ? "&" : "?"}reference=${encodeURIComponent(payment.reference)}`, 303);
    });
  }
}

// Payments: checkout, server-side verification, idempotent webhooks, fulfilment exactly once, refunds.
// Rules this file enforces:
//  - the amount always comes from the server (never from the browser),
//  - a payment counts only after the provider's API confirms it with the same amount and currency,
//  - every webhook is signature-checked and processed once (payment_events primary key),
//  - fulfilment (onPaid) runs once per payment, and is retried if it failed.
// Codaq module: payments.
import { randomBytes, randomUUID } from "node:crypto";
import { isCurrency } from "../../shared/money.js";
import { normalizeEmail, normalizePhone } from "../../shared/validation.js";
import { HttpError } from "../lib/http.js";
import { nowIso, query, toInt, tx } from "../lib/sql.js";
import { PAYABLE_CURRENCIES, PaymentConfigError, PROVIDERS, callbackUrl as defaultCallback, defaultProvider, paymentsMode, secretKey } from "./config.js";
import { bachs } from "./providers/bachs.js";
import { mock } from "./providers/mock.js";
import { ProviderError } from "./providers/common.js";

const FACTORIES = { bachs };

/** Bachs caps a single payment per method (for example USD 500 on a card): say so plainly. */
function limitError(e) {
  if (!(e instanceof ProviderError)) return null;
  if (e.code === "DEPOSIT_LIMIT_EXCEEDED" || (e.status === 400 && /\blimit\b/i.test(e.message))) {
    return new HttpError(400, "AMOUNT_TOO_LARGE", "This amount is above what can be paid in one go. Try a smaller amount or another payment method.");
  }
  return null;
}
const mocks = {};

export function provider(id) {
  if (!PROVIDERS.includes(id)) throw new HttpError(400, "UNKNOWN_PROVIDER", "Unknown payment provider.");
  let key;
  try {
    key = secretKey(id);
  } catch (e) {
    if (e instanceof PaymentConfigError) throw new HttpError(503, "PAYMENTS_NOT_CONFIGURED", e.message);
    throw e;
  }
  if (key) return FACTORIES[id](key);
  return (mocks[id] ??= mock(id));
}

const newReference = () => `pay_${randomBytes(12).toString("hex")}`;

function rowToPayment(r) {
  if (!r) return null;
  return {
    id: r.id,
    reference: r.reference,
    provider: r.provider,
    purpose: r.purpose,
    purposeId: r.purpose_id,
    userId: r.user_id,
    amountMinor: toInt(r.amount_minor),
    refundedMinor: toInt(r.refunded_minor),
    currency: r.currency,
    status: r.status,
    providerTransactionId: r.provider_transaction_id,
    providerCheckoutId: r.provider_checkout_id ?? null,
    channel: r.channel,
    customerEmail: r.customer_email,
    customerPhone: r.customer_phone,
    description: r.description,
    metadata: r.metadata ? JSON.parse(r.metadata) : {},
    failureReason: r.failure_reason,
    createdAt: new Date(r.created_at).toISOString(),
    paidAt: r.paid_at ? new Date(r.paid_at).toISOString() : null,
    fulfilledAt: r.fulfilled_at ? new Date(r.fulfilled_at).toISOString() : null,
  };
}

export async function getPayment(reference) {
  return rowToPayment((await query("SELECT * FROM payments WHERE reference = $1", [reference]))[0]);
}

export async function listPayments({ purpose, purposeId, status, limit = 50 } = {}) {
  // One fixed statement: unset filters are NULL and match everything.
  const rows = await query(
    `SELECT * FROM payments
     WHERE ($1::text IS NULL OR purpose = $1) AND ($2::text IS NULL OR purpose_id = $2) AND ($3::text IS NULL OR status = $3)
     ORDER BY created_at DESC LIMIT $4`,
    [purpose ?? null, purposeId ?? null, status ?? null, Math.max(1, Math.min(200, Number(limit) || 50))],
  );
  return rows.map(rowToPayment);
}

/**
 * Starts a checkout for an amount the server worked out. Returns the provider page to send the
 * customer to. `purpose`/`purposeId` link the payment to what it pays for (e.g. "order", "ord_123").
 */
export async function createCheckout({ providerId = defaultProvider(), purpose, purposeId, amountMinor, currency = "NGN", email, phone, name, description, metadata, userId, callbackUrl }) {
  if (!Number.isSafeInteger(amountMinor) || amountMinor <= 0) throw new HttpError(400, "INVALID_AMOUNT", "The amount to pay must be more than zero.");
  if (!isCurrency(currency) || !PAYABLE_CURRENCIES.includes(currency)) throw new HttpError(400, "INVALID_CURRENCY", `Online payments are available in ${PAYABLE_CURRENCIES.join(", ")}.`);
  if (!purpose || !purposeId) throw new Error("createCheckout needs purpose and purposeId");
  const cleanPhone = phone ? normalizePhone(phone) : null;
  // No email (a customer who signed up with a phone)? The payment page asks for one: Bachs sends
  // the payment to a real inbox, so never make one up.
  const cleanEmail = normalizeEmail(email) ?? null;

  const p = provider(providerId);
  const reference = newReference();
  const now = nowIso();
  await query(
    `INSERT INTO payments (id, reference, provider, purpose, purpose_id, user_id, amount_minor, currency, status, customer_email, customer_phone, description, metadata, created_at, updated_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'pending',$9,$10,$11,$12,$13,$13)`,
    [randomUUID(), reference, providerId, purpose, String(purposeId), userId ?? null, amountMinor, currency, cleanEmail, cleanPhone, description ?? null, JSON.stringify(metadata ?? {}), now],
  );
  try {
    const { authorizationUrl, providerCheckoutId } = await p.initialize({
      reference,
      amountMinor,
      currency,
      email: cleanEmail,
      phone: cleanPhone,
      name,
      description,
      callbackUrl: callbackUrl ?? defaultCallback(),
      metadata: { purpose, purposeId: String(purposeId) },
    });
    if (providerCheckoutId) await query("UPDATE payments SET provider_checkout_id = $2 WHERE reference = $1", [reference, providerCheckoutId]);
    return { reference, authorizationUrl, provider: providerId, mode: paymentsMode(), testCheckout: Boolean(p.mock) };
  } catch (e) {
    await query("UPDATE payments SET status = 'failed', failure_reason = $2, updated_at = $3 WHERE reference = $1", [reference, "initialize_failed", nowIso()]);
    const limit = limitError(e);
    if (limit) throw limit;
    if (e instanceof ProviderError) throw new HttpError(502, "PAYMENT_PROVIDER_ERROR", "The payment provider couldn't start the checkout. Please try again.");
    throw e;
  }
}

/** Hooks the app registers: what happens when something is paid or refunded. */
const hooks = { onPaid: async () => {}, onRefunded: async () => {} };
export function onPaid(fn) {
  hooks.onPaid = fn;
}
export function onRefunded(fn) {
  hooks.onRefunded = fn;
}

async function fulfil(payment, log) {
  // Claim fulfilment so only one caller runs it; release the claim if it fails so it is retried.
  const claimed = await query("UPDATE payments SET fulfilled_at = $2 WHERE id = $1 AND fulfilled_at IS NULL AND status = 'success' RETURNING id", [payment.id, nowIso()]);
  if (!claimed.length) return false;
  try {
    await hooks.onPaid(payment);
    return true;
  } catch (e) {
    await query("UPDATE payments SET fulfilled_at = NULL WHERE id = $1", [payment.id]);
    log({ level: "error", msg: "payment fulfilment failed; will retry", reference: payment.reference, error: String(e?.message ?? e) });
    return false;
  }
}

/**
 * Asks the provider for the truth about a payment and records it. Safe to call any number of times
 * (from the return page, the webhook and the reconcile job).
 */
export async function verifyPayment(reference, { log = (x) => console.log(JSON.stringify(x)) } = {}) {
  const payment = await getPayment(reference);
  if (!payment) throw new HttpError(404, "PAYMENT_NOT_FOUND", "Payment not found.");
  if (["success", "refunded", "partially_refunded", "amount_mismatch"].includes(payment.status)) {
    if (payment.status === "success" && !payment.fulfilledAt) await fulfil(payment, log);
    return (await getPayment(reference)) ?? payment;
  }
  let result;
  try {
    result = await provider(payment.provider).verify(reference, { providerCheckoutId: payment.providerCheckoutId });
  } catch (e) {
    if (e instanceof ProviderError) throw new HttpError(502, "PAYMENT_PROVIDER_ERROR", "Couldn't check the payment with the provider yet. Please refresh in a moment.");
    throw e;
  }
  if (result.status === "success") {
    // The provider's amount and currency must match what we asked for, to the minor unit.
    if (result.amountMinor !== payment.amountMinor || result.currency !== payment.currency || (result.reference && result.reference !== reference)) {
      await query("UPDATE payments SET status = 'amount_mismatch', failure_reason = $2, updated_at = $3 WHERE id = $1 AND status = 'pending'", [
        payment.id,
        `provider reported ${result.amountMinor} ${result.currency}`,
        nowIso(),
      ]);
      log({ level: "warn", msg: "payment amount mismatch: not fulfilled", reference });
      return getPayment(reference);
    }
    const updated = await query(
      `UPDATE payments SET status = 'success', provider_transaction_id = $2, channel = $3, paid_at = $4, updated_at = $4
       WHERE id = $1 AND status IN ('pending','failed','abandoned') RETURNING *`,
      [payment.id, result.providerTransactionId, result.channel, nowIso()],
    );
    const current = rowToPayment(updated[0]) ?? (await getPayment(reference));
    if (current.status === "success") await fulfil(current, log);
    return getPayment(reference);
  }
  if (result.status === "failed" || result.status === "abandoned") {
    await query("UPDATE payments SET status = $2, updated_at = $3 WHERE id = $1 AND status = 'pending'", [payment.id, result.status, nowIso()]);
  }
  return getPayment(reference);
}

/**
 * Handles a provider webhook. The raw body is required: signatures are over the exact bytes.
 * Returns { status, body } for the HTTP response.
 */
export async function handleWebhook(providerId, rawBody, headers, { log = (x) => console.log(JSON.stringify(x)) } = {}) {
  if (!PROVIDERS.includes(providerId)) return { status: 404, body: { error: "NOT_FOUND" } };
  const p = provider(providerId);
  if (p.mock || !p.verifyWebhook(rawBody, headers)) {
    log({ level: "warn", msg: "webhook signature rejected", provider: providerId });
    return { status: 401, body: { error: "INVALID_SIGNATURE" } };
  }
  let body;
  try {
    body = JSON.parse(rawBody.toString("utf8"));
  } catch {
    return { status: 400, body: { error: "INVALID_JSON" } };
  }
  const event = p.parseWebhook(body);
  if (!event.eventId || event.kind === "other") return { status: 200, body: { ignored: true } };
  const id = `${providerId}:${event.eventId}`;
  const inserted = await query(
    "INSERT INTO payment_events (id, provider, reference, kind, received_at) VALUES ($1,$2,$3,$4,$5) ON CONFLICT (id) DO NOTHING RETURNING id",
    [id, providerId, event.reference, event.kind, nowIso()],
  );
  if (!inserted.length) return { status: 200, body: { duplicate: true } };
  try {
    if (event.kind === "charge") {
      const known = event.reference
        ? await getPayment(event.reference)
        : event.checkoutId
          ? rowToPayment((await query("SELECT * FROM payments WHERE provider_checkout_id = $1", [event.checkoutId]))[0])
          : null;
      // Never trust the webhook's amount: verifyPayment asks the provider's API.
      if (known) await verifyPayment(known.reference, { log });
    }
    if (event.kind === "refund" && event.refundId && event.refundStatus) await settleRefund(event.refundId, event.refundStatus);
    return { status: 200, body: { received: true } };
  } catch (e) {
    // Let the provider retry: forget the event so the retry is processed.
    await query("DELETE FROM payment_events WHERE id = $1", [id]);
    log({ level: "error", msg: "webhook processing failed", provider: providerId, error: String(e?.message ?? e) });
    return { status: 500, body: { error: "PROCESSING_FAILED" } };
  }
}

/**
 * Refunds all or part of a successful payment. The idempotency key makes retries safe: the same
 * key returns the same refund instead of refunding twice.
 */
export async function refundPayment(reference, { amountMinor, idempotencyKey, reason, actor }) {
  if (!idempotencyKey || !/^[\w-]{8,80}$/.test(idempotencyKey)) throw new HttpError(400, "IDEMPOTENCY_KEY_REQUIRED", "Send an Idempotency-Key header (8-80 letters, digits, - or _).");
  const existing = (await query("SELECT * FROM refunds WHERE idempotency_key = $1", [idempotencyKey]))[0];
  if (existing) return { refundId: existing.id, status: existing.status, amountMinor: toInt(existing.amount_minor), replayed: true };
  const payment = await getPayment(reference);
  if (!payment) throw new HttpError(404, "PAYMENT_NOT_FOUND", "Payment not found.");
  const remaining = payment.amountMinor - payment.refundedMinor;
  const amount = amountMinor ?? remaining;
  if (!Number.isSafeInteger(amount) || amount <= 0) throw new HttpError(400, "INVALID_AMOUNT", "Refund amount must be more than zero.");
  if (!["success", "partially_refunded"].includes(payment.status)) throw new HttpError(409, "NOT_REFUNDABLE", "Only successful payments can be refunded.");
  // Bachs takes one refund per payment (the whole amount or part of it).
  if (payment.refundedMinor > 0) throw new HttpError(409, "ALREADY_REFUNDED", "This payment has already been refunded once. Bachs allows one refund per payment.");

  const refundId = randomUUID();
  // Reserve the amount first, so two refunds can never exceed what was paid.
  const reserved = await tx(async (q) => {
    const rows = await q(
      `UPDATE payments SET refunded_minor = refunded_minor + $2, updated_at = $3
       WHERE id = $1 AND status IN ('success','partially_refunded') AND refunded_minor = 0 AND $2 <= amount_minor RETURNING refunded_minor, amount_minor`,
      [payment.id, amount, nowIso()],
    );
    if (!rows.length) return null;
    await q(
      `INSERT INTO refunds (id, payment_id, reference, idempotency_key, amount_minor, currency, status, reason, created_by, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,'pending',$7,$8,$9)`,
      [refundId, payment.id, reference, idempotencyKey, amount, payment.currency, reason ?? null, actor ?? null, nowIso()],
    );
    return rows[0];
  });
  if (!reserved) {
    if ((await getPayment(reference))?.refundedMinor > 0) throw new HttpError(409, "ALREADY_REFUNDED", "This payment has already been refunded once. Bachs allows one refund per payment.");
    throw new HttpError(409, "REFUND_TOO_LARGE", `At most ${remaining} can be refunded.`);
  }

  try {
    const r = await provider(payment.provider).refund({ reference, providerTransactionId: payment.providerTransactionId, amountMinor: amount, currency: payment.currency, full: amount === payment.amountMinor, idempotencyKey });
    const fully = toInt(reserved.refunded_minor) >= toInt(reserved.amount_minor);
    await tx(async (q) => {
      await q("UPDATE refunds SET status = $2, provider_refund_id = $3 WHERE id = $1", [refundId, r.status, r.providerRefundId]);
      await q("UPDATE payments SET status = $2, updated_at = $3 WHERE id = $1", [payment.id, fully ? "refunded" : "partially_refunded", nowIso()]);
    });
    await hooks.onRefunded({ ...payment, refundedMinor: toInt(reserved.refunded_minor) }, amount);
    return { refundId, status: r.status, amountMinor: amount };
  } catch (e) {
    // Give the reservation back so the refund can be tried again.
    await tx(async (q) => {
      await q("UPDATE payments SET refunded_minor = refunded_minor - $2 WHERE id = $1", [payment.id, amount]);
      await q("DELETE FROM refunds WHERE id = $1", [refundId]);
    });
    if (e instanceof ProviderError && e.code !== "NETWORK" && !(e.status >= 500)) throw new HttpError(502, "PAYMENT_PROVIDER_ERROR", "The payment provider refused the refund. Nothing was refunded.");
    if (e instanceof ProviderError) throw new HttpError(502, "PAYMENT_PROVIDER_ERROR", "Couldn't reach the payment provider. Try again with the same Idempotency-Key: it won't refund twice.");
    throw e;
  }
}

/** Re-checks payments still pending after `olderThanMin` minutes (run every few minutes). */
export async function reconcilePending({ olderThanMin = 10, limit = 50 } = {}) {
  const cutoff = new Date(Date.now() - olderThanMin * 60_000).toISOString();
  const rows = await query("SELECT reference FROM payments WHERE status = 'pending' AND created_at < $1 ORDER BY created_at LIMIT $2", [cutoff, limit]);
  for (const { reference } of rows) await verifyPayment(reference).catch(() => {});
  return rows.length;
}

/**
 * A refund's final result from the provider's webhook. A failed refund gives the amount back, so
 * the payment can be refunded again.
 */
export async function settleRefund(providerRefundId, outcome) {
  const r = (await query("SELECT * FROM refunds WHERE provider_refund_id = $1", [providerRefundId]))[0];
  if (!r || r.status === outcome || r.status === "failed") return false;
  if (outcome === "processed") {
    await query("UPDATE refunds SET status = 'processed' WHERE id = $1 AND status = 'pending'", [r.id]);
    return true;
  }
  await tx(async (q) => {
    const done = await q("UPDATE refunds SET status = 'failed' WHERE id = $1 AND status <> 'failed' RETURNING id", [r.id]);
    if (!done.length) return;
    await q(
      `UPDATE payments SET refunded_minor = refunded_minor - $2,
         status = CASE WHEN refunded_minor - $2 <= 0 THEN 'success' ELSE 'partially_refunded' END, updated_at = $3
       WHERE id = $1`,
      [r.payment_id, toInt(r.amount_minor), nowIso()],
    );
  });
  return true;
}

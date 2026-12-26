/**
 * Billing (Bachs). Customers pay the first period on Bachs's hosted page; their card is saved and
 * Codaq renews it (lib/subscriptions.ts). Credits are only granted for payments Codaq re-reads from
 * Bachs: on the return page (verify) and from the signed webhook, whichever comes first.
 */
import { notify } from "../lib/notifications.js";
import { PAID_PLANS, PAYG_TOPUP, PLANS, purchasedCreditKept, type PaidPlanId } from "@codaq/core";
import type { APIGatewayProxyEventV2 } from "aws-lambda";
import { z } from "zod";
import { GetCommand, PutCommand, QueryCommand } from "@aws-sdk/lib-dynamodb";
import { audit, fraudAlert } from "../lib/audit.js";
import { ddb, isConditionalFailure, ttlIn } from "../lib/db.js";
import { hit, HOUR } from "../lib/rate.js";
import { securityAlert, securityPolicy, signal } from "../lib/security.js";
import { env } from "../lib/env.js";
import { handler, HttpError, json, liveCaller, parseBody, type AuthedEvent } from "../lib/http.js";
import { BACHS_EVENTS, toMinor, verifyBachsWebhook } from "../lib/bachs.js";
import { appSecret } from "../lib/secrets.js";
import { clawbackRefund, getProfile } from "../lib/ledger.js";
import { platformConfig } from "../lib/platform-config.js";
import { revokeReferralForPayment } from "../lib/referrals.js";
import { bachs, checkCheckout, fromPayment, getSubscription, paymentsEnabled, quote, referenceForCheckout, removeCard, setCancelAtPeriodEnd, settlePayment, startCheckout, startTopUp } from "../lib/subscriptions.js";

const Checkout = z.object({ plan: z.enum(PAID_PLANS as [PaidPlanId, ...PaidPlanId[]]), interval: z.enum(["month", "year"]).default("month") });
const TopUp = z.object({ amountUsd: z.number().positive().max(PAYG_TOPUP.maxUsd) });
/** The return page sends Bachs's ?checkout_id=…; the mobile app sends the reference it started with. */
const Verify = z.union([z.object({ reference: z.string().regex(/^[\w.=-]{6,100}$/) }), z.object({ checkoutId: z.string().regex(/^chk_[\w]{6,80}$/) })]);

/** What the customer's billing page shows (the card is described, never exposed). */
async function billingView(sub: string) {
  const [s, profile, config] = await Promise.all([getSubscription(sub), getProfile(sub), platformConfig()]);
  return {
    paymentsEnabled: await paymentsEnabled(),
    payg: {
      /** Shown only to accounts that have or had a paid plan. */
      available: Boolean(s) || (profile ? profile.plan !== "FREE" : false),
      ...PAYG_TOPUP,
      /** Bought credit still on the balance. It never resets. */
      purchasedMicro: profile ? purchasedCreditKept(profile.purchasedMicro, profile.balanceMicro, profile.heldPurchasedMicro) : 0,
      currency: config.billingCurrency,
    },
    subscription: s && {
      plan: s.plan,
      planName: PLANS[s.plan].name,
      interval: s.interval,
      status: s.status,
      currency: s.currency,
      amountMinor: s.amountMinor,
      /** Set when a coming price change will be charged instead. */
      newPriceMicro: s.priceNotice && s.priceNotice.priceMicro !== s.priceMicro ? s.priceNotice.priceMicro : undefined,
      currentPeriodEnd: s.currentPeriodEnd,
      cancelAtPeriodEnd: s.cancelAtPeriodEnd,
      failedAttempts: s.failedAttempts,
      nextAttemptAt: s.nextAttemptAt,
      card: s.card && { brand: s.card.brand, last4: s.card.last4, expMonth: s.card.expMonth, expYear: s.card.expYear },
    },
  };
}

export const main = handler(async (event: AuthedEvent) => {
  const me = await liveCaller(event);
  const origin = env.allowedOrigins.find((o) => o === event.headers.origin) ?? env.allowedOrigins[0]!;

  switch (event.routeKey) {
    case "GET /billing":
      return json(200, await billingView(me.sub));

    case "GET /billing/quote": {
      const q = Checkout.parse(event.queryStringParameters ?? {});
      return json(200, await quote(q.plan, q.interval));
    }

    case "POST /billing/checkout": {
      await checkoutVelocity(me.sub);
      const body = parseBody(event, Checkout);
      return json(200, await startCheckout(me.sub, body.plan, body.interval, `${origin}/billing`));
    }

    // The return page confirms with Bachs straight away instead of waiting for the webhook.
    case "POST /billing/verify": {
      const body = parseBody(event, Verify);
      const reference = "reference" in body ? body.reference : await referenceForCheckout(body.checkoutId, me.sub);
      if (!reference) throw new HttpError(404, "NOT_FOUND");
      const tx = await checkCheckout(me.sub, reference);
      return json(200, { status: tx.status, ...(await billingView(me.sub)) });
    }

    case "POST /billing/topup": {
      await checkoutVelocity(me.sub);
      const { amountUsd } = parseBody(event, TopUp);
      return json(200, await startTopUp(me.sub, amountUsd, `${origin}/billing`));
    }

    case "POST /billing/cancel":
      await setCancelAtPeriodEnd(me.sub, true, me.sub);
      return json(200, await billingView(me.sub));

    case "POST /billing/resume":
      await setCancelAtPeriodEnd(me.sub, false, me.sub);
      return json(200, await billingView(me.sub));

    case "POST /billing/card/remove":
      await removeCard(me.sub, me.sub);
      return json(200, await billingView(me.sub));

    default:
      throw new HttpError(404, "NOT_FOUND");
  }
});

/** Many checkouts in an hour from one account is the card-testing pattern: slow it down. */
async function checkoutVelocity(sub: string) {
  const [n, policy] = await Promise.all([hit("CHECKOUT", sub, HOUR), securityPolicy()]);
  if (n > policy.usage.checkoutsPerHour) {
    if (n === policy.usage.checkoutsPerHour + 1) await signal({ kind: "checkout_velocity", sub, note: `${policy.mode === "monitor" ? "monitor, would refuse: " : ""}${n} checkouts/h`, action: "checkout", ...(policy.mode === "monitor" ? { recordOnly: true } : {}) });
    if (policy.mode === "monitor") return;
    throw new HttpError(429, "RATE_LIMITED", "You've started a lot of payments in the last hour. Please wait a little before trying again, or contact support.");
  }
}

/** The Codaq account and reference a Bachs charge belongs to (settled payments record the charge id). */
async function paymentForCharge(chargeId: string): Promise<{ sub: string; reference: string } | null> {
  const r = await ddb.send(new QueryCommand({ TableName: env.tableName, IndexName: "GSI1", KeyConditionExpression: "GSI1PK = :pk", ExpressionAttributeValues: { ":pk": `BACHSCHARGE#${chargeId}` }, Limit: 1 }));
  const i = r.Items?.[0];
  return i ? { sub: String(i.sub), reference: String(i.reference) } : null;
}

/**
 * Bachs delivers at least once. A delivery is remembered only after it was processed, so one cut
 * off part-way (timeout, crash) is processed again on the retry. Running it twice is safe: every
 * credit movement it can cause is recorded once, under the payment or refund it belongs to.
 */
const seenKey = (eventId: string) => ({ PK: `BACHSEVT#${eventId}`, SK: "SEEN" });
const alreadyProcessed = async (eventId: string) => !!(await ddb.send(new GetCommand({ TableName: env.tableName, Key: seenKey(eventId), ConsistentRead: true }))).Item;
const markProcessed = (eventId: string) => ddb.send(new PutCommand({ TableName: env.tableName, Item: { ...seenKey(eventId), ttl: ttlIn(30 * 86400) } }));

/**
 * POST /billing/webhook (public). Bachs signs every delivery (HMAC-SHA256 of "<t>.<raw body>" with
 * the endpoint's signing secret, bachsWebhookSecret). The body only says *what* happened: amounts
 * are always re-read from Bachs before any credit moves. A processing failure returns 500 so Bachs
 * retries; a bad signature returns 400 so it doesn't.
 */
export const webhook = handler(async (event: APIGatewayProxyEventV2) => {
  const secret = (await appSecret()).bachsWebhookSecret;
  if (!secret) throw new HttpError(503, "PAYMENTS_NOT_CONFIGURED");
  const raw = event.isBase64Encoded ? Buffer.from(event.body ?? "", "base64").toString() : (event.body ?? "");
  const evt = verifyBachsWebhook(raw, event.headers as Record<string, string | undefined>, secret);
  if (!evt) throw new HttpError(400, "INVALID_SIGNATURE");
  if (!(BACHS_EVENTS as readonly string[]).includes(evt.type)) return json(200, { received: true, ignored: evt.type });
  if (await alreadyProcessed(evt.id)) return json(200, { received: true, duplicate: true });
  await handleEvent(evt.type, evt.data); // a failure returns 500, so Bachs retries
  await markProcessed(evt.id);
  return json(200, { received: true });
});

/** Exported for eval/bachs-live.ts (real sandbox events). */
export async function handleEvent(type: string, d: Record<string, unknown>) {
  const ps = await bachs();
  if (type === "checkout.completed" || type === "collection.succeeded") {
    // Subscriptions, renewals and top-ups all settle here. Re-read from Bachs.
    const checkoutId = typeof d.checkout_id === "string" ? d.checkout_id : null;
    const chargeId = typeof d.charge_id === "string" ? d.charge_id : typeof (d.charge as { id?: unknown })?.id === "string" ? String((d.charge as { id: string }).id) : null;
    if (checkoutId) {
      const ref = await referenceForCheckout(checkoutId, null);
      if (!ref) return; // not a Codaq checkout
      const r = await checkCheckout(null, ref, ps);
      if (r.status === "success" && r.applied === false) await audit({ actor: "bachs", action: "WEBHOOK_NOT_APPLIED", target: ref, details: { type, checkoutId } });
      return;
    }
    if (chargeId) {
      // A renewal charge (off-session, no checkout).
      const p = await ps.getPayment(chargeId);
      const r = await settlePayment(fromPayment(p), ps);
      if (!r.applied && r.reason !== "already applied" && r.reason !== "not a Codaq subscription payment") {
        await audit({ actor: "bachs", action: "WEBHOOK_NOT_APPLIED", target: String(p.reference ?? chargeId), details: { type, reason: r.reason } });
      }
    }
    return;
  }
  if (type === "collection.failed") {
    const chargeId = String(d.charge_id ?? "");
    await audit({ actor: "bachs", action: "PAYMENT_FAILED_EVENT", target: chargeId || "unknown", details: { reference: d.reference, status: d.status, message: d.message } });
    return;
  }

  // Refunds and disputes: record, alert staff, open a review case. No automatic action against the
  // customer (a dispute can be a genuine mistake or a stolen card).
  const chargeId = String(d.charge_id ?? "");
  const pay = chargeId ? await paymentForCharge(chargeId) : null;
  const sub = pay?.sub ?? null;
  const ref = pay?.reference ?? (typeof d.reference === "string" ? d.reference : chargeId);
  await audit({ actor: "bachs", action: type.startsWith("refund.") ? "PAYMENT_REFUND_EVENT" : "PAYMENT_DISPUTE_EVENT", target: sub ?? ref ?? "unknown", details: { event: type, chargeId, reference: ref, status: d.status, amount: d.amount ?? d.refunded_amount, currency: d.currency, reason: d.reason } });

  // A completed refund (from the console or the Bachs dashboard) takes back the refunded share of
  // the credit that payment bought. Once per refund; never below a zero balance.
  if (type === "refund.paid" && pay) {
    const refund = await ps.getRefund(String(d.refund_id)).catch(() => null);
    const refundedMinor = toMinor(refund?.refunded_amount ?? refund?.requested_amount ?? String(d.refunded_amount ?? d.requested_amount ?? "0"));
    const cb = await clawbackRefund({ reference: pay.reference, refundId: String(d.refund_id), refundedMinor, actor: "bachs" });
    if (cb.applied && cb.sub) await notify(cb.sub, { kind: "payment", title: "Refund sent", body: "A refund is on its way to your card. The credit that payment added was removed from your balance.", url: "/billing" });
    await audit({ actor: "bachs", action: cb.applied ? "REFUND_CREDIT_REMOVED" : "REFUND_CREDIT_NOT_REMOVED", target: cb.sub ?? sub ?? ref, details: { reference: pay.reference, refundId: d.refund_id, ...cb } });
    if (cb.applied && cb.shortfallMicro) {
      await securityAlert({ kind: "refund_after_use", severity: "medium", subject: `user:${cb.sub}`, sub: cb.sub, review: true, summary: `A refund on ${pay.reference} was paid after the customer had already used $${(cb.shortfallMicro / 1e6).toFixed(2)} of the credit it bought. The rest was removed. Decide whether to recover it.` });
    } else if (!cb.applied && cb.reason !== "already applied" && cb.reason !== "nothing left to take back") {
      await securityAlert({ kind: "refund_not_clawed", severity: "medium", subject: cb.sub ? `user:${cb.sub}` : `payment:${pay.reference}`, sub: cb.sub, review: true, summary: `Refund on ${pay.reference} paid, but its credit couldn't be removed automatically (${cb.reason}). Adjust the customer's credit in Users if needed.` });
    }
  }
  // A chargeback holds all the credit that payment bought (same running total as refunds, so a
  // refund and a dispute on one payment never take more than it granted). Staff give it back
  // from Users if the dispute is won.
  if (type === "dispute.created" && pay) {
    const cb = await clawbackRefund({ reference: pay.reference, refundId: `dispute:${pay.reference}`, refundedMinor: Number.MAX_SAFE_INTEGER, actor: "bachs" });
    await audit({ actor: "bachs", action: cb.applied ? "DISPUTE_CREDIT_HELD" : "DISPUTE_CREDIT_NOT_HELD", target: cb.sub ?? sub ?? ref, details: { reference: pay.reference, disputeId: d.dispute_id, ...cb } });
    if (!cb.applied && cb.reason !== "already applied" && cb.reason !== "nothing left to take back") {
      await securityAlert({ kind: "dispute_not_held", severity: "high", subject: cb.sub ? `user:${cb.sub}` : `payment:${pay.reference}`, sub: cb.sub, review: true, summary: `Dispute on ${pay.reference}: its credit couldn't be held automatically (${cb.reason}). Check the customer's credit in Users.` });
    }
  }
  if (type === "dispute.created" && sub) {
    const deadline = typeof d.response_deadline_at === "string" ? d.response_deadline_at : null;
    await fraudAlert({ sub, kind: "PAYMENT_DISPUTE", details: { reference: ref, chargeId, disputeId: d.dispute_id, amount: d.amount, currency: d.currency, reason: d.reason, deadline } });
    await signal({ kind: "payment_dispute", sub, note: `dispute on ${ref}`, recordOnly: true });
    await securityAlert({ kind: "payment_dispute", severity: "high", subject: `user:${sub}`, sub, summary: `Bachs opened a dispute (chargeback) on payment ${ref} (${d.amount ?? "?"} ${d.currency ?? ""}). Review the account and respond in the Bachs dashboard${deadline ? ` before ${deadline.slice(0, 16).replace("T", " ")} UTC` : " before the deadline"}.`, force: true });
  }
  // The referral reward this payment activated is taken back on a refund or chargeback.
  // Last, so a failure here is retried without holding back the alerts above.
  if ((type === "refund.paid" || type === "dispute.created") && pay) {
    const rr = await revokeReferralForPayment(pay.reference, type === "refund.paid" ? "refund" : "dispute");
    if (rr.revoked) await audit({ actor: "bachs", action: "REFERRAL_REVOKED_FOR_PAYMENT", target: rr.refereeSub ?? pay.reference, details: { reference: pay.reference, ...rr } });
  }
}

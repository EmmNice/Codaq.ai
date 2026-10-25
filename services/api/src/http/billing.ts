/**
 * Billing (Paystack). Customers pay the first period on Paystack's page; their card is saved and
 * Codaq renews it (lib/subscriptions.ts). Credits are only granted for payments Paystack confirms:
 * on the return page (verify) and by the signed webhook, whichever comes first.
 */
import { PAID_PLANS, PAYG_TOPUP, PLANS, purchasedCreditKept, type PaidPlanId } from "@codaq/core";
import type { APIGatewayProxyEventV2 } from "aws-lambda";
import { z } from "zod";
import { GetCommand } from "@aws-sdk/lib-dynamodb";
import { audit, fraudAlert } from "../lib/audit.js";
import { ddb } from "../lib/db.js";
import { hit, HOUR } from "../lib/rate.js";
import { securityAlert, securityPolicy, signal } from "../lib/security.js";
import { env } from "../lib/env.js";
import { handler, HttpError, json, liveCaller, parseBody, type AuthedEvent } from "../lib/http.js";
import { metadataOf, verifyPaystackSignature, type PaystackTransaction } from "../lib/paystack.js";
import { appSecret } from "../lib/secrets.js";
import { clawbackRefund, getProfile } from "../lib/ledger.js";
import { platformConfig } from "../lib/platform-config.js";
import { getSubscription, paymentsEnabled, paystack, quote, removeCard, setCancelAtPeriodEnd, settlePayment, startCheckout, startTopUp } from "../lib/subscriptions.js";

const Checkout = z.object({ plan: z.enum(PAID_PLANS as [PaidPlanId, ...PaidPlanId[]]), interval: z.enum(["month", "year"]).default("month") });
const TopUp = z.object({ amountUsd: z.number().positive().max(PAYG_TOPUP.maxUsd) });
const Verify = z.object({ reference: z.string().regex(/^[\w.=-]{6,100}$/) });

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
      purchasedMicro: profile ? purchasedCreditKept(profile.purchasedMicro, profile.balanceMicro) : 0,
      currency: config.billingCurrency,
    },
    subscription: s && {
      plan: s.plan,
      planName: PLANS[s.plan].name,
      interval: s.interval,
      status: s.status,
      currency: s.currency,
      amountMinor: s.amountMinor,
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

    // The return page confirms with Paystack straight away instead of waiting for the webhook.
    case "POST /billing/verify": {
      const { reference } = parseBody(event, Verify);
      const tx = await (await paystack()).verify(reference);
      if (String(metadataOf(tx).sub ?? "") !== me.sub) throw new HttpError(404, "NOT_FOUND");
      if (tx.status === "success") await settlePayment(tx);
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

/** The Codaq account a Paystack transaction belongs to (settled payments record it). */
async function accountForReference(reference: string | undefined, metadata: unknown): Promise<string | null> {
  if (reference) {
    const done = (await ddb.send(new GetCommand({ TableName: env.tableName, Key: { PK: `PAYMENT#${reference}`, SK: "DONE" } }))).Item;
    if (done?.sub) return String(done.sub);
  }
  const md = typeof metadata === "string" ? (() => { try { return JSON.parse(metadata); } catch { return {}; } })() : (metadata ?? {});
  return typeof (md as { sub?: unknown }).sub === "string" ? (md as { sub: string }).sub : null;
}

/**
 * POST /billing/webhook (public). Paystack signs the raw body with the secret key. Only
 * charge.success matters: it settles first payments and renewals that weren't settled inline.
 */
export const webhook = handler(async (event: APIGatewayProxyEventV2) => {
  const key = (await appSecret()).paystackSecretKey;
  if (!key) throw new HttpError(503, "PAYMENTS_NOT_CONFIGURED");
  const raw = event.isBase64Encoded ? Buffer.from(event.body ?? "", "base64").toString() : (event.body ?? "");
  if (!verifyPaystackSignature(raw, event.headers["x-paystack-signature"], key)) throw new HttpError(401, "INVALID_SIGNATURE");
  const evt = JSON.parse(raw) as { event: string; data: PaystackTransaction };
  if (evt.event === "charge.success") {
    // Subscriptions, renewals and pay-as-you-go top-ups all settle here.
    // Re-read from Paystack rather than trusting the payload's amounts.
    const tx = await (await paystack()).verify(evt.data.reference);
    const r = await settlePayment(tx);
    if (!r.applied && r.reason !== "already applied" && r.reason !== "not a Codaq subscription payment") {
      await audit({ actor: "paystack", action: "WEBHOOK_NOT_APPLIED", target: evt.data.reference, details: { reason: r.reason } });
    }
  }
  // Disputes / chargebacks and refunds: record, alert staff, open a review case. No automatic
  // action against the customer (a dispute can be a genuine mistake or a stolen card).
  if (evt.event.startsWith("charge.dispute.") || evt.event.startsWith("refund.")) {
    const d = evt.data as unknown as { transaction?: { reference?: string; metadata?: unknown }; transaction_reference?: string; reference?: string; status?: string; amount?: number; currency?: string; reason?: string; category?: string };
    const ref = d.transaction?.reference ?? d.transaction_reference ?? d.reference;
    const sub = await accountForReference(ref, d.transaction?.metadata);
    await audit({ actor: "paystack", action: evt.event.startsWith("refund.") ? "PAYMENT_REFUND_EVENT" : "PAYMENT_DISPUTE_EVENT", target: sub ?? ref ?? "unknown", details: { event: evt.event, reference: ref, status: d.status, amount: d.amount, currency: d.currency, category: d.category } });
    // A completed refund (from the console or the Paystack dashboard) takes back the refunded
    // share of the credit that payment bought. Once per refund; never below a zero balance.
    if (evt.event === "refund.processed" && ref) {
      const r = d as unknown as { id?: number | string; refund_reference?: string; amount?: number };
      const refundId = String(r.id ?? r.refund_reference ?? `${ref}:${r.amount ?? "full"}`);
      const cb = await clawbackRefund({ reference: ref, refundId, refundedMinor: Number(r.amount ?? 0) || Number.MAX_SAFE_INTEGER, actor: "paystack" });
      await audit({ actor: "paystack", action: cb.applied ? "REFUND_CREDIT_REMOVED" : "REFUND_CREDIT_NOT_REMOVED", target: cb.sub ?? sub ?? ref, details: { reference: ref, refundId, ...cb } });
      if (cb.applied && cb.shortfallMicro) {
        await securityAlert({ kind: "refund_after_use", severity: "medium", subject: `user:${cb.sub}`, sub: cb.sub, review: true, summary: `A refund on ${ref} was processed after the customer had already used $${(cb.shortfallMicro / 1e6).toFixed(2)} of the credit it bought. The rest was removed. Decide whether to recover it.` });
      } else if (!cb.applied && cb.reason !== "already applied" && cb.reason !== "nothing left to take back") {
        await securityAlert({ kind: "refund_not_clawed", severity: "medium", subject: cb.sub ? `user:${cb.sub}` : `payment:${ref}`, sub: cb.sub, review: true, summary: `Refund on ${ref} processed, but its credit couldn't be removed automatically (${cb.reason}). Adjust the customer's credit in Users if needed.` });
      }
    }
    // A chargeback holds all the credit that payment bought (same running total as refunds, so a
    // refund and a dispute on one payment never take more than it granted). Staff give it back
    // from Users if the dispute is won.
    if (evt.event === "charge.dispute.create" && ref) {
      const cb = await clawbackRefund({ reference: ref, refundId: `dispute:${ref}`, refundedMinor: Number.MAX_SAFE_INTEGER, actor: "paystack" });
      await audit({ actor: "paystack", action: cb.applied ? "DISPUTE_CREDIT_HELD" : "DISPUTE_CREDIT_NOT_HELD", target: cb.sub ?? sub ?? ref, details: { reference: ref, ...cb } });
      if (!cb.applied && cb.reason !== "already applied" && cb.reason !== "nothing left to take back") {
        await securityAlert({ kind: "dispute_not_held", severity: "high", subject: cb.sub ? `user:${cb.sub}` : `payment:${ref}`, sub: cb.sub, review: true, summary: `Dispute on ${ref}: its credit couldn't be held automatically (${cb.reason}). Check the customer's credit in Users.` });
      }
    }
    if (evt.event === "charge.dispute.create" && sub) {
      await fraudAlert({ sub, kind: "PAYMENT_DISPUTE", details: { reference: ref, amount: d.amount, currency: d.currency, category: d.category, reason: d.reason } });
      await signal({ kind: "payment_dispute", sub, note: `dispute on ${ref}`, recordOnly: true });
      await securityAlert({ kind: "payment_dispute", severity: "high", subject: `user:${sub}`, sub, summary: `Paystack opened a dispute (chargeback) on payment ${ref} (${d.amount ?? "?"} ${d.currency ?? ""}). Review the account and respond in the Paystack dashboard before the deadline.`, force: true });
    }
  }
  return json(200, { received: true });
});

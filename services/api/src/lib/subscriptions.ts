/**
 * Paid plans with a saved card (Paystack).
 *
 *   checkout     the customer pays the first period on Paystack's page; the reusable card
 *                authorization Paystack returns is saved with the subscription
 *   renewal      the hourly job (jobs/renewals.ts) charges that card when a period ends, retries
 *                failed charges after 1, 3 and 5 days, then ends the plan
 *   cancel       stops renewal at the period end; removing the card does the same
 *
 * An account that is closed, banned or suspended is never charged: closing an account stops
 * renewal at once, and the renewal job checks the account status again before every charge.
 *
 * One item per account: USER#<sub> / SUBSCRIPTION. While it may still charge, it's on GSI1
 * (SUBDUE, next attempt time) so the job finds due subscriptions without scanning. All accounts'
 * subscriptions are listed on GSI2 (SUBSCRIPTIONS) for the console.
 */
import { DeleteCommand, GetCommand, PutCommand, QueryCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import {
  billingNotice,
  cardExpiresBefore,
  formatUsd,
  keys,
  nextRetryAt,
  periodCreditsMicro,
  periodEnd,
  periodPriceMinor,
  PLANS,
  renewalAction,
  type BillingCurrency,
  type BillingInterval,
  type PaidPlanId,
  type SubscriptionStatus,
} from "@codaq/core";
import { audit } from "./audit.js";
import { ddb, isConditionalFailure, nowIso, ttlIn } from "./db.js";
import { emailLinks, sendEmail } from "./email.js";
import { env } from "./env.js";
import { HttpError } from "./http.js";
import { addStats, getProfile, grantPlanCredits } from "./ledger.js";
import { metadataOf, Paystack, type PaystackTransaction } from "./paystack.js";
import { platformConfig } from "./platform-config.js";
import { appSecret } from "./secrets.js";

export interface SavedCard {
  authorizationCode: string;
  brand: string;
  last4: string;
  expMonth: number;
  expYear: number;
  bank?: string;
  /** Same physical card across authorizations (Paystack's fingerprint). */
  signature?: string;
}

export interface Subscription {
  sub: string;
  email: string;
  plan: PaidPlanId;
  interval: BillingInterval;
  status: SubscriptionStatus;
  currency: BillingCurrency;
  amountMinor: number;
  currentPeriodStart: string;
  currentPeriodEnd: string;
  cancelAtPeriodEnd: boolean;
  card: SavedCard | null;
  failedAttempts: number;
  nextAttemptAt: string | null;
  /** A renewal charge Paystack hasn't settled yet (checked again before charging). */
  pendingReference?: string | null;
  lastPaidReference?: string;
  lastPaidAt?: string;
  lastError?: string | null;
  endedReason?: string;
  createdAt: string;
  updatedAt: string;
}

const subKey = (sub: string) => ({ PK: `USER#${sub}`, SK: "SUBSCRIPTION" });
const checkoutKey = (reference: string) => ({ PK: `PAYREF#${reference}`, SK: "CHECKOUT" });
const paymentKey = (reference: string) => ({ PK: `PAYMENT#${reference}`, SK: "DONE" });
const DUE = "SUBDUE";

export async function paystack(): Promise<Paystack> {
  const key = (await appSecret()).paystackSecretKey;
  if (!key) throw new HttpError(503, "PAYMENTS_NOT_CONFIGURED", "Payments aren't available yet. Please check back soon.");
  return new Paystack(key);
}

export async function paymentsEnabled(): Promise<boolean> {
  return Boolean((await appSecret().catch(() => ({}) as { paystackSecretKey?: string })).paystackSecretKey);
}

export async function getSubscription(sub: string): Promise<Subscription | null> {
  const r = await ddb.send(new GetCommand({ TableName: env.tableName, Key: subKey(sub), ConsistentRead: true }));
  return (r.Item as Subscription | undefined) ?? null;
}

/** Index keys: on the due queue only while the subscription can still charge. */
function indexKeys(s: Pick<Subscription, "sub" | "status" | "nextAttemptAt" | "createdAt">) {
  const live = (s.status === "active" || s.status === "past_due") && s.nextAttemptAt;
  return {
    GSI2PK: "SUBSCRIPTIONS",
    GSI2SK: `${s.createdAt}#${s.sub}`,
    ...(live ? { GSI1PK: DUE, GSI1SK: `${s.nextAttemptAt}#${s.sub}` } : {}),
  };
}

async function save(s: Subscription) {
  // Rebuilt from the fields alone: index keys and the job's lock from the stored item never carry
  // over, so a subscription that can no longer charge always leaves the due queue.
  const { GSI1PK, GSI1SK, GSI2PK, GSI2SK, lockedUntil, PK, SK, type, ...fields } = s as Subscription & Record<string, unknown>;
  void [GSI1PK, GSI1SK, GSI2PK, GSI2SK, lockedUntil, PK, SK, type];
  await ddb.send(new PutCommand({ TableName: env.tableName, Item: { ...subKey(s.sub), type: "SUBSCRIPTION", ...fields, updatedAt: nowIso(), ...indexKeys(s) } }));
}

/** What the customer would pay now, in the configured currency. */
export async function quote(plan: PaidPlanId, interval: BillingInterval) {
  const cfg = await platformConfig();
  return { currency: cfg.billingCurrency, amountMinor: periodPriceMinor(plan, interval, cfg.billingCurrency, cfg.usdExchangeRate), usdRate: cfg.billingCurrency === "USD" ? 1 : cfg.usdExchangeRate };
}

/** Revenue is recorded in USD micro-dollars whatever the charge currency. */
function usdMicro(amountMinor: number, currency: string, usdRate: number): number {
  const units = amountMinor / 100;
  return Math.round((currency === "USD" ? units : units / usdRate) * 1_000_000);
}

const reference = (kind: "sub" | "chg" | "ren", sub: string, extra: string) => `cdq-${kind}-${sub.replace(/-/g, "").slice(0, 12)}-${extra}`;

// ───────────────────────── Checkout ─────────────────────────

/**
 * Starts a Paystack checkout for a new plan (or a switch to another plan/interval, which starts a
 * fresh period). Returns the hosted payment page.
 */
export async function startCheckout(sub: string, plan: PaidPlanId, interval: BillingInterval, returnUrl: string, client?: Paystack): Promise<{ url: string; reference: string }> {
  const profile = await getProfile(sub);
  if (!profile) throw new HttpError(404, "PROFILE_NOT_FOUND");
  if (profile.status !== "ACTIVE") throw new HttpError(403, "ACCOUNT_BLOCKED", "Your account can't start a subscription right now.");
  const current = await getSubscription(sub);
  if (current && (current.status === "active" || current.status === "past_due") && current.plan === plan && current.interval === interval && !current.cancelAtPeriodEnd) {
    throw new HttpError(409, "ALREADY_SUBSCRIBED", `You're already on ${PLANS[plan].name}.`);
  }
  const { currency, amountMinor, usdRate } = await quote(plan, interval);
  const ref = reference("sub", sub, Date.now().toString(36));
  await ddb.send(
    new PutCommand({
      TableName: env.tableName,
      Item: { ...checkoutKey(ref), type: "CHECKOUT", sub, plan, interval, currency, amountMinor, usdRate, createdAt: nowIso(), ttl: ttlIn(7 * 86400) },
    }),
  );
  const page = await (client ?? (await paystack())).initialize({
    email: profile.email,
    amount: amountMinor,
    currency,
    reference: ref,
    callbackUrl: returnUrl,
    metadata: { sub, plan, interval, purpose: "subscribe", customerId: profile.customerId },
  });
  return { url: page.authorization_url, reference: ref };
}

// ───────────────────────── Settling payments ─────────────────────────

/**
 * Applies a successful Paystack charge exactly once (the return page and the webhook both call
 * this). Unknown references and amounts that don't match what we asked for are refused.
 */
export async function settlePayment(tx: PaystackTransaction): Promise<{ applied: boolean; reason?: string }> {
  if (tx.status !== "success") return { applied: false, reason: `status ${tx.status}` };
  const md = metadataOf(tx);
  const purpose = String(md.purpose ?? "");
  const sub = String(md.sub ?? "");
  if (!sub || (purpose !== "subscribe" && purpose !== "renewal")) return { applied: false, reason: "not a Codaq subscription payment" };

  // What we expected to be paid.
  let expected: { plan: PaidPlanId; interval: BillingInterval; currency: string; amountMinor: number; usdRate: number; periodStart: Date };
  const existing = await getSubscription(sub);
  if (purpose === "subscribe") {
    const c = (await ddb.send(new GetCommand({ TableName: env.tableName, Key: checkoutKey(tx.reference) }))).Item;
    if (!c || c.sub !== sub) return { applied: false, reason: "unknown checkout" };
    expected = { plan: c.plan, interval: c.interval, currency: c.currency, amountMinor: c.amountMinor, usdRate: c.usdRate ?? 1, periodStart: new Date() };
  } else {
    if (!existing) return { applied: false, reason: "no subscription" };
    const cfg = await platformConfig();
    expected = { plan: existing.plan, interval: existing.interval, currency: existing.currency, amountMinor: existing.amountMinor, usdRate: existing.currency === "USD" ? 1 : cfg.usdExchangeRate, periodStart: new Date(existing.currentPeriodEnd) };
  }
  if (tx.currency !== expected.currency || tx.amount < expected.amountMinor) {
    console.error("PAYMENT AMOUNT MISMATCH", { reference: tx.reference, paid: `${tx.amount} ${tx.currency}`, expected: `${expected.amountMinor} ${expected.currency}` });
    await audit({ actor: "paystack", action: "PAYMENT_MISMATCH", target: sub, details: { reference: tx.reference, amount: tx.amount, currency: tx.currency, expected } });
    return { applied: false, reason: "amount mismatch" };
  }

  // Exactly once per reference.
  try {
    await ddb.send(new PutCommand({ TableName: env.tableName, Item: { ...paymentKey(tx.reference), sub, settledAt: nowIso(), ttl: ttlIn(400 * 86400) }, ConditionExpression: "attribute_not_exists(PK)" }));
  } catch (e) {
    if (isConditionalFailure(e)) return { applied: false, reason: "already applied" };
    throw e;
  }
  try {
    const profile = await getProfile(sub);
    if (!profile) throw new Error("account not found");
    const start = expected.periodStart;
    const end = periodEnd(start, expected.interval);
    const paidMicro = usdMicro(tx.amount, tx.currency, expected.usdRate);
    // A switch to another plan keeps the credit still on the account; renewals replace it.
    const carry = purpose === "subscribe" && existing && existing.status === "active" ? Math.max(0, profile.balanceMicro) : 0;
    await grantPlanCredits({
      sub,
      plan: expected.plan,
      creditsMicro: periodCreditsMicro(expected.plan, expected.interval) + carry,
      periodEnd: end.toISOString(),
      source: `paystack:${tx.reference}`,
      idempotencyKey: `paystack:${tx.reference}`,
      paidMicro,
    });
    const a = tx.authorization;
    const card: SavedCard | null =
      a?.reusable && a.authorization_code
        ? { authorizationCode: a.authorization_code, brand: a.brand ?? a.card_type ?? "card", last4: a.last4 ?? "", expMonth: Number(a.exp_month ?? 0), expYear: Number(a.exp_year ?? 0), bank: a.bank, signature: a.signature }
        : (existing?.card ?? null);
    const now = nowIso();
    await save({
      sub,
      email: profile.email,
      plan: expected.plan,
      interval: expected.interval,
      status: "active",
      currency: expected.currency as BillingCurrency,
      amountMinor: expected.amountMinor,
      currentPeriodStart: start.toISOString(),
      currentPeriodEnd: end.toISOString(),
      cancelAtPeriodEnd: false,
      card,
      failedAttempts: 0,
      nextAttemptAt: end.toISOString(),
      pendingReference: null,
      lastPaidReference: tx.reference,
      lastPaidAt: tx.paid_at ?? now,
      lastError: null,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    });
    await addStats({ revenueMicro: paidMicro, [`revenue_${expected.plan}`]: paidMicro, invoices_paid: 1 });
    await audit({ actor: "paystack", action: purpose === "renewal" ? "SUBSCRIPTION_RENEWED" : "SUBSCRIPTION_STARTED", target: sub, details: { plan: expected.plan, interval: expected.interval, reference: tx.reference, amount: tx.amount, currency: tx.currency } });
    await sendEmail({
      to: profile.email,
      category: "billing",
      content: billingNotice({ kind: "payment_succeeded", plan: PLANS[expected.plan].name, amountUsd: money(tx.amount, tx.currency) }, emailLinks()),
      idempotencyKey: `receipt-${tx.reference}`,
    }).catch(() => undefined);
    return { applied: true };
  } catch (e) {
    // Let a retry (webhook redelivery / renewal job) apply it.
    await ddb.send(new DeleteCommand({ TableName: env.tableName, Key: paymentKey(tx.reference) })).catch(() => undefined);
    throw e;
  }
}

const money = (minor: number, currency: string) => (currency === "USD" ? formatUsd(minor * 10_000) : `${(minor / 100).toLocaleString("en-US", { minimumFractionDigits: 2 })} ${currency}`);

// ───────────────────────── Customer controls ─────────────────────────

export async function setCancelAtPeriodEnd(sub: string, cancel: boolean, actor: string) {
  const s = await getSubscription(sub);
  if (!s || (s.status !== "active" && s.status !== "past_due")) throw new HttpError(400, "NO_SUBSCRIPTION", "You don't have an active subscription.");
  if (!cancel && !s.card) throw new HttpError(400, "NO_CARD", "Add a card first: choose a plan to pay with a card again.");
  await save({ ...s, cancelAtPeriodEnd: cancel });
  await audit({ actor, action: cancel ? "SUBSCRIPTION_CANCEL" : "SUBSCRIPTION_RESUME", target: sub, details: { periodEnd: s.currentPeriodEnd } });
  return { ...s, cancelAtPeriodEnd: cancel };
}

/** Forgets the saved card at Paystack and here. The plan then ends at the period end. */
export async function removeCard(sub: string, actor: string) {
  const s = await getSubscription(sub);
  if (!s?.card) throw new HttpError(400, "NO_CARD", "There's no saved card.");
  await (await paystack()).deactivateAuthorization(s.card.authorizationCode).catch((e) => console.warn("paystack deactivate failed", (e as Error).message));
  await save({ ...s, card: null, cancelAtPeriodEnd: true });
  await audit({ actor, action: "CARD_REMOVED", target: sub, details: { last4: s.card.last4 } });
}

// ───────────────────────── Ending ─────────────────────────

/** Ends the plan now: back to Free, plan credits removed. */
export async function endSubscription(sub: string, reason: string, actor: string) {
  const s = await getSubscription(sub);
  if (!s || s.status === "ended") return;
  await save({ ...s, status: "ended", nextAttemptAt: null, endedReason: reason, pendingReference: null });
  await ddb
    .send(
      new UpdateCommand({
        TableName: env.tableName,
        Key: keys.user(sub),
        UpdateExpression: "SET #p = :free, balanceMicro = :zero, periodCreditsMicro = :zero, updatedAt = :now REMOVE currentPeriodEnd",
        ConditionExpression: "attribute_exists(PK)",
        ExpressionAttributeNames: { "#p": "plan" },
        ExpressionAttributeValues: { ":free": "FREE", ":zero": 0, ":now": nowIso() },
      }),
    )
    .catch((e) => {
      if (!isConditionalFailure(e)) throw e;
    });
  await audit({ actor, action: "SUBSCRIPTION_ENDED", target: sub, details: { reason, plan: s.plan } });
  if (reason !== "account_closed") {
    await sendEmail({ to: s.email, category: "billing", content: billingNotice({ kind: "subscription_updated", plan: "Free" }, emailLinks()), idempotencyKey: `ended-${sub}-${s.currentPeriodEnd}` }).catch(() => undefined);
  }
}

/**
 * The account is being closed: no further charges, starting now. The period already paid for
 * isn't refunded automatically (staff can refund from the console).
 */
export async function stopForClosedAccount(sub: string) {
  const s = await getSubscription(sub);
  if (!s || s.status === "ended" || s.status === "canceled") return;
  await save({ ...s, status: "canceled", cancelAtPeriodEnd: true, nextAttemptAt: null, endedReason: "account_closed" });
  await audit({ actor: "system", action: "SUBSCRIPTION_STOPPED_ACCOUNT_CLOSED", target: sub, details: { plan: s.plan, periodEnd: s.currentPeriodEnd } });
}

/** Restored account: the plan runs to its period end; renewing needs the customer to resume. */
export async function resumeAfterRestore(sub: string) {
  const s = await getSubscription(sub);
  if (!s || s.status !== "canceled" || s.endedReason !== "account_closed") return;
  const live = Date.parse(s.currentPeriodEnd) > Date.now();
  await save({ ...s, status: live ? "active" : "ended", cancelAtPeriodEnd: true, nextAttemptAt: live ? s.currentPeriodEnd : null, endedReason: live ? undefined : "account_closed" });
}

/** Permanent deletion: forget the card at Paystack and remove the subscription. */
export async function purgeSubscription(sub: string) {
  const s = await getSubscription(sub);
  if (!s) return;
  if (s.card) {
    const key = (await appSecret().catch(() => ({}) as { paystackSecretKey?: string })).paystackSecretKey;
    if (key) await new Paystack(key).deactivateAuthorization(s.card.authorizationCode).catch((e) => console.warn("paystack deactivate failed", (e as Error).message));
  }
  await ddb.send(new DeleteCommand({ TableName: env.tableName, Key: subKey(sub) }));
}

// ───────────────────────── Renewals ─────────────────────────

/** Subscriptions whose next attempt is due. */
export async function dueSubscriptions(now: Date): Promise<string[]> {
  const out: string[] = [];
  let start: Record<string, unknown> | undefined;
  do {
    const r = await ddb.send(
      new QueryCommand({ TableName: env.tableName, IndexName: "GSI1", KeyConditionExpression: "GSI1PK = :pk AND GSI1SK <= :now", ExpressionAttributeValues: { ":pk": DUE, ":now": `${now.toISOString()}#~` }, ExclusiveStartKey: start }),
    );
    out.push(...(r.Items ?? []).map((i) => String(i.sub)));
    start = r.LastEvaluatedKey;
  } while (start);
  return out;
}

/** One renewal job may work on a subscription at a time (another run skips it). */
async function claim(sub: string, now: Date): Promise<boolean> {
  try {
    await ddb.send(
      new UpdateCommand({
        TableName: env.tableName,
        Key: subKey(sub),
        UpdateExpression: "SET lockedUntil = :until",
        ConditionExpression: "attribute_exists(PK) AND (attribute_not_exists(lockedUntil) OR lockedUntil < :now)",
        ExpressionAttributeValues: { ":until": new Date(now.getTime() + 10 * 60_000).toISOString(), ":now": now.toISOString() },
      }),
    );
    return true;
  } catch (e) {
    if (isConditionalFailure(e)) return false;
    throw e;
  }
}

export type RenewalOutcome = "renewed" | "pending" | "failed" | "ended" | "skipped";

export async function renew(sub: string, now = new Date(), client?: Paystack): Promise<RenewalOutcome> {
  if (!(await claim(sub, now))) return "skipped";
  const s = await getSubscription(sub);
  if (!s) return "skipped";
  const profile = await getProfile(sub);
  const ps = client ?? (await paystack());

  // A charge from an earlier run may have settled since.
  if (s.pendingReference) {
    const tx = await ps.verify(s.pendingReference).catch(() => null);
    if (tx?.status === "success") return (await settlePayment(tx)).applied ? "renewed" : "skipped";
    if (tx && !["failed", "abandoned", "reversed"].includes(tx.status)) {
      await save({ ...s, nextAttemptAt: new Date(now.getTime() + 3_600_000).toISOString() });
      return "pending";
    }
  }

  const action = renewalAction(
    { status: s.status, cancelAtPeriodEnd: s.cancelAtPeriodEnd, currentPeriodEnd: s.currentPeriodEnd, failedAttempts: s.failedAttempts, hasCard: Boolean(s.card) },
    profile?.status ?? "DELETED",
    now,
  );
  if (action.kind === "wait") {
    await save({ ...s, nextAttemptAt: s.status === "active" ? s.currentPeriodEnd : s.nextAttemptAt });
    return "skipped";
  }
  if (action.kind === "end") {
    await endSubscription(sub, action.reason, "system:renewals");
    return "ended";
  }

  const attempt = s.failedAttempts + 1;
  // Unique per period and attempt: Paystack refuses a reused reference, so a retry can never double-charge.
  const ref = reference("ren", sub, `${Date.parse(s.currentPeriodEnd).toString(36)}-a${attempt}`);
  let tx: PaystackTransaction | null = null;
  let error: string | null = null;
  try {
    tx = await ps.chargeAuthorization({
      email: s.email,
      amount: s.amountMinor,
      currency: s.currency,
      authorizationCode: s.card!.authorizationCode,
      reference: ref,
      metadata: { sub, plan: s.plan, interval: s.interval, purpose: "renewal", attempt },
    });
  } catch (e) {
    error = (e as Error).message;
  }
  if (tx?.status === "success") return (await settlePayment(tx)).applied ? "renewed" : "skipped";
  if (tx && !["failed", "abandoned", "reversed"].includes(tx.status)) {
    // Some cards need the bank's confirmation; Paystack settles it later (webhook or next run).
    await save({ ...s, pendingReference: ref, nextAttemptAt: new Date(now.getTime() + 3_600_000).toISOString() });
    return "pending";
  }

  const retryAt = nextRetryAt(attempt, now);
  const reason = error ?? tx?.gateway_response ?? "declined";
  await save({ ...s, status: "past_due", failedAttempts: attempt, nextAttemptAt: (retryAt ?? now).toISOString(), lastError: reason.slice(0, 200), pendingReference: null });
  await audit({ actor: "system:renewals", action: "RENEWAL_FAILED", target: sub, details: { attempt, reason, reference: ref } });
  if (!retryAt) {
    // Out of retries: the plan ends now rather than waiting for another run.
    await endSubscription(sub, "payment_failed", "system:renewals");
    return "ended";
  }
  await sendEmail({
    to: s.email,
    category: "billing",
    content: billingNotice({ kind: "payment_failed", amountUsd: money(s.amountMinor, s.currency), nextAttempt: retryAt ? retryAt.toUTCString().slice(0, 16) : undefined }, emailLinks()),
    idempotencyKey: `renewal-failed-${ref}`,
  }).catch(() => undefined);
  return "failed";
}

// ───────────────────────── Console ─────────────────────────

/** Flags staff should look at for a subscription. */
export function subscriptionFlags(s: Subscription, accountStatus: string | undefined): string[] {
  const flags: string[] = [];
  const charging = (s.status === "active" || s.status === "past_due") && !s.cancelAtPeriodEnd;
  if (charging && accountStatus !== "ACTIVE") flags.push(accountStatus ? `renews but account is ${accountStatus.toLowerCase().replace(/_/g, " ")}` : "renews but account no longer exists");
  if (s.status === "past_due") flags.push(`payment failed ${s.failedAttempts}x`);
  if (charging && s.card && cardExpiresBefore(s.card.expMonth, s.card.expYear, new Date(s.currentPeriodEnd))) flags.push("card expires before renewal");
  if (charging && !s.card) flags.push("no card on file");
  return flags;
}

export async function listSubscriptions(cursor?: Record<string, unknown>, limit = 50) {
  const r = await ddb.send(
    new QueryCommand({ TableName: env.tableName, IndexName: "GSI2", KeyConditionExpression: "GSI2PK = :pk", ExpressionAttributeValues: { ":pk": "SUBSCRIPTIONS" }, ScanIndexForward: false, Limit: limit, ExclusiveStartKey: cursor }),
  );
  return { items: (r.Items ?? []) as Subscription[], next: r.LastEvaluatedKey };
}

/** Refunds the last payment (in full, or `amountMinor` of it). */
export async function refundLastPayment(sub: string, amountMinor: number | undefined, note: string) {
  const s = await getSubscription(sub);
  if (!s?.lastPaidReference) throw new HttpError(400, "NOTHING_TO_REFUND", "There's no payment to refund.");
  await (await paystack()).refund({ reference: s.lastPaidReference, amount: amountMinor, merchantNote: note });
  return { reference: s.lastPaidReference, amountMinor: amountMinor ?? s.amountMinor, currency: s.currency };
}

/**
 * Paid plans with a saved card (Bachs, lib/bachs.ts).
 *
 *   checkout     the customer pays the first period on Bachs's hosted page, which saves their card
 *                on the account's Bachs customer
 *   renewal      the hourly job (jobs/renewals.ts) charges that saved card off-session when a
 *                period ends, retries failed charges after 1, 3 and 5 days, then ends the plan
 *   cancel       stops renewal at the period end; removing the card does the same
 *   top-up       a one-off payment for pay-as-you-go credit (any method; no card is saved)
 *
 * Codaq never cancels a plan for the customer. Only the customer cancels, or staff do it when the
 * customer asks in writing (console → Subscriptions). Closing an account doesn't cancel the plan
 * by itself; the close dialog lets the customer cancel renewal at the same time. A suspended or
 * banned account isn't charged, but the renewal is held, not cancelled.
 *
 * Bachs runs the money (card, charge, refund, dispute); Codaq keeps the plan rules, so renewals,
 * retries, credit and cancellation behave exactly as before. Credit is only granted for payments
 * Codaq re-reads from Bachs (never from a webhook body alone), once per reference.
 *
 * One item per account: USER#<sub> / SUBSCRIPTION. While it may still charge, it's on GSI1
 * (SUBDUE, next attempt time) so the job finds due subscriptions without scanning. All accounts'
 * subscriptions are listed on GSI2 (SUBSCRIPTIONS) for the console.
 */
import { notify } from "./notifications.js";
import { DeleteCommand, GetCommand, PutCommand, QueryCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import {
  billingNotice,
  cardExpiresBefore,
  formatUsd,
  keys,
  nextRetryAt,
  periodCreditsMicro,
  planTerms,
  renewalTerms,
  termsAreWorse,
  sameTerms,
  firstRenewalAt,
  type PriceNotice,
  periodEnd,
  periodPriceMinor,
  PLANS,
  plansWith,
  purchasedCreditKept,
  RENEWAL_HOLD_HOURS,
  renewalAction,
  renewalPeriodStart,
  validTopUpUsd,
  type BillingCurrency,
  type BillingInterval,
  type PaidPlanId,
  type SubscriptionStatus,
} from "@codaq/core";
import { audit } from "./audit.js";
import { signal } from "./security.js";
import { ddb, isConditionalFailure, nowIso, ttlIn } from "./db.js";
import { emailLinks, sendEmail } from "./email.js";
import { env } from "./env.js";
import { HttpError } from "./http.js";
import { addPurchasedCredit, addStats, BalanceMovedError, getProfile, grantPlanCredits, heldOf, sameCreditState } from "./ledger.js";
import { Bachs, BachsError, PAID_STATUSES, PENDING_STATUSES, toMinor, type BachsCheckout, type BachsPayment, type BachsPaymentMethod } from "./bachs.js";
import { platformConfig } from "./platform-config.js";
import { appSecret } from "./secrets.js";

export interface SavedCard {
  /** Bachs saved payment method (pm_…) on the account's Bachs customer. */
  paymentMethodId: string;
  customerId: string;
  brand: string;
  last4: string;
  expMonth: number;
  expYear: number;
}

/** The same physical card, as far as Bachs lets us tell (brand, last 4, expiry). Only used to hold
 *  suspicious referral rewards for review, never to refuse anything. */
export const cardIdentity = (c: Pick<SavedCard, "brand" | "last4" | "expMonth" | "expYear"> | null | undefined) =>
  c && c.last4 ? `${c.brand}:${c.last4}:${c.expMonth}/${c.expYear}`.toLowerCase() : undefined;

export interface Subscription {
  sub: string;
  email: string;
  plan: PaidPlanId;
  interval: BillingInterval;
  status: SubscriptionStatus;
  currency: BillingCurrency;
  amountMinor: number;
  /** Monthly AI credit this subscription was sold with; renewals grant it even if the plan has changed since. */
  creditsMicro?: number;
  /** The period's US-dollar price it was last charged at; missing = the built-in price. */
  priceMicro?: number;
  /** The price change the subscriber was last told about. */
  priceNotice?: PriceNotice | null;
  currentPeriodStart: string;
  currentPeriodEnd: string;
  cancelAtPeriodEnd: boolean;
  card: SavedCard | null;
  failedAttempts: number;
  nextAttemptAt: string | null;
  /** A renewal charge Bachs hasn't settled yet (checked again before charging). */
  pendingReference?: string | null;
  pendingChargeId?: string | null;
  lastPaidReference?: string;
  /** Bachs charge id of the last payment (refunds). */
  lastPaidChargeId?: string;
  lastPaidAt?: string;
  lastError?: string | null;
  endedReason?: string;
  createdAt: string;
  updatedAt: string;
}

/**
 * A payment as Codaq checks it, built from what Bachs returns when re-read (never from a webhook
 * body). `status` uses Codaq's four outcomes; the clients show the same words as before.
 */
export interface PaymentResult {
  reference: string;
  chargeId: string;
  checkoutId?: string | null;
  status: "success" | "pending" | "failed" | "abandoned";
  rawStatus: string;
  amountMinor: number;
  currency: string;
  /** What the checkout was priced at (a customer may pay it in another currency). */
  pricedMinor?: number;
  pricedCurrency?: string;
  metadata: Record<string, string>;
  paidAt: string;
  customerId?: string | null;
  /** What a full refund returns (the settled amount, after Bachs's fee): the clawback ratio's base. */
  refundBasisMinor: number;
  message?: string | null;
}

const strings = (m: Record<string, unknown> | null | undefined) => Object.fromEntries(Object.entries(m ?? {}).map(([k, v]) => [k, String(v)]));
const outcome = (status: string): PaymentResult["status"] =>
  PAID_STATUSES.has(status) ? "success" : PENDING_STATUSES.has(status) ? "pending" : status === "expired" || status === "incomplete" || status === "cancelled" ? "abandoned" : "failed";

/** Normalises a Bachs payment (and the checkout it came from, if any). */
export function fromPayment(p: BachsPayment, checkout?: BachsCheckout | null): PaymentResult {
  const amountMinor = toMinor(p.amount_paid && Number(p.amount_paid) > 0 ? p.amount_paid : p.amount);
  const fee = p.fees?.amount && (!p.fees.currency || p.fees.currency === p.currency) ? toMinor(p.fees.amount) : 0;
  return {
    reference: String(p.reference ?? checkout?.reference ?? ""),
    chargeId: p.payment_id,
    checkoutId: p.checkout_id ?? checkout?.checkout_id ?? null,
    status: outcome(p.status),
    rawStatus: p.status,
    amountMinor,
    currency: p.currency,
    ...(checkout?.amount && checkout.currency ? { pricedMinor: toMinor(checkout.amount), pricedCurrency: checkout.currency } : {}),
    metadata: strings((p.meta ?? checkout?.metadata) as Record<string, unknown> | null),
    paidAt: p.completed_at ?? nowIso(),
    customerId: checkout?.customer?.id ?? null,
    refundBasisMinor: Math.max(1, amountMinor - fee),
    message: p.message ?? null,
  };
}

/** Codaq's view of a checkout: the payment when there is one, else where the checkout stands. */
export function fromCheckout(c: BachsCheckout): PaymentResult {
  if (c.charge) return fromPayment(c.charge, c);
  const open = c.status === "open";
  return {
    reference: String(c.reference ?? ""),
    chargeId: "",
    checkoutId: c.checkout_id,
    status: open ? "pending" : "abandoned",
    rawStatus: c.status,
    amountMinor: 0,
    currency: c.currency ?? "USD",
    metadata: strings(c.metadata as Record<string, unknown> | null),
    paidAt: nowIso(),
    customerId: c.customer?.id ?? null,
    refundBasisMinor: 1,
  };
}

/** Paid at least what Codaq asked for, in the currency it asked for (or the checkout's price). */
function amountOk(tx: PaymentResult, expected: { currency: string; amountMinor: number }) {
  if (tx.currency === expected.currency) return tx.amountMinor >= expected.amountMinor;
  return tx.pricedCurrency === expected.currency && (tx.pricedMinor ?? 0) >= expected.amountMinor;
}

const subKey = (sub: string) => ({ PK: `USER#${sub}`, SK: "SUBSCRIPTION" });
const checkoutKey = (reference: string) => ({ PK: `PAYREF#${reference}`, SK: "CHECKOUT" });
const paymentKey = (reference: string) => ({ PK: `PAYMENT#${reference}`, SK: "DONE" });
const DUE = "SUBDUE";

export async function bachs(): Promise<Bachs> {
  const key = (await appSecret()).bachsSecretKey;
  if (!key) throw new HttpError(503, "PAYMENTS_NOT_CONFIGURED", "Payments aren't available yet. Please check back soon.");
  return new Bachs(key);
}

export async function paymentsEnabled(): Promise<boolean> {
  return Boolean((await appSecret().catch(() => ({}) as { bachsSecretKey?: string })).bachsSecretKey);
}

/** Bachs refusals the customer can't fix become a calm 503; problems they can fix keep their message. */
function toHttp(e: unknown): never {
  if (e instanceof HttpError) throw e;
  if (e instanceof BachsError) {
    console.error("bachs error", { status: e.status, code: e.code, message: e.message });
    if (e.code === "EMAIL_NOT_DELIVERABLE") throw new HttpError(400, "EMAIL_NOT_DELIVERABLE", "Payments need an email address that can receive receipts. Contact support to update yours.");
    // Bachs caps a single payment per method (USD cards start at USD 500): sometimes as
    // DEPOSIT_LIMIT_EXCEEDED, sometimes as a 400 naming the limit.
    if (e.code === "DEPOSIT_LIMIT_EXCEEDED" || (e.status === 400 && /\blimit\b/i.test(e.message))) {
      console.error("PAYMENT_LIMIT", { message: e.message });
      throw new HttpError(400, "AMOUNT_TOO_LARGE", "This payment is above the card limit we can take right now. Choose monthly billing, or contact support and we'll help you pay.");
    }
    throw new HttpError(503, "PAYMENTS_UNAVAILABLE", "Payments are temporarily unavailable. Please try again in a few minutes.");
  }
  throw e;
}

/**
 * The account's Bachs customer (created once, kept on the profile). Cards are saved against it,
 * so renewals and a later plan reuse the same customer.
 */
export async function bachsCustomerFor(sub: string, client: Bachs): Promise<string> {
  const profile = await getProfile(sub);
  if (!profile) throw new HttpError(404, "PROFILE_NOT_FOUND");
  const existing = (profile as { bachsCustomerId?: string }).bachsCustomerId;
  if (existing) return existing;
  const c = await client.createCustomer({ email: profile.email, name: profile.name ?? undefined, metadata: { codaq_sub: sub, ...(profile.customerId ? { codaq_customer: profile.customerId } : {}) } }, `codaq-customer-${sub}`).catch(toHttp);
  const r = await ddb.send(
    new UpdateCommand({
      TableName: env.tableName,
      Key: keys.user(sub),
      UpdateExpression: "SET bachsCustomerId = if_not_exists(bachsCustomerId, :c)",
      ConditionExpression: "attribute_exists(PK)",
      ExpressionAttributeValues: { ":c": c.customer_id },
      ReturnValues: "ALL_NEW",
    }),
  );
  return String(r.Attributes?.bachsCustomerId ?? c.customer_id);
}

/** The card saved for `currency` on a Bachs customer (default first, then newest). */
async function savedCard(client: Bachs, customerId: string, currency: string): Promise<SavedCard | null> {
  const cards = (await client.listCards(customerId).catch(() => [] as BachsPaymentMethod[])).filter((c) => !c.currency || c.currency === currency);
  const pick = cards.find((c) => c.is_default) ?? cards.sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))[0];
  return pick ? { paymentMethodId: pick.id, customerId, brand: pick.card_brand ?? "card", last4: pick.card_last4 ?? "", expMonth: Number(pick.card_exp_month ?? 0), expYear: Number(pick.card_exp_year ?? 0) } : null;
}

/** Cards can be saved (and charged again) in USD and NGN only. */
const CARD_CORRIDOR: Partial<Record<string, string>> = { USD: "USD_CARD", NGN: "NGN_CARD" };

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
  return { currency: cfg.billingCurrency, amountMinor: periodPriceMinor(plan, interval, cfg.billingCurrency, cfg.usdExchangeRate, plansWith(cfg.planPrices)), creditsMicro: plansWith(cfg.planPrices)[plan].creditsMicro, priceMicro: planTerms(plan, interval, plansWith(cfg.planPrices)).priceMicro, usdRate: cfg.billingCurrency === "USD" ? 1 : cfg.usdExchangeRate };
}

/** Revenue is recorded in USD micro-dollars whatever the charge currency. */
function usdMicro(amountMinor: number, currency: string, usdRate: number): number {
  const units = amountMinor / 100;
  return Math.round((currency === "USD" ? units : units / usdRate) * 1_000_000);
}

const reference = (kind: "sub" | "chg" | "ren" | "top", sub: string, extra: string) => `cdq-${kind}-${sub.replace(/-/g, "").slice(0, 12)}-${extra}`;

// ───────────────────────── Checkout ─────────────────────────

/**
 * Starts a Bachs checkout for a new plan (or a switch to another plan/interval, which starts a
 * fresh period). Returns the hosted payment page.
 */
export async function startCheckout(sub: string, plan: PaidPlanId, interval: BillingInterval, returnUrl: string, client?: Bachs): Promise<{ url: string; reference: string }> {
  const profile = await getProfile(sub);
  if (!profile) throw new HttpError(404, "PROFILE_NOT_FOUND");
  if (profile.status !== "ACTIVE") throw new HttpError(403, "ACCOUNT_BLOCKED", "Your account can't start a subscription right now.");
  const current = await getSubscription(sub);
  // A plan is paid once per period: when its credit runs out, Pay as you go tops it up. Only a
  // past-due plan may be bought again (that's how a customer pays with another card).
  if (current && current.status === "active" && current.plan === plan && current.interval === interval) {
    throw new HttpError(
      409,
      "ALREADY_SUBSCRIBED",
      current.cancelAtPeriodEnd ? `You're already on ${PLANS[plan].name}. Choose Keep my plan to carry on.` : `You're already on ${PLANS[plan].name}. To get more credit before it renews, buy Pay as you go credit.`,
    );
  }
  const { currency, amountMinor, usdRate, creditsMicro, priceMicro } = await quote(plan, interval);
  const corridor = CARD_CORRIDOR[currency];
  if (!corridor) throw new HttpError(503, "PAYMENTS_UNAVAILABLE", "Plans can't be bought in this currency right now. Please contact support.");
  const ps = client ?? (await bachs());
  const customerId = await bachsCustomerFor(sub, ps);
  const ref = reference("sub", sub, Date.now().toString(36));
  const page = await ps
    .createCheckout(
      {
        amountMinor,
        currency,
        customerId,
        reference: ref,
        // Bachs appends ?checkout_id=… itself; the return page sends it back to /billing/verify.
        successUrl: returnUrl,
        cancelUrl: returnUrl,
        metadata: { sub, plan, interval, purpose: "subscribe", ...(profile.customerId ? { customerId: profile.customerId } : {}) },
        // Only a card can be charged again at renewal, so the plan checkout offers cards only.
        saveCard: true,
        methods: [corridor],
      },
      `checkout-${ref}`,
    )
    .catch(toHttp);
  await ddb.send(
    new PutCommand({
      TableName: env.tableName,
      Item: { ...checkoutKey(ref), type: "CHECKOUT", sub, plan, interval, currency, amountMinor, creditsMicro, priceMicro, usdRate, checkoutId: page.checkout_id, customerId, createdAt: nowIso(), ttl: ttlIn(7 * 86400) },
    }),
  );
  await rememberCheckout(page.checkout_id, ref, sub);
  return { url: page.checkout_url, reference: ref };
}

/**
 * Starts a one-off payment for pay-as-you-go credit. The credit is the dollar amount; it's
 * charged in the billing currency at the console's rate. Any Bachs method works (card, bank
 * transfer, mobile money…) because nothing is charged again later.
 */
/**
 * Pay as you go is for customers who have (or had) a paid plan: extra credit when the month's
 * credit runs out, or to carry on after the plan ends. It isn't a way to skip the plans.
 */
export async function paygAvailable(sub: string, plan?: string): Promise<boolean> {
  if (plan && plan !== "FREE") return true;
  return Boolean(await getSubscription(sub));
}

export async function startTopUp(sub: string, amountUsd: number, returnUrl: string, client?: Bachs): Promise<{ url: string; reference: string }> {
  if (!validTopUpUsd(amountUsd)) throw new HttpError(400, "INVALID_AMOUNT", "Choose an amount between $5 and $500.");
  const profile = await getProfile(sub);
  if (!profile) throw new HttpError(404, "PROFILE_NOT_FOUND");
  if (!(await paygAvailable(sub, profile.plan))) throw new HttpError(403, "PAYG_NOT_AVAILABLE", "Pay as you go is available once you've had a paid plan.");
  if (profile.status !== "ACTIVE") throw new HttpError(403, "ACCOUNT_BLOCKED", "Your account can't buy credit right now.");
  const cfg = await platformConfig();
  const usdRate = cfg.billingCurrency === "USD" ? 1 : cfg.usdExchangeRate;
  const amountMinor = Math.round(amountUsd * usdRate * 100);
  const ps = client ?? (await bachs());
  const customerId = await bachsCustomerFor(sub, ps);
  const ref = reference("top", sub, Date.now().toString(36));
  const page = await ps
    .createCheckout(
      {
        amountMinor,
        currency: cfg.billingCurrency,
        customerId,
        reference: ref,
        // Bachs appends ?checkout_id=… itself; the return page sends it back to /billing/verify.
        successUrl: returnUrl,
        cancelUrl: returnUrl,
        metadata: { sub, purpose: "topup", creditUsd: String(amountUsd), ...(profile.customerId ? { customerId: profile.customerId } : {}) },
        saveCard: false,
      },
      `checkout-${ref}`,
    )
    .catch(toHttp);
  await ddb.send(
    new PutCommand({
      TableName: env.tableName,
      Item: { ...checkoutKey(ref), type: "CHECKOUT", purpose: "topup", sub, creditMicro: Math.round(amountUsd * 1_000_000), currency: cfg.billingCurrency, amountMinor, usdRate, checkoutId: page.checkout_id, customerId, createdAt: nowIso(), ttl: ttlIn(7 * 86400) },
    }),
  );
  await rememberCheckout(page.checkout_id, ref, sub);
  return { url: page.checkout_url, reference: ref };
}

const checkoutIdKey = (checkoutId: string) => ({ PK: `BACHSCHK#${checkoutId}`, SK: "REF" });
async function rememberCheckout(checkoutId: string, ref: string, sub: string) {
  await ddb.send(new PutCommand({ TableName: env.tableName, Item: { ...checkoutIdKey(checkoutId), ref, sub, ttl: ttlIn(7 * 86400) } }));
}

/** Codaq's reference for a Bachs checkout id (null when it isn't one of ours, or not this account's). */
export async function referenceForCheckout(checkoutId: string, sub: string | null): Promise<string | null> {
  const i = (await ddb.send(new GetCommand({ TableName: env.tableName, Key: checkoutIdKey(checkoutId), ConsistentRead: true }))).Item;
  return i && (sub === null || i.sub === sub) ? String(i.ref) : null;
}

/**
 * Where a Codaq checkout stands, re-read from Bachs (the return page and the webhook both use
 * this). Settles it when paid; never trusts anything the browser sends except our reference.
 */
export async function checkCheckout(sub: string | null, ref: string, client?: Bachs): Promise<PaymentResult & { applied?: boolean }> {
  const c = (await ddb.send(new GetCommand({ TableName: env.tableName, Key: checkoutKey(ref), ConsistentRead: true }))).Item;
  if (!c?.checkoutId || (sub !== null && c.sub !== sub)) throw new HttpError(404, "NOT_FOUND");
  const ps = client ?? (await bachs());
  const tx = fromCheckout(await ps.getCheckout(String(c.checkoutId)).catch(toHttp));
  if (tx.status !== "success") return tx;
  const r = await settlePayment({ ...tx, reference: ref, customerId: tx.customerId ?? String(c.customerId ?? "") }, ps);
  return { ...tx, applied: r.applied };
}

/** Applies a confirmed top-up payment once. */
async function settleTopUp(tx: PaymentResult, sub: string): Promise<{ applied: boolean; reason?: string }> {
  const c = (await ddb.send(new GetCommand({ TableName: env.tableName, Key: checkoutKey(tx.reference) }))).Item;
  if (!c || c.sub !== sub || c.purpose !== "topup") return { applied: false, reason: "unknown checkout" };
  if (!amountOk(tx, { currency: String(c.currency), amountMinor: Number(c.amountMinor) })) {
    console.error("PAYMENT AMOUNT MISMATCH", { reference: tx.reference, paid: `${tx.amountMinor} ${tx.currency}`, expected: `${c.amountMinor} ${c.currency}` });
    await audit({ actor: "bachs", action: "PAYMENT_MISMATCH", target: sub, details: { reference: tx.reference, amountMinor: tx.amountMinor, currency: tx.currency, expected: { amountMinor: c.amountMinor, currency: c.currency } } });
    void signal({ kind: "payment_mismatch", sub, note: `paid ${tx.amountMinor} ${tx.currency}, expected ${c.amountMinor} ${c.currency}`, recordOnly: true });
    return { applied: false, reason: "amount mismatch" };
  }
  try {
    await ddb.send(new PutCommand({ TableName: env.tableName, Item: { ...paymentKey(tx.reference), sub, reference: tx.reference, chargeId: tx.chargeId, GSI1PK: `BACHSCHARGE#${tx.chargeId}`, GSI1SK: "PAYMENT", settledAt: nowIso(), ttl: ttlIn(400 * 86400) }, ConditionExpression: "attribute_not_exists(PK)" }));
  } catch (e) {
    if (isConditionalFailure(e)) return { applied: false, reason: "already applied" };
    throw e;
  }
  let granted = false;
  try {
    const paidMicro = usdMicro(Number(c.amountMinor), String(c.currency), Number(c.usdRate ?? 1));
    const { plan } = await addPurchasedCredit({ sub, creditMicro: Number(c.creditMicro), paidMicro, reference: tx.reference });
    granted = true;
    await recordGrant(tx, Number(c.creditMicro), "topup");
    // Kept so staff can find and refund a top-up from the customer's page.
    await ddb.send(
      new PutCommand({
        TableName: env.tableName,
        Item: { PK: `USER#${sub}`, SK: `TOPUP#${nowIso()}#${tx.reference}`, type: "TOPUP", sub, reference: tx.reference, chargeId: tx.chargeId, creditMicro: Number(c.creditMicro), amountMinor: tx.amountMinor, currency: tx.currency, paidAt: tx.paidAt },
      }),
    );
    await addStats({ revenueMicro: paidMicro, revenue_PAYG: paidMicro, topups_paid: 1 });
    await audit({ actor: "bachs", action: "TOPUP_PAID", target: sub, details: { reference: tx.reference, chargeId: tx.chargeId, amountMinor: tx.amountMinor, currency: tx.currency, creditMicro: c.creditMicro, plan } });
    const profile = await getProfile(sub);
    if (profile) {
      await sendEmail({
        to: profile.email,
        category: "billing",
        content: billingNotice({ kind: "payment_succeeded", plan: `${formatUsd(Number(c.creditMicro))} pay-as-you-go credit`, amountUsd: money(tx.amountMinor, tx.currency) }, emailLinks()),
        idempotencyKey: `receipt-${tx.reference}`,
      }).catch(() => undefined);
    }
    await notify(sub, { kind: "payment", title: "Payment received", body: `${money(tx.amountMinor, tx.currency)} paid. ${formatUsd(Number(c.creditMicro))} of credit was added to your balance.`, url: "/billing" });
    return { applied: true };
  } catch (e) {
    // Once the credit is granted the payment stays recorded (refunds and disputes need it); a
    // failing receipt or notification must never undo that or make every retry fail.
    if (granted || (await grantExists(`bachs:${tx.reference}`))) {
      await recordGrant(tx, Number(c.creditMicro), "topup");
      console.error("top-up applied, follow-up step failed", { reference: tx.reference, error: (e as Error).message });
      return { applied: true };
    }
    await ddb.send(new DeleteCommand({ TableName: env.tableName, Key: paymentKey(tx.reference) })).catch(() => undefined);
    throw e;
  }
}

/** True when the credit for this idempotency key was already granted (its lock exists). */
async function grantExists(idempotencyKey: string): Promise<boolean> {
  const r = await ddb.send(new GetCommand({ TableName: env.tableName, Key: { PK: `GRANT#${idempotencyKey}`, SK: "GRANT" }, ConsistentRead: true })).catch(() => null);
  return Boolean(r?.Item);
}

// ───────────────────────── Settling payments ─────────────────────────

/**
 * Applies a successful Bachs payment exactly once (the return page, the webhook and the renewal
 * job may all report it). Unknown references and amounts that don't match what we asked for are
 * refused.
 */
export async function settlePayment(tx: PaymentResult, client?: Bachs): Promise<{ applied: boolean; reason?: string }> {
  if (tx.status !== "success") return { applied: false, reason: `status ${tx.rawStatus}` };
  const md = tx.metadata;
  const purpose = String(md.purpose ?? "");
  const sub = String(md.sub ?? "");
  if (sub && purpose === "topup") return settleTopUp(tx, sub);
  if (!sub || (purpose !== "subscribe" && purpose !== "renewal")) return { applied: false, reason: "not a Codaq subscription payment" };

  // Already applied (e.g. a renewal settled inline, then its webhook arrives): nothing to check.
  // Must come before the renewal-reference test, which no longer matches once the period moved on.
  if ((await ddb.send(new GetCommand({ TableName: env.tableName, Key: paymentKey(tx.reference), ConsistentRead: true }))).Item) return { applied: false, reason: "already applied" };

  // What we expected to be paid.
  let expected: { plan: PaidPlanId; interval: BillingInterval; currency: string; amountMinor: number; usdRate: number; creditsMicro: number; priceMicro: number; periodStart: Date };
  const existing = await getSubscription(sub);
  if (purpose === "subscribe") {
    const c = (await ddb.send(new GetCommand({ TableName: env.tableName, Key: checkoutKey(tx.reference) }))).Item;
    if (!c || c.sub !== sub) return { applied: false, reason: "unknown checkout" };
    expected = { plan: c.plan, interval: c.interval, currency: c.currency, amountMinor: c.amountMinor, usdRate: c.usdRate ?? 1, creditsMicro: Number(c.creditsMicro ?? PLANS[c.plan as PaidPlanId].creditsMicro), priceMicro: Number(c.priceMicro ?? planTerms(c.plan, c.interval).priceMicro), periodStart: new Date() };
  } else {
    if (!existing) return { applied: false, reason: "no subscription" };
    // Only renewals Codaq itself charged (this period's reference, or the pending one) renew the
    // plan: a payment someone started elsewhere with "renewal" metadata is not accepted.
    const ours = tx.reference === existing.pendingReference || tx.reference.startsWith(reference("ren", sub, `${Date.parse(existing.currentPeriodEnd).toString(36)}-a`));
    if (!ours) {
      await audit({ actor: "bachs", action: "PAYMENT_UNBOUND_RENEWAL", target: sub, details: { reference: tx.reference } });
      void signal({ kind: "payment_mismatch", sub, note: "renewal reference not issued by Codaq", recordOnly: true });
      return { applied: false, reason: "unknown renewal reference" };
    }
    const cfg = await platformConfig();
    expected = { plan: existing.plan, interval: existing.interval, currency: existing.currency, amountMinor: existing.amountMinor, usdRate: existing.currency === "USD" ? 1 : cfg.usdExchangeRate, creditsMicro: soldTerms(existing).creditsMicro, priceMicro: soldTerms(existing).priceMicro, periodStart: renewalPeriodStart(existing.currentPeriodEnd, new Date()) };
  }
  if (!amountOk(tx, expected)) {
    console.error("PAYMENT AMOUNT MISMATCH", { reference: tx.reference, paid: `${tx.amountMinor} ${tx.currency}`, expected: `${expected.amountMinor} ${expected.currency}` });
    await audit({ actor: "bachs", action: "PAYMENT_MISMATCH", target: sub, details: { reference: tx.reference, amountMinor: tx.amountMinor, currency: tx.currency, expected: { ...expected, periodStart: expected.periodStart.toISOString() } } });
    void signal({ kind: "payment_mismatch", sub, note: `paid ${tx.amountMinor} ${tx.currency}, expected ${expected.amountMinor} ${expected.currency}`, recordOnly: true });
    return { applied: false, reason: "amount mismatch" };
  }

  // Exactly once per reference.
  try {
    await ddb.send(new PutCommand({ TableName: env.tableName, Item: { ...paymentKey(tx.reference), sub, reference: tx.reference, chargeId: tx.chargeId, GSI1PK: `BACHSCHARGE#${tx.chargeId}`, GSI1SK: "PAYMENT", settledAt: nowIso(), ttl: ttlIn(400 * 86400) }, ConditionExpression: "attribute_not_exists(PK)" }));
  } catch (e) {
    if (isConditionalFailure(e)) return { applied: false, reason: "already applied" };
    throw e;
  }
  let granted = false;
  try {
    let profile = await getProfile(sub);
    if (!profile) throw new Error("account not found");
    const start = expected.periodStart;
    const end = periodEnd(start, expected.interval);
    const paidMicro = usdMicro(expected.amountMinor, expected.currency, expected.usdRate);
    const switching = Boolean(purpose === "subscribe" && existing && existing.status === "active");
    // Bought pay-as-you-go credit always stays. On a switch between paid plans the rest of the
    // old plan's credit comes along for this period; a renewal replaces plan credit. The grant
    // only lands on the balance it was worked out from (a task settling meanwhile retries it).
    for (let attempt = 0; ; attempt++) {
      const kept = purchasedCreditKept(profile.purchasedMicro, profile.balanceMicro, heldOf(profile));
      const carry = switching ? Math.max(0, profile.balanceMicro - kept) : 0;
      try {
        await grantPlanCredits({
          sub,
          plan: expected.plan,
          purchasedKeptMicro: kept,
          creditsMicro: periodCreditsMicro(expected.plan, expected.interval, expected.creditsMicro) + carry,
          periodEnd: end.toISOString(),
          source: `bachs:${tx.reference}`,
          idempotencyKey: `bachs:${tx.reference}`,
          paidMicro,
          expect: profile,
          newPeriod: !switching,
        });
        break;
      } catch (e) {
        if (!(e instanceof BalanceMovedError) || attempt >= 5) throw e;
        await new Promise((r) => setTimeout(r, 50 + Math.random() * 150));
        profile = (await getProfile(sub)) ?? profile;
      }
    }
    granted = true;
    // What this payment bought, so a later refund takes back the refunded share (clawbackRefund).
    await recordGrant(tx, periodCreditsMicro(expected.plan, expected.interval, expected.creditsMicro), "plan");
    // The card this checkout saved (renewals charge it); a renewal keeps the card it used.
    const customerId = tx.customerId || existing?.card?.customerId || (profile as { bachsCustomerId?: string }).bachsCustomerId || "";
    const card: SavedCard | null =
      purpose === "subscribe" && customerId ? ((await savedCard(client ?? (await bachs()), customerId, expected.currency)) ?? existing?.card ?? null) : (existing?.card ?? null);
    const now = nowIso();
    await save({
      sub,
      email: profile.email,
      plan: expected.plan,
      interval: expected.interval,
      status: "active",
      currency: expected.currency as BillingCurrency,
      amountMinor: expected.amountMinor,
      creditsMicro: expected.creditsMicro,
      priceMicro: expected.priceMicro,
      priceNotice: purpose === "renewal" ? (existing?.priceNotice ?? null) : null,
      currentPeriodStart: start.toISOString(),
      currentPeriodEnd: end.toISOString(),
      cancelAtPeriodEnd: false,
      card,
      failedAttempts: 0,
      nextAttemptAt: end.toISOString(),
      pendingReference: null,
      pendingChargeId: null,
      lastPaidReference: tx.reference,
      lastPaidChargeId: tx.chargeId,
      lastPaidAt: tx.paidAt,
      lastError: null,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    });
    await addStats({ revenueMicro: paidMicro, [`revenue_${expected.plan}`]: paidMicro, invoices_paid: 1 });
    // Referrals: a paid subscription by either person activates both $10 rewards (once).
    if (purpose === "subscribe") {
      const { onPaidSubscription } = await import("./referrals.js");
      await onPaidSubscription({ sub, reference: tx.reference, cardSignature: cardIdentity(card) }).catch((e) => console.error("referral activation failed", e));
    }
    await audit({ actor: "bachs", action: purpose === "renewal" ? "SUBSCRIPTION_RENEWED" : "SUBSCRIPTION_STARTED", target: sub, details: { plan: expected.plan, interval: expected.interval, reference: tx.reference, chargeId: tx.chargeId, amountMinor: tx.amountMinor, currency: tx.currency } });
    await sendEmail({
      to: profile.email,
      category: "billing",
      content: billingNotice({ kind: "payment_succeeded", plan: PLANS[expected.plan].name, amountUsd: money(expected.amountMinor, expected.currency) }, emailLinks()),
      idempotencyKey: `receipt-${tx.reference}`,
    }).catch(() => undefined);
    await notify(sub, {
      kind: "payment",
      title: purpose === "renewal" ? `${PLANS[expected.plan].name} renewed` : `Welcome to ${PLANS[expected.plan].name}`,
      body: `${money(expected.amountMinor, expected.currency)} paid. Your plan credit is ready to use.`,
      url: "/billing",
    });
    return { applied: true };
  } catch (e) {
    // After the plan credit is granted, keep the payment record (refunds and disputes find it by
    // charge id) and report success: retrying would only fail on the grant lock forever. The
    // subscription record is saved again best-effort so renewals keep working.
    if (granted || (await grantExists(`bachs:${tx.reference}`))) {
      await recordGrant(tx, periodCreditsMicro(expected.plan, expected.interval, expected.creditsMicro), "plan");
      console.error("PAYMENT APPLIED, FOLLOW-UP FAILED", { reference: tx.reference, sub, error: (e as Error).message });
      await audit({ actor: "bachs", action: "PAYMENT_FOLLOWUP_FAILED", target: sub, details: { reference: tx.reference, error: (e as Error).message.slice(0, 300) } }).catch(() => undefined);
      return { applied: true };
    }
    // Nothing was granted: let a retry (webhook redelivery / renewal job) apply it.
    await ddb.send(new DeleteCommand({ TableName: env.tableName, Key: paymentKey(tx.reference) })).catch(() => undefined);
    throw e;
  }
}

/**
 * What a payment bought, so a later refund takes back the refunded share (ledger.clawbackRefund).
 * amountMinor here is the refund basis: what a full refund returns (Bachs refunds the settled
 * amount, after its fee), in the settlement currency.
 */
async function recordGrant(tx: PaymentResult, grantedMicro: number, kind: "plan" | "topup") {
  await ddb
    .send(
      new UpdateCommand({
        TableName: env.tableName,
        Key: paymentKey(tx.reference),
        UpdateExpression: "SET grantedMicro = :g, amountMinor = :a, currency = :c, #k = :k, chargeId = :ch",
        ExpressionAttributeNames: { "#k": "kind" },
        ExpressionAttributeValues: { ":g": grantedMicro, ":a": tx.refundBasisMinor, ":c": tx.currency, ":k": kind, ":ch": tx.chargeId },
      }),
    )
    .catch((e) => console.error("recordGrant failed", { reference: tx.reference, e }));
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

/** Removes the saved card at Bachs and here. The plan then ends at the period end. */
export async function removeCard(sub: string, actor: string) {
  const s = await getSubscription(sub);
  if (!s?.card) throw new HttpError(400, "NO_CARD", "There's no saved card.");
  await (await bachs()).removeCard(s.card.customerId, s.card.paymentMethodId).catch((e) => console.warn("bachs remove card failed", (e as Error).message));
  await save({ ...s, card: null, cancelAtPeriodEnd: true });
  await audit({ actor, action: "CARD_REMOVED", target: sub, details: { last4: s.card.last4 } });
}

// ───────────────────────── Ending ─────────────────────────

/**
 * Ends the plan now. Plan credit is removed; bought pay-as-you-go credit stays, and an account
 * that still has some moves to Pay as you go instead of Free.
 */
export async function endSubscription(sub: string, reason: string, actor: string) {
  const s = await getSubscription(sub);
  if (!s || s.status === "ended") return;
  // The account first, then the subscription record: if the account update can't be applied, the
  // subscription stays as it was and the next run ends it properly (never "ended" with the paid
  // plan and its credit still on the account).
  // Plan credit is removed and a new credit period starts (holds from before it give back only
  // bought credit). Applied to the credit figures it was worked out from; retried if a task
  // settled meanwhile. Bought credit running tasks hold stays bought credit.
  let kept = 0;
  let nextPlan: "PAYG" | "FREE" = "FREE";
  let done = false;
  for (let attempt = 0; attempt < 8 && !done; attempt++) {
    if (attempt) await new Promise((r) => setTimeout(r, 50 + Math.random() * 150 * attempt));
    const profile = await getProfile(sub);
    if (!profile) {
      done = true;
      break;
    }
    const held = heldOf(profile);
    kept = purchasedCreditKept(profile.purchasedMicro, profile.balanceMicro, held);
    nextPlan = kept + held > 0 ? "PAYG" : "FREE";
    const cs = sameCreditState(profile);
    done = await ddb
      .send(
        new UpdateCommand({
          TableName: env.tableName,
          Key: keys.user(sub),
          UpdateExpression: "SET #p = :plan, balanceMicro = :kept, purchasedMicro = :purchased, periodCreditsMicro = :zero, updatedAt = :now ADD creditEpoch :one REMOVE currentPeriodEnd",
          ConditionExpression: `attribute_exists(PK) AND balanceMicro = :eb AND (attribute_not_exists(creditEpoch) OR creditEpoch = :eEp) AND ${cs.expr}`,
          ExpressionAttributeNames: { "#p": "plan" },
          ExpressionAttributeValues: { ":plan": nextPlan, ":kept": kept, ":purchased": kept + held, ":zero": 0, ":one": 1, ":eb": profile.balanceMicro, ":eEp": Number(profile.creditEpoch ?? 0), ...cs.values, ":now": nowIso() },
        }),
      )
      .then(
        () => true,
        (e) => {
          if (!isConditionalFailure(e)) throw e;
          return false;
        },
      );
  }
  if (!done) throw new Error(`Could not end the plan for ${sub}: the balance kept changing. The renewal job will retry.`);
  await save({ ...s, status: "ended", nextAttemptAt: null, endedReason: reason, pendingReference: null, pendingChargeId: null });
  await audit({ actor, action: "SUBSCRIPTION_ENDED", target: sub, details: { reason, plan: s.plan, keptCreditMicro: kept } });
  if (reason !== "account_deleted") {
    await notify(sub, { kind: "payment", title: reason === "payment_failed" ? "Your plan ended: payment failed" : "Your plan has ended", body: `You're now on ${PLANS[nextPlan].name}. Credit you bought stays in your balance.`, url: "/billing" });
    await sendEmail({ to: s.email, category: "billing", content: billingNotice({ kind: "subscription_updated", plan: PLANS[nextPlan].name }, emailLinks()), idempotencyKey: `ended-${sub}-${s.currentPeriodEnd}` }).catch(() => undefined);
  }
}

/**
 * Subscriptions stopped by account closure before October 2026 (when closing still cancelled
 * renewal). A restore lets them run to the period end; renewing needs the customer to resume.
 */
export async function resumeAfterRestore(sub: string) {
  const s = await getSubscription(sub);
  if (!s || s.status !== "canceled" || s.endedReason !== "account_closed") return;
  const live = Date.parse(s.currentPeriodEnd) > Date.now();
  await save({ ...s, status: live ? "active" : "ended", cancelAtPeriodEnd: true, nextAttemptAt: live ? s.currentPeriodEnd : null, endedReason: live ? undefined : "account_closed" });
}

/** Permanent deletion: remove the card at Bachs and the subscription here. */
export async function purgeSubscription(sub: string) {
  const s = await getSubscription(sub);
  if (!s) return;
  if (s.card) {
    const key = (await appSecret().catch(() => ({}) as { bachsSecretKey?: string })).bachsSecretKey;
    if (key) await new Bachs(key).removeCard(s.card.customerId, s.card.paymentMethodId).catch((e) => console.warn("bachs remove card failed", (e as Error).message));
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

export type RenewalOutcome = "renewed" | "pending" | "failed" | "ended" | "held" | "skipped";

/** A renewal charge's request, rebuilt identically from the subscription (same body + same key = no double charge). */
function renewalCharge(s: Subscription, ref: string, attempt: number, customerId?: string) {
  return {
    input: {
      customerId: s.card!.customerId,
      paymentMethodId: s.card!.paymentMethodId,
      amountMinor: s.amountMinor,
      currency: s.currency,
      reference: ref,
      description: `Codaq ${PLANS[s.plan].name} (${s.interval === "year" ? "yearly" : "monthly"})`,
      metadata: { sub: s.sub, plan: s.plan, interval: s.interval, purpose: "renewal", attempt: String(attempt), ...(customerId ? { customerId } : {}) },
    },
    idempotencyKey: `charge-${ref}`,
  };
}

/** What this subscriber pays now (older records: the built-in price and credit they bought). */
function soldTerms(s: Pick<Subscription, "plan" | "interval" | "priceMicro" | "creditsMicro">) {
  const builtin = planTerms(s.plan, s.interval);
  return { priceMicro: s.priceMicro ?? builtin.priceMicro, creditsMicro: s.creditsMicro ?? builtin.creditsMicro };
}

/** The fields a renewal changes when the plan's price or credit has changed (else nothing). */
async function repriced(s: Subscription, now: Date): Promise<Partial<Subscription>> {
  const cfg = await platformConfig();
  if (!cfg.planPrices) return {};
  const plans = plansWith(cfg.planPrices);
  const sold = soldTerms(s);
  const next = renewalTerms(planTerms(s.plan, s.interval, plans), sold, s.priceNotice ?? undefined, cfg.priceNoticeDays, now);
  if (sameTerms(next, sold)) return {};
  if (next.priceMicro === sold.priceMicro) return { creditsMicro: next.creditsMicro, priceMicro: next.priceMicro };
  // The exchange rate on file belongs to the billing currency only.
  if (s.currency !== "USD" && s.currency !== cfg.billingCurrency) return {};
  const rate = s.currency === "USD" ? 1 : cfg.usdExchangeRate;
  return { creditsMicro: next.creditsMicro, priceMicro: next.priceMicro, amountMinor: Math.round((next.priceMicro / 1_000_000) * rate * 100) };
}

/**
 * Tells subscribers about a dearer price (or less credit) before it reaches their renewal. Runs
 * with the hourly renewals job; each change is sent once.
 */
export async function sendPriceNotices(now: Date): Promise<number> {
  const cfg = await platformConfig();
  if (!cfg.planPrices) return 0;
  const plans = plansWith(cfg.planPrices);
  let sent = 0;
  let start: Record<string, unknown> | undefined;
  do {
    const r = await ddb.send(new QueryCommand({ TableName: env.tableName, IndexName: "GSI2", KeyConditionExpression: "GSI2PK = :pk", ExpressionAttributeValues: { ":pk": "SUBSCRIPTIONS" }, ExclusiveStartKey: start }));
    start = r.LastEvaluatedKey;
    for (const s of (r.Items ?? []) as Subscription[]) {
      if ((s.status !== "active" && s.status !== "past_due") || s.cancelAtPeriodEnd || !s.card) continue;
      const today = planTerms(s.plan, s.interval, plans);
      if (!termsAreWorse(soldTerms(s), today) || (s.priceNotice && sameTerms(s.priceNotice, today))) continue;
      const from = firstRenewalAt(s.currentPeriodEnd, s.interval, cfg.priceNoticeDays, now).toUTCString().slice(0, 16);
      const rate = s.currency === "USD" ? 1 : cfg.usdExchangeRate;
      const price = money(Math.round((today.priceMicro / 1_000_000) * rate * 100), s.currency);
      try {
        await sendEmail({
          to: s.email,
          category: "billing",
          content: billingNotice({ kind: "price_change", plan: PLANS[s.plan].name, amountUsd: price, credit: formatUsd(today.creditsMicro), from }, emailLinks()),
          idempotencyKey: `price-${s.sub}-${today.priceMicro}-${today.creditsMicro}`,
        });
      } catch (e) {
        console.error("price notice failed", { sub: s.sub, error: (e as Error).message });
        continue; // not told, so the old price still applies; tried again next hour
      }
      // Only this field: a payment may be updating the rest of the record.
      await ddb.send(new UpdateCommand({ TableName: env.tableName, Key: subKey(s.sub), UpdateExpression: "SET priceNotice = :n", ConditionExpression: "attribute_exists(PK)", ExpressionAttributeValues: { ":n": { ...today, sentAt: now.toISOString() } } }));
      await notify(s.sub, { kind: "payment", title: "Your plan's price is changing", body: `From ${from} your ${PLANS[s.plan].name} plan costs ${price}.`, url: "/billing" });
      sent++;
    }
  } while (start);
  return sent;
}

/** Waits a few seconds for a fresh charge to finish (most do); still pending → the webhook or next run settles it. */
async function settleSoon(ps: Bachs, p: BachsPayment, waits = [2500, 2500, 4000]): Promise<BachsPayment> {
  let cur = p;
  for (const ms of waits) {
    if (!PENDING_STATUSES.has(cur.status)) break;
    await new Promise((r) => setTimeout(r, ms));
    cur = await ps.getPayment(cur.payment_id).catch(() => cur);
  }
  return cur;
}

export async function renew(sub: string, now = new Date(), client?: Bachs, waits?: number[]): Promise<RenewalOutcome> {
  if (!(await claim(sub, now))) return "skipped";
  const s = await getSubscription(sub);
  if (!s) return "skipped";
  const profile = await getProfile(sub);
  const ps = client ?? (await bachs());

  // A charge from an earlier run may have settled since (or its result never reached us).
  if (s.pendingReference) {
    let p: BachsPayment | null = null;
    if (s.pendingChargeId) p = await ps.getPayment(s.pendingChargeId).catch(() => null);
    else if (s.card) {
      // The earlier request's outcome was unknown: repeat it exactly (same key), which returns the
      // original charge if it exists instead of charging again.
      const prev = renewalCharge(s, s.pendingReference, s.failedAttempts + 1, profile?.customerId);
      p = await ps.charge(prev.input, prev.idempotencyKey).catch(() => null);
    }
    if (p && PAID_STATUSES.has(p.status)) return (await settlePayment(fromPayment(p), ps)).applied ? "renewed" : "skipped";
    if (!p || PENDING_STATUSES.has(p.status)) {
      await save({ ...s, ...(p ? { pendingChargeId: p.payment_id } : {}), nextAttemptAt: new Date(now.getTime() + 3_600_000).toISOString() });
      return "pending";
    }
    // It failed: fall through to a new attempt (with its own reference).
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
  if (action.kind === "hold") {
    await save({ ...s, nextAttemptAt: new Date(now.getTime() + RENEWAL_HOLD_HOURS * 3_600_000).toISOString() });
    return "held";
  }

  // A new price is taken up at the first attempt of a renewal; retries charge the same amount.
  // Saved before the card is charged: the payment is checked against the stored record. Only these
  // fields, so the job's lock on the record stays.
  if (s.failedAttempts === 0) {
    const next = await repriced(s, now);
    const fields = Object.entries(next);
    if (fields.length) {
      await ddb.send(new UpdateCommand({ TableName: env.tableName, Key: subKey(sub), UpdateExpression: `SET ${fields.map(([k]) => `${k} = :${k}`).join(", ")}`, ExpressionAttributeValues: Object.fromEntries(fields.map(([k, v]) => [`:${k}`, v])) }));
      Object.assign(s, next);
    }
  }

  const attempt = s.failedAttempts + 1;
  // Unique per period and attempt, and sent with a matching idempotency key: a retry of the same
  // attempt can never charge twice. A charge from this attempt that later failed used it already.
  const ref = reference("ren", sub, `${Date.parse(s.currentPeriodEnd).toString(36)}-a${attempt}${s.pendingReference ? "p" : ""}`);
  const req = renewalCharge(s, ref, attempt, profile?.customerId);
  let p: BachsPayment | null = null;
  let error: string | null = null;
  try {
    p = await settleSoon(ps, await ps.charge(req.input, req.idempotencyKey), waits);
  } catch (e) {
    if (e instanceof BachsError && e.outcomeUnknown) {
      // The charge may exist: don't treat it as declined. The next run repeats it with the same key.
      await save({ ...s, pendingReference: ref, pendingChargeId: null, nextAttemptAt: new Date(now.getTime() + 3_600_000).toISOString() });
      return "pending";
    }
    error = e instanceof BachsError ? cardError(e) : (e as Error).message;
  }
  if (p && PAID_STATUSES.has(p.status)) return (await settlePayment(fromPayment(p), ps)).applied ? "renewed" : "skipped";
  if (p && PENDING_STATUSES.has(p.status)) {
    await save({ ...s, pendingReference: ref, pendingChargeId: p.payment_id, nextAttemptAt: new Date(now.getTime() + 3_600_000).toISOString() });
    return "pending";
  }

  const retryAt = nextRetryAt(attempt, now);
  const reason = error ?? p?.message ?? "declined";
  await save({ ...s, status: "past_due", failedAttempts: attempt, nextAttemptAt: (retryAt ?? now).toISOString(), lastError: reason.slice(0, 200), pendingReference: null, pendingChargeId: null });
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
  await notify(sub, { kind: "payment", title: "Payment failed", body: `We couldn't charge ${money(s.amountMinor, s.currency)} for your plan.${retryAt ? ` We'll try again on ${retryAt.toUTCString().slice(0, 16)}.` : ""} Check your card in Billing.`, url: "/billing" });
  return "failed";
}

/** Why a saved card couldn't be charged, in words staff and the customer understand. */
function cardError(e: BachsError): string {
  if (e.code === "PAYMENT_METHOD_UNUSABLE" || e.code === "SAVED_PAYMENT_METHOD_NOT_FOUND") return "The saved card has expired or was removed.";
  if (e.code === "NO_SAVED_PAYMENT_METHOD") return "No saved card.";
  return e.message;
}

// ───────────────────────── Console ─────────────────────────

/** Flags staff should look at for a subscription. */
export function subscriptionFlags(s: Subscription, accountStatus: string | undefined): string[] {
  const flags: string[] = [];
  const charging = (s.status === "active" || s.status === "past_due") && !s.cancelAtPeriodEnd;
  if (charging && accountStatus === "PENDING_DELETION") flags.push("renews but the account is closed (cancel only if the customer asks)");
  else if (charging && (accountStatus === "SUSPENDED" || accountStatus === "BANNED")) flags.push(`renewal on hold: account ${accountStatus.toLowerCase()}`);
  else if (charging && accountStatus !== "ACTIVE") flags.push(accountStatus ? `renews but account is ${accountStatus.toLowerCase().replace(/_/g, " ")}` : "renews but account no longer exists");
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

/**
 * Refunds the last payment (in full, or `amountMinor` of it, in the settlement currency). Bachs
 * finishes refunds asynchronously; the credit is taken back when refund.paid arrives (webhook →
 * ledger.clawbackRefund). A payment takes one refund.
 */
export async function refundLastPayment(sub: string, amountMinor: number | undefined, note: string) {
  const s = await getSubscription(sub);
  if (!s?.lastPaidReference || !s.lastPaidChargeId) throw new HttpError(400, "NOTHING_TO_REFUND", "There's no payment to refund.");
  const ref = `cdq-rf-${s.lastPaidChargeId}`;
  try {
    const r = await (await bachs()).refund({ chargeId: s.lastPaidChargeId, reference: ref, amountMinor, reason: note }, `refund-${s.lastPaidChargeId}`);
    return { reference: s.lastPaidReference, refundId: r.refund_id, status: r.status, amountMinor: toMinor(r.requested_amount), currency: s.currency };
  } catch (e) {
    if (e instanceof BachsError && e.status === 409) throw new HttpError(409, "ALREADY_REFUNDED", "This payment already has a refund. A payment can be refunded once.");
    if (e instanceof BachsError && e.status === 400) throw new HttpError(400, "REFUND_REFUSED", e.message);
    throw e;
  }
}

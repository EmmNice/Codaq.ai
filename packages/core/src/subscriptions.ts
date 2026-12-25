/**
 * Subscription rules for card-on-file billing (Bachs). The card is charged once at checkout and
 * saved on the account's Bachs customer; Codaq's own renewal job charges it off-session at the end
 * of each period. These are the pure rules; services/api/src/lib/subscriptions.ts does the I/O.
 */
import { PLANS, yearlyPriceMicro, type Plan, type PaidPlanId, type PlanId } from "./plans.js";

export type BillingInterval = "month" | "year";
export type SubscriptionStatus = "active" | "past_due" | "canceled" | "ended";

/** Billing currencies (ones Bachs can price a checkout in). Plans need a card Bachs can save (USD, NGN); top-ups can be any of these. Prices are set in USD; other currencies use the console's rate. */
export const BILLING_CURRENCIES = ["USD", "NGN", "GHS", "KES"] as const;
export type BillingCurrency = (typeof BILLING_CURRENCIES)[number];

/** Hours to wait after a failed renewal before trying again. After the last one the plan ends. */
export const RENEWAL_RETRY_HOURS = [24, 72, 120];

/** What a plan costs per billing period, in the currency's minor unit (cents, kobo…). */
export function periodPriceMinor(plan: PaidPlanId, interval: BillingInterval, currency: BillingCurrency, usdRate: number, plans: Record<PlanId, Plan> = PLANS): number {
  const micro = interval === "year" ? yearlyPriceMicro(plans[plan].priceMicro) : plans[plan].priceMicro;
  const usd = micro / 1_000_000;
  const rate = currency === "USD" ? 1 : usdRate;
  if (!(rate > 0)) throw new Error(`No exchange rate set for ${currency}`);
  return Math.round(usd * rate * 100);
}

// ── Price changes for people already subscribed ─────────────────────────────

/** What one period costs (US dollars, micro) and the monthly credit that comes with it. */
export interface PlanTerms {
  priceMicro: number;
  creditsMicro: number;
}

export interface PriceNotice extends PlanTerms {
  sentAt: string;
}

export function planTerms(plan: PaidPlanId, interval: BillingInterval, plans: Record<PlanId, Plan> = PLANS): PlanTerms {
  return { priceMicro: interval === "year" ? yearlyPriceMicro(plans[plan].priceMicro) : plans[plan].priceMicro, creditsMicro: plans[plan].creditsMicro };
}

/** Dearer, or less credit: the subscriber must be told before it applies. */
export function termsAreWorse(sold: PlanTerms, next: PlanTerms): boolean {
  return next.priceMicro > sold.priceMicro || next.creditsMicro < sold.creditsMicro;
}

export const sameTerms = (a: PlanTerms, b: PlanTerms) => a.priceMicro === b.priceMicro && a.creditsMicro === b.creditsMicro;

/**
 * What a renewal is charged: today's terms, except that a worse change waits until the subscriber
 * has had `noticeDays` of notice of exactly those terms (Billing policy, "Price changes").
 */
export function renewalTerms(today: PlanTerms, sold: PlanTerms, notice: PriceNotice | undefined, noticeDays: number, now: Date): PlanTerms {
  if (!termsAreWorse(sold, today)) return today;
  const told = notice && sameTerms(notice, today) && now.getTime() - Date.parse(notice.sentAt) >= noticeDays * 86_400_000;
  return told ? today : sold;
}

/** The first renewal date that will be charged the new terms, for a notice sent now. */
export function firstRenewalAt(currentPeriodEnd: string, interval: BillingInterval, noticeDays: number, now: Date): Date {
  let at = new Date(currentPeriodEnd);
  while (at.getTime() - now.getTime() < noticeDays * 86_400_000) at = periodEnd(at, interval);
  return at;
}

/**
 * Credits granted for one paid period (a yearly plan gets the 12 months at once). A subscriber
 * keeps the monthly credit they bought; without one recorded it is the built-in amount, which is
 * what every subscription from before editable prices was sold with.
 */
export function periodCreditsMicro(plan: PaidPlanId, interval: BillingInterval, monthlyMicro: number = PLANS[plan].creditsMicro): number {
  return monthlyMicro * (interval === "year" ? 12 : 1);
}

/** End of a period that starts at `start` (calendar month/year; the 31st rolls to month end). */
export function periodEnd(start: Date, interval: BillingInterval): Date {
  const d = new Date(start);
  const day = d.getUTCDate();
  d.setUTCDate(1); // move from the 1st so Feb 29 / Jan 31 don't overflow into the next month
  if (interval === "year") d.setUTCFullYear(d.getUTCFullYear() + 1);
  else d.setUTCMonth(d.getUTCMonth() + 1);
  const lastDay = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(day, lastDay));
  return d;
}

export interface SubscriptionState {
  status: SubscriptionStatus;
  cancelAtPeriodEnd: boolean;
  currentPeriodEnd: string;
  failedAttempts: number;
  /** A saved card is on file. */
  hasCard: boolean;
}

export type RenewalAction =
  | { kind: "charge" }
  /** End the plan now: cancelled (by the customer, or by staff at their written request), no card, unpaid, or the account no longer exists. */
  | { kind: "end"; reason: "canceled" | "no_card" | "payment_failed" | "account_deleted" }
  /** Don't charge yet and don't cancel: the account is suspended or banned. Checked again later. */
  | { kind: "hold" }
  | { kind: "wait" };

/** How long a held renewal waits before the job looks at it again. */
export const RENEWAL_HOLD_HOURS = 24;

/**
 * What the renewal job does with a subscription that is due.
 *
 * Codaq never cancels a plan on the customer's behalf. Only the customer cancels (or removes the
 * card), or staff do it when the customer asks in writing. So a closed account that is still in
 * its 14-day restore window keeps renewing unless its owner cancelled. A suspended or banned
 * account isn't charged, but its plan isn't cancelled either: the renewal waits until staff
 * reactivate or close it. A plan does end on its own when payment keeps failing.
 */
export function renewalAction(s: SubscriptionState, accountStatus: string, now: Date): RenewalAction {
  if (s.status === "canceled" || s.status === "ended") return { kind: "wait" };
  if (Date.parse(s.currentPeriodEnd) > now.getTime() && s.status === "active") return { kind: "wait" };
  if (accountStatus === "DELETED") return { kind: "end", reason: "account_deleted" };
  if (s.cancelAtPeriodEnd) return { kind: "end", reason: "canceled" };
  if (accountStatus === "SUSPENDED" || accountStatus === "BANNED") return { kind: "hold" };
  if (!s.hasCard) return { kind: "end", reason: "no_card" };
  if (s.failedAttempts > RENEWAL_RETRY_HOURS.length) return { kind: "end", reason: "payment_failed" };
  return { kind: "charge" };
}

/** When to try again after `failedAttempts` failures, or null when the plan should end. */
export function nextRetryAt(failedAttempts: number, now: Date): Date | null {
  const hours = RENEWAL_RETRY_HOURS[failedAttempts - 1];
  return hours === undefined ? null : new Date(now.getTime() + hours * 3_600_000);
}

/**
 * Where a renewed period starts. Normally at the old period's end, so dates don't drift. A
 * renewal that was held for a long time (suspended account) starts now instead, so the customer
 * isn't charged for weeks they couldn't use.
 */
export function renewalPeriodStart(currentPeriodEnd: string, now: Date): Date {
  const end = new Date(currentPeriodEnd);
  return now.getTime() - end.getTime() > 7 * 86_400_000 ? now : end;
}

/** A card that expires before the given date can't pay that renewal. */
export function cardExpiresBefore(expMonth: number, expYear: number, when: Date): boolean {
  const lastValid = Date.UTC(expYear, expMonth, 0, 23, 59, 59); // last day of the expiry month
  return lastValid < when.getTime();
}

/** "$20.00 AI credits / month" or, yearly, "$240.00 AI credits for the year (12 months at once)". */
export function planCreditLine(plan: PaidPlanId, interval: BillingInterval, format: (micro: number) => string, plans: Record<PlanId, Plan> = PLANS): string {
  const monthly = plans[plan].creditsMicro;
  return interval === "year" ? `${format(periodCreditsMicro(plan, "year", monthly))} AI credits for the year (12 months at once)` : `${format(monthly)} AI credits / month`;
}

/** Plan feature bullets worded for the billing interval (monthly wording becomes yearly). */
export function planFeatures(plan: PaidPlanId, interval: BillingInterval, format: (micro: number) => string, plans: Record<PlanId, Plan> = PLANS): string[] {
  if (interval !== "year") return [...plans[plan].features];
  return plans[plan].features.map((f) => (/AI credits every month/.test(f) ? `${format(periodCreditsMicro(plan, "year", plans[plan].creditsMicro))} AI credits, all 12 months at once` : f));
}

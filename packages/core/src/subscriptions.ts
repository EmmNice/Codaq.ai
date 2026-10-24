/**
 * Subscription rules for card-on-file billing (Paystack). The card is charged once at checkout;
 * Paystack returns a reusable authorization, and Codaq's own renewal job charges it at the end of
 * each period. These are the pure rules; services/api/src/lib/subscriptions.ts does the I/O.
 */
import { PLANS, yearlyPriceMicro, type PaidPlanId } from "./plans.js";

export type BillingInterval = "month" | "year";
export type SubscriptionStatus = "active" | "past_due" | "canceled" | "ended";

/** Currencies Paystack settles. Prices are set in USD; other currencies use the console's rate. */
export const BILLING_CURRENCIES = ["USD", "NGN", "GHS", "KES", "ZAR"] as const;
export type BillingCurrency = (typeof BILLING_CURRENCIES)[number];

/** Hours to wait after a failed renewal before trying again. After the last one the plan ends. */
export const RENEWAL_RETRY_HOURS = [24, 72, 120];

/** What a plan costs per billing period, in the currency's minor unit (cents, kobo…). */
export function periodPriceMinor(plan: PaidPlanId, interval: BillingInterval, currency: BillingCurrency, usdRate: number): number {
  const micro = interval === "year" ? yearlyPriceMicro(PLANS[plan].priceMicro) : PLANS[plan].priceMicro;
  const usd = micro / 1_000_000;
  const rate = currency === "USD" ? 1 : usdRate;
  if (!(rate > 0)) throw new Error(`No exchange rate set for ${currency}`);
  return Math.round(usd * rate * 100);
}

/** Credits granted for one paid period (a yearly plan gets the 12 months at once). */
export function periodCreditsMicro(plan: PaidPlanId, interval: BillingInterval): number {
  return PLANS[plan].creditsMicro * (interval === "year" ? 12 : 1);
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
  /** A reusable card authorization is on file. */
  hasCard: boolean;
}

export type RenewalAction =
  | { kind: "charge" }
  /** End the plan now: cancelled by the customer, or no card left to charge. */
  | { kind: "end"; reason: "canceled" | "no_card" | "payment_failed" | "account_closed" }
  | { kind: "wait" };

/**
 * What the renewal job does with a subscription that is due. An account that is closed, banned
 * or suspended is never charged.
 */
export function renewalAction(s: SubscriptionState, accountStatus: string, now: Date): RenewalAction {
  if (s.status === "canceled" || s.status === "ended") return { kind: "wait" };
  if (Date.parse(s.currentPeriodEnd) > now.getTime() && s.status === "active") return { kind: "wait" };
  if (accountStatus !== "ACTIVE") return { kind: "end", reason: "account_closed" };
  if (s.cancelAtPeriodEnd) return { kind: "end", reason: "canceled" };
  if (!s.hasCard) return { kind: "end", reason: "no_card" };
  if (s.failedAttempts > RENEWAL_RETRY_HOURS.length) return { kind: "end", reason: "payment_failed" };
  return { kind: "charge" };
}

/** When to try again after `failedAttempts` failures, or null when the plan should end. */
export function nextRetryAt(failedAttempts: number, now: Date): Date | null {
  const hours = RENEWAL_RETRY_HOURS[failedAttempts - 1];
  return hours === undefined ? null : new Date(now.getTime() + hours * 3_600_000);
}

/** A card that expires before the given date can't pay that renewal. */
export function cardExpiresBefore(expMonth: number, expYear: number, when: Date): boolean {
  const lastValid = Date.UTC(expYear, expMonth, 0, 23, 59, 59); // last day of the expiry month
  return lastValid < when.getTime();
}

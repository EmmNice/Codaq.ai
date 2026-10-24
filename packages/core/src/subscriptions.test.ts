import { describe, expect, it } from "vitest";
import { cardExpiresBefore, nextRetryAt, periodCreditsMicro, periodEnd, periodPriceMinor, renewalAction, type SubscriptionState } from "./subscriptions.js";

const due: SubscriptionState = { status: "active", cancelAtPeriodEnd: false, currentPeriodEnd: "2026-10-01T00:00:00.000Z", failedAttempts: 0, hasCard: true };
const now = new Date("2026-10-01T01:00:00.000Z");

describe("prices", () => {
  it("charges the plan price in minor units, yearly at 10% off", () => {
    expect(periodPriceMinor("PRO", "month", "USD", 1)).toBe(2000);
    expect(periodPriceMinor("SCALE", "year", "USD", 1)).toBe(86400);
    expect(periodPriceMinor("PRO", "month", "NGN", 1500)).toBe(3_000_000);
    expect(() => periodPriceMinor("PRO", "month", "NGN", 0)).toThrow(/exchange rate/);
  });
  it("grants a year of credits at once on yearly plans", () => {
    expect(periodCreditsMicro("PRO", "year")).toBe(12 * periodCreditsMicro("PRO", "month"));
  });
});

describe("periods", () => {
  it("adds calendar months, keeping month ends sane", () => {
    expect(periodEnd(new Date("2026-01-31T10:00:00Z"), "month").toISOString()).toBe("2026-02-28T10:00:00.000Z");
    expect(periodEnd(new Date("2026-03-15T10:00:00Z"), "month").toISOString()).toBe("2026-04-15T10:00:00.000Z");
    expect(periodEnd(new Date("2028-02-29T00:00:00Z"), "year").toISOString()).toBe("2029-02-28T00:00:00.000Z");
  });
});

describe("renewal decisions", () => {
  it("charges an active, due subscription with a card", () => {
    expect(renewalAction(due, "ACTIVE", now)).toEqual({ kind: "charge" });
  });
  it("never charges a closed, banned or suspended account", () => {
    for (const s of ["PENDING_DELETION", "BANNED", "SUSPENDED"]) expect(renewalAction(due, s, now)).toEqual({ kind: "end", reason: "account_closed" });
  });
  it("ends instead of charging when the customer cancelled", () => {
    expect(renewalAction({ ...due, cancelAtPeriodEnd: true }, "ACTIVE", now)).toEqual({ kind: "end", reason: "canceled" });
  });
  it("ends when there's no card, waits when not due yet", () => {
    expect(renewalAction({ ...due, hasCard: false }, "ACTIVE", now)).toEqual({ kind: "end", reason: "no_card" });
    expect(renewalAction(due, "ACTIVE", new Date("2026-09-30T00:00:00Z"))).toEqual({ kind: "wait" });
  });
  it("retries after 1, 3 and 5 days, then ends", () => {
    expect(nextRetryAt(1, now)?.toISOString()).toBe("2026-10-02T01:00:00.000Z");
    expect(nextRetryAt(3, now)?.toISOString()).toBe("2026-10-06T01:00:00.000Z");
    expect(nextRetryAt(4, now)).toBeNull();
    expect(renewalAction({ ...due, status: "past_due", failedAttempts: 4 }, "ACTIVE", now)).toEqual({ kind: "end", reason: "payment_failed" });
  });
  it("knows when a card expires before the next renewal", () => {
    expect(cardExpiresBefore(10, 2026, new Date("2026-11-01T00:00:00Z"))).toBe(true);
    expect(cardExpiresBefore(10, 2026, new Date("2026-10-31T12:00:00Z"))).toBe(false);
  });
});

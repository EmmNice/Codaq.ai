import { describe, expect, it } from "vitest";

process.env.TABLE_NAME = "test";
const { clawbackAmount } = await import("./ledger.js");

describe("refund clawback amount", () => {
  it("takes back the refunded share of what the payment bought", () => {
    expect(clawbackAmount({ grantedMicro: 20_000_000, paidMinor: 1_000_000, refundedMinor: 1_000_000, alreadyClawedMicro: 0 })).toBe(20_000_000);
    expect(clawbackAmount({ grantedMicro: 20_000_000, paidMinor: 1_000_000, refundedMinor: 250_000, alreadyClawedMicro: 0 })).toBe(5_000_000);
  });
  it("never takes more than the payment granted, across partial refunds", () => {
    // Paystack reports each refund's own amount: a second refund takes its share, capped by what's left.
    expect(clawbackAmount({ grantedMicro: 20_000_000, paidMinor: 1_000_000, refundedMinor: 100_000, alreadyClawedMicro: 15_000_000 })).toBe(2_000_000);
    expect(clawbackAmount({ grantedMicro: 20_000_000, paidMinor: 1_000_000, refundedMinor: 900_000, alreadyClawedMicro: 15_000_000 })).toBe(5_000_000);
    expect(clawbackAmount({ grantedMicro: 20_000_000, paidMinor: 1_000_000, refundedMinor: 5_000_000, alreadyClawedMicro: 0 })).toBe(20_000_000);
    expect(clawbackAmount({ grantedMicro: 20_000_000, paidMinor: 1_000_000, refundedMinor: 1_000_000, alreadyClawedMicro: 20_000_000 })).toBe(0);
  });
  it("is zero for missing data", () => {
    expect(clawbackAmount({ grantedMicro: 0, paidMinor: 1, refundedMinor: 1, alreadyClawedMicro: 0 })).toBe(0);
    expect(clawbackAmount({ grantedMicro: 1, paidMinor: 0, refundedMinor: 1, alreadyClawedMicro: 0 })).toBe(0);
  });
});

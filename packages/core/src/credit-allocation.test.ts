import { describe, expect, it } from "vitest";
import {
  CREDIT_ALLOCATION_LIMITS,
  canTransition,
  isApprovable,
  isDistinctApprover,
  reclaimableMicro,
  validateCreditRequest,
} from "./credit-allocation.js";
import { usd } from "./money.js";

const NOW = Date.parse("2026-10-23T12:00:00.000Z");
const future = (ms: number) => new Date(NOW + ms).toISOString();

describe("credit allocation: request validation", () => {
  const base = { targetSub: "user-1", amountMicro: usd(10), reason: "Goodwill for outage", expiresAt: future(7 * 86_400_000) };

  it("accepts a well-formed request", () => {
    expect(validateCreditRequest(base, NOW)).toEqual({ ok: true });
  });

  it("requires a target user", () => {
    expect(validateCreditRequest({ ...base, targetSub: "" }, NOW)).toMatchObject({ ok: false, code: "TARGET_REQUIRED" });
  });

  it("enforces amount bounds (integer micro-USD, within [min, max])", () => {
    expect(validateCreditRequest({ ...base, amountMicro: 0 }, NOW)).toMatchObject({ code: "AMOUNT_TOO_SMALL" });
    expect(validateCreditRequest({ ...base, amountMicro: 10.5 }, NOW)).toMatchObject({ code: "AMOUNT_TOO_SMALL" });
    expect(validateCreditRequest({ ...base, amountMicro: CREDIT_ALLOCATION_LIMITS.maxAmountMicro + 1 }, NOW)).toMatchObject({ code: "AMOUNT_TOO_LARGE" });
  });

  it("requires a reason of sensible length", () => {
    expect(validateCreditRequest({ ...base, reason: "x" }, NOW)).toMatchObject({ code: "REASON_INVALID" });
    expect(validateCreditRequest({ ...base, reason: "y".repeat(501) }, NOW)).toMatchObject({ code: "REASON_INVALID" });
  });

  it("requires a mandatory, future, not-too-far expiry", () => {
    expect(validateCreditRequest({ ...base, expiresAt: undefined }, NOW)).toMatchObject({ code: "EXPIRY_REQUIRED" });
    expect(validateCreditRequest({ ...base, expiresAt: "not-a-date" }, NOW)).toMatchObject({ code: "EXPIRY_INVALID" });
    expect(validateCreditRequest({ ...base, expiresAt: future(-1000) }, NOW)).toMatchObject({ code: "EXPIRY_TOO_SOON" });
    expect(validateCreditRequest({ ...base, expiresAt: future(0) }, NOW)).toMatchObject({ code: "EXPIRY_TOO_SOON" }); // exactly now
    expect(validateCreditRequest({ ...base, expiresAt: future(400 * 86_400_000) }, NOW)).toMatchObject({ code: "EXPIRY_TOO_FAR" });
  });
});

describe("credit allocation: four-eyes approval", () => {
  it("a requester can never approve their own request (compared by sub)", () => {
    expect(isDistinctApprover("admin-A", "admin-A")).toBe(false);
    expect(isDistinctApprover("admin-A", "admin-B")).toBe(true);
    expect(isDistinctApprover("", "admin-B")).toBe(false);
    expect(isDistinctApprover("admin-A", "")).toBe(false);
  });

  it("only a pending, unexpired request is approvable", () => {
    const exp = future(86_400_000);
    expect(isApprovable({ status: "pending", expiresAt: exp }, NOW)).toEqual({ ok: true });
    expect(isApprovable({ status: "approved", expiresAt: exp }, NOW)).toMatchObject({ code: "NOT_PENDING" });
    expect(isApprovable({ status: "rejected", expiresAt: exp }, NOW)).toMatchObject({ code: "NOT_PENDING" });
    expect(isApprovable({ status: "pending", expiresAt: future(-1) }, NOW)).toMatchObject({ code: "REQUEST_EXPIRED" });
  });
});

describe("credit allocation: status machine", () => {
  it("allows only the legal transitions", () => {
    expect(canTransition("pending", "approved")).toBe(true);
    expect(canTransition("pending", "rejected")).toBe(true);
    expect(canTransition("pending", "expired")).toBe(true);
    expect(canTransition("approved", "revoked")).toBe(true);
    expect(canTransition("approved", "expired")).toBe(true);
    // Illegal / terminal transitions
    expect(canTransition("pending", "revoked")).toBe(false);
    expect(canTransition("approved", "approved")).toBe(false);
    expect(canTransition("rejected", "approved")).toBe(false);
    expect(canTransition("revoked", "approved")).toBe(false);
    expect(canTransition("expired", "approved")).toBe(false);
  });
});

describe("credit allocation: reclaim maths (expiry / revoke)", () => {
  it("reclaims the full grant when nothing was spent", () => {
    expect(reclaimableMicro(usd(10), 0, usd(10))).toBe(usd(10));
  });
  it("reclaims only the unspent portion", () => {
    expect(reclaimableMicro(usd(10), usd(4), usd(20))).toBe(usd(6));
  });
  it("reclaims nothing once the grant is fully spent", () => {
    expect(reclaimableMicro(usd(10), usd(10), usd(5))).toBe(0);
    expect(reclaimableMicro(usd(10), usd(15), usd(5))).toBe(0);
  });
  it("never reclaims more than the current balance (never drives it negative)", () => {
    expect(reclaimableMicro(usd(10), 0, usd(3))).toBe(usd(3));
    expect(reclaimableMicro(usd(10), 0, 0)).toBe(0);
  });
  it("is robust to negative/garbage inputs", () => {
    expect(reclaimableMicro(usd(10), -5, usd(10))).toBe(usd(10));
    expect(reclaimableMicro(usd(10), usd(2), -100)).toBe(0);
  });
});

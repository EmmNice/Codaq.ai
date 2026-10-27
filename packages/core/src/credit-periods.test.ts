import { describe, expect, it } from "vitest";
import { purchasedCreditKept, purchasedShareOf, settlementOf } from "./plans.js";

/**
 * A model of the account's credit figures and the four operations that move them, written with
 * the same helpers the ledger uses (reserve, settle, renewal/plan end, switch between paid plans).
 * B = balance, P = bought credit not yet spent (incl. what tasks hold), H = bought credit on hold,
 * E = credit period.
 */
type Acct = { B: number; P: number; H: number; E: number };
type Hold = { amt: number; share: number; epoch: number };
const $ = (usd: number) => usd * 1_000_000;
const reserve = (a: Acct, amt: number): Hold => {
  const share = purchasedShareOf(amt, a.B, a.P, a.H);
  a.B -= amt;
  a.H += share;
  return { amt, share, epoch: a.E };
};
const settle = (a: Acct, h: Hold, charge: number) => {
  const s = settlementOf(h.amt, h.share, charge, h.epoch !== a.E);
  a.B += s.balanceDelta;
  a.P += s.purchasedDelta;
  a.H += s.heldDelta;
  return s;
};
/** Renewal or plan end: plan credit is replaced; bought credit (in the balance or on hold) stays. */
const renew = (a: Acct, credits: number) => {
  const kept = purchasedCreditKept(a.P, a.B, a.H);
  a.P = kept + a.H;
  a.B = credits + kept;
  a.E++;
};
/** Switch between paid plans: the old plan's credit carries over, same period. */
const switchPlan = (a: Acct, credits: number) => {
  const kept = purchasedCreditKept(a.P, a.B, a.H);
  a.P = kept + a.H;
  a.B = credits + (a.B - kept) + kept;
};
const bought = (a: Acct) => purchasedCreditKept(a.P, a.B, a.H);

describe("credit periods: holds across renewals and plan switches", () => {
  it("a hold's bought share is what the balance holds beyond plan credit", () => {
    expect(purchasedShareOf($(25), $(30), $(10))).toBe($(5));
    expect(purchasedShareOf($(5), $(30), $(10))).toBe(0);
    expect(purchasedShareOf($(30), $(30), $(10))).toBe($(10));
    // Bought credit already on hold isn't counted twice.
    expect(purchasedShareOf($(50), $(50), $(40), $(40))).toBe(0);
  });

  it("same period: the unused hold comes back in full, bought credit intact", () => {
    const a: Acct = { B: $(30), P: $(10), H: 0, E: 0 };
    const h = reserve(a, $(25));
    settle(a, h, $(25));
    expect([a.B, bought(a), a.H]).toEqual([$(5), $(5), 0]);
    const b: Acct = { B: $(30), P: $(10), H: 0, E: 0 };
    settle(b, reserve(b, $(25)), $(2));
    expect([b.B, bought(b), b.H]).toEqual([$(28), $(10), 0]);
  });

  it("renewal mid-task: old plan credit doesn't roll over and bought credit isn't lost", () => {
    const a: Acct = { B: $(30), P: $(10), H: 0, E: 0 }; // $20 plan + $10 bought
    const h = reserve(a, $(25));
    renew(a, $(20));
    const s = settle(a, h, $(2));
    expect([a.B, bought(a), a.H]).toEqual([$(30), $(10), 0]); // new $20 plan + the $10 bought
    expect(s.expiredMicro).toBe($(18)); // the old period's unused plan credit
  });

  it("renewal mid-task, charge reaching into bought credit", () => {
    const a: Acct = { B: $(30), P: $(10), H: 0, E: 0 };
    const h = reserve(a, $(25));
    renew(a, $(20));
    settle(a, h, $(22));
    expect([a.B, bought(a)]).toEqual([$(28), $(8)]);
  });

  it("renewal mid-task, charge over the hold: the extra comes from the new balance", () => {
    const a: Acct = { B: $(30), P: $(10), H: 0, E: 0 };
    const h = reserve(a, $(25));
    renew(a, $(20));
    settle(a, h, $(27));
    expect([a.B, bought(a)]).toEqual([$(23), $(5)]);
  });

  it("two tasks start at once, then the plan renews: every dollar of bought credit stays", () => {
    const a: Acct = { B: $(100), P: $(40), H: 0, E: 0 }; // $60 plan + $40 bought
    const h1 = reserve(a, $(50));
    const h2 = reserve(a, $(50));
    expect(h1.share + h2.share).toBe($(40));
    renew(a, $(20));
    settle(a, h1, 0);
    settle(a, h2, 0);
    expect([a.B, bought(a), a.H]).toEqual([$(60), $(40), 0]);
  });

  it("switch between paid plans mid-task: held bought credit stays bought credit", () => {
    const a: Acct = { B: $(100), P: $(100), H: 0, E: 0 }; // all bought
    const h = reserve(a, $(100));
    switchPlan(a, $(300));
    settle(a, h, 0);
    expect([a.B, bought(a)]).toEqual([$(400), $(100)]);
    // ...and survives the next renewal.
    renew(a, $(300));
    expect([a.B, bought(a)]).toEqual([$(400), $(100)]);
  });

  it("switch mid-task, task uses everything it held", () => {
    const a: Acct = { B: $(100), P: $(100), H: 0, E: 0 };
    const h = reserve(a, $(100));
    switchPlan(a, $(300));
    settle(a, h, $(100));
    expect([a.B, bought(a), a.H]).toEqual([$(300), 0, 0]);
  });

  it("plan ends mid-task: only the unused bought share comes back", () => {
    const a: Acct = { B: $(30), P: $(10), H: 0, E: 0 };
    const h = reserve(a, $(25));
    renew(a, 0); // plan end: no plan credit
    settle(a, h, $(1));
    expect([a.B, bought(a)]).toEqual([$(10), $(10)]);
  });

  it("holds from before the change (no share recorded) settle the old way", () => {
    const a: Acct = { B: $(5), P: $(10), H: 0, E: 0 };
    settle(a, { amt: $(25), share: 0, epoch: 0 }, $(2));
    expect([a.B, a.P, a.H]).toEqual([$(28), $(10), 0]);
  });
});

import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => {
  process.env.TABLE_NAME = "test";
  return { clawed: 0, paid: 0 };
});
const referral = {
  refereeSub: "friend",
  referrerSub: "sharer",
  rewardMicro: 10_000_000,
  refereeEmailMasked: "a***b@example.com",
  createdAt: "2026-01-01T00:00:00.000Z",
  flags: [],
  referrer: { status: "pending" },
  referee: { status: "revoked", qualifyingReference: "friend-pay" },
};

vi.mock("./db.js", async (orig) => ({
  ...(await orig<typeof import("./db.js")>()),
  ddb: {
    send: async (c: { input: { Key?: { PK: string }; IndexName?: string; TransactItems?: unknown[] } }) => {
      if (c.input.TransactItems) m.paid++;
      if (c.input.IndexName) return { Items: [referral] };
      const pk = c.input.Key?.PK ?? "";
      if (pk === "PAYMENT#friend-pay") return { Item: { clawedMicro: m.clawed || undefined } };
      return pk === "REFERRAL#friend" ? { Item: referral } : {};
    },
  },
}));
vi.mock("./subscriptions.js", () => ({
  cardIdentity: () => undefined,
  getSubscription: async (sub: string) => ({ status: "active", lastPaidReference: `${sub}-pay` }),
}));
vi.mock("./ledger.js", () => ({ getProfile: async () => ({ status: "ACTIVE" }), ledgerItem: () => ({}) }));
vi.mock("./audit.js", () => ({ audit: async () => undefined }));
vi.mock("./notifications.js", () => ({ notify: async () => undefined }));
vi.mock("./rate.js", () => ({ DAY: 86400, hit: async () => 1 }));
vi.mock("./security.js", () => ({ securityAlert: async () => undefined, signal: async () => undefined }));

const { onPaidSubscription } = await import("./referrals.js");

describe("a friend's refunded payment", () => {
  beforeEach(() => {
    m.paid = 0;
  });

  it("doesn't unlock the sharer's reward", async () => {
    m.clawed = 5_000_000;
    expect((await onPaidSubscription({ sub: "sharer", reference: "sharer-pay" })).asReferrer).toBe(0);
    expect(m.paid).toBe(0);
  });

  it("unlocks it when the payment was kept", async () => {
    m.clawed = 0;
    await onPaidSubscription({ sub: "sharer", reference: "sharer-pay" });
    expect(m.paid).toBe(1);
  });
});

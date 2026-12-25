import { beforeEach, describe, expect, it, vi } from "vitest";
import { defaultPlanPrices } from "@codaq/core";

const db = vi.hoisted(() => {
  process.env.TABLE_NAME = "test";
  return { item: {} as Record<string, unknown>, prices: null as unknown };
});

vi.mock("./db.js", () => ({
  nowIso: () => new Date().toISOString(),
  ttlIn: () => 0,
  isConditionalFailure: () => false,
  ddb: {
    send: async (cmd: { constructor: { name: string }; input: Record<string, any> }) => {
      const i = cmd.input;
      if (cmd.constructor.name === "GetCommand") return { Item: { ...db.item } };
      if (cmd.constructor.name === "PutCommand") db.item = { ...i.Item };
      if (cmd.constructor.name === "UpdateCommand") {
        for (const [name, value] of Object.entries(i.ExpressionAttributeValues ?? {})) {
          if (i.UpdateExpression.includes(`= ${name}`) && name !== ":until") db.item[name.slice(1)] = value;
        }
      }
      return {};
    },
  },
}));
vi.mock("./platform-config.js", () => ({ platformConfig: async () => ({ planPrices: db.prices, priceNoticeDays: 7, billingCurrency: "USD", usdExchangeRate: 1 }) }));
vi.mock("./ledger.js", () => ({ getProfile: async () => ({ status: "ACTIVE" }), heldOf: () => 0 }));
vi.mock("./audit.js", () => ({ audit: async () => undefined }));
vi.mock("./email.js", () => ({ sendEmail: async () => undefined, emailLinks: () => undefined }));
vi.mock("./notifications.js", () => ({ notify: async () => undefined }));

const { renew } = await import("./subscriptions.js");

describe("renewal after a price change", () => {
  beforeEach(() => {
    db.item = {
      sub: "u1",
      email: "a@b.co",
      plan: "PRO",
      interval: "month",
      status: "active",
      currency: "USD",
      amountMinor: 2000,
      currentPeriodEnd: "2027-01-01T00:00:00.000Z",
      cancelAtPeriodEnd: false,
      failedAttempts: 0,
      card: { customerId: "c", paymentMethodId: "pm", expMonth: 1, expYear: 2030 },
    };
  });

  it("stores a new price before charging it, so the payment is checked against it", async () => {
    db.prices = { ...defaultPlanPrices(), PRO: { priceUsd: 15, creditUsd: 20 } };
    let charged = 0;
    let stored: unknown;
    const bachs = {
      charge: async (input: { amountMinor: number }) => {
        charged = input.amountMinor;
        stored = db.item.amountMinor;
        throw new Error("declined");
      },
    };
    await renew("u1", new Date("2027-01-02T00:00:00.000Z"), bachs as never, []);
    expect(charged).toBe(1500);
    expect(stored).toBe(1500);
  });
});

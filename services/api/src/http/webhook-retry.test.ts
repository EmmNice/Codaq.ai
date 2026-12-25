import type { APIGatewayProxyEventV2 } from "aws-lambda";
import { describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => {
  process.env.TABLE_NAME = "test";
  return { seen: new Set<string>(), fail: true, runs: 0 };
});

vi.mock("../lib/db.js", async (orig) => ({
  ...(await orig<typeof import("../lib/db.js")>()),
  ddb: {
    send: async (c: { input: { Key?: { PK: string }; Item?: { PK: string } } }) => {
      if (c.input.Item) return void m.seen.add(c.input.Item.PK) ?? {};
      return m.seen.has(c.input.Key!.PK) ? { Item: {} } : {};
    },
  },
}));
vi.mock("../lib/secrets.js", () => ({ appSecret: async () => ({ bachsWebhookSecret: "s" }) }));
vi.mock("../lib/bachs.js", async (orig) => ({
  ...(await orig<typeof import("../lib/bachs.js")>()),
  verifyBachsWebhook: () => ({ id: "evt-1", type: "collection.failed", data: {} }),
}));
vi.mock("../lib/subscriptions.js", () => ({ bachs: async () => ({}) }));
vi.mock("../lib/audit.js", () => ({
  audit: async () => {
    m.runs++;
    if (m.fail) throw new Error("cut off");
  },
  fraudAlert: async () => undefined,
}));

const { webhook } = await import("./billing.js");
const deliver = async () => (await webhook({ body: "{}", headers: {}, requestContext: { http: { method: "POST", path: "/billing/webhook" } } } as unknown as APIGatewayProxyEventV2, {} as never, () => undefined)) as { statusCode: number; body: string };

describe("payment webhook deliveries", () => {
  it("are processed again after a failure, and only once after success", async () => {
    expect((await deliver()).statusCode).toBe(500);
    m.fail = false;
    expect((await deliver()).statusCode).toBe(200);
    expect((await deliver()).body).toContain("duplicate");
    expect(m.runs).toBe(2);
  });
});

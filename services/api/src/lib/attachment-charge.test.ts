import { beforeEach, describe, expect, it, vi } from "vitest";

const chargeUsage = vi.fn(async (_input: unknown) => ({ charged: 3000, shortfall: 0, duplicate: false }));
vi.hoisted(() => {
  process.env.TABLE_NAME = "test";
});
vi.mock("./ledger.js", () => ({ chargeUsage }));

const { chargeForAttachments } = await import("./attachments.js");

describe("attachment reading", () => {
  beforeEach(() => chargeUsage.mockClear());

  it("is charged as soon as it is read, once per task", async () => {
    const usage = { inputTokens: 10, outputTokens: 5, rawMicro: 1000, chargeMicro: 3000, calls: 1 };
    await expect(chargeForAttachments({ sub: "u1", generationId: "g1", projectId: "p1", usage })).resolves.toBe(3000);
    expect(chargeUsage).toHaveBeenCalledWith(expect.objectContaining({ sub: "u1", kind: "ATTACHMENT", chargeMicro: 3000, rawMicro: 1000, idempotencyKey: "att:g1" }));
  });
});

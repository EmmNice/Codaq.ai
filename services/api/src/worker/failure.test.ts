import { beforeEach, describe, expect, it, vi } from "vitest";

const getReservation = vi.fn();
const settleOrphan = vi.fn();
const send = vi.fn();
vi.mock("../jobs/orphans.js", async (orig) => ({ ...(await orig<typeof import("../jobs/orphans.js")>()), getReservation, settleOrphan }));
vi.mock("../lib/ws.js", () => ({ send }));
vi.mock("../lib/ledger.js", () => ({ addStats: vi.fn(async () => undefined) }));

const { main } = await import("./failure.js");
const { orphanCharge } = await import("../jobs/orphans.js");

const timeoutEvent = {
  requestContext: { condition: "RetriesExhausted" },
  requestPayload: { sub: "u1", generationId: "g1", connectionId: "c1", projectId: "p1" },
  responsePayload: { errorType: "Sandbox.Timedout", errorMessage: "Task timed out after 900.00 seconds" },
};

describe("worker failure handler", () => {
  beforeEach(() => {
    getReservation.mockReset();
    settleOrphan.mockReset();
    send.mockReset();
    send.mockResolvedValue(true);
  });

  it("settles the killed task at its metered amount and tells the user", async () => {
    getReservation.mockResolvedValue({ sub: "u1", generationId: "g1", amountMicro: 3_000_000, meteredMicro: 420_000, modelId: "claude-sonnet-4-6", projectId: "p1", workspaceTaskArn: "arn:task" });
    settleOrphan.mockResolvedValue({ chargedMicro: 420_000, balanceMicro: 4_580_000, shortfallMicro: 0, alreadySettled: false });
    const r = await main(timeoutEvent);
    expect(settleOrphan).toHaveBeenCalledWith(expect.objectContaining({ meteredMicro: 420_000, workspaceTaskArn: "arn:task" }), "worker-failed");
    expect(send).toHaveBeenCalledWith("c1", expect.objectContaining({ type: "error", code: "TASK_INTERRUPTED", generationId: "g1", balanceMicro: 4_580_000 }));
    expect(r).toEqual({ settled: true, chargedMicro: 420_000 });
  });

  it("still tells the user when the task never reserved credit", async () => {
    getReservation.mockResolvedValue(null);
    await main(timeoutEvent);
    expect(settleOrphan).not.toHaveBeenCalled();
    expect(send).toHaveBeenCalledWith("c1", expect.objectContaining({ code: "TASK_INTERRUPTED" }));
  });

  it("ignores events without a job", async () => {
    expect(await main({})).toEqual({ settled: false });
  });
});

describe("orphan charge", () => {
  it("charges the metered amount, capped at the reservation, with raw cost from the task's own markup", () => {
    expect(orphanCharge({ amountMicro: 3_000_000, meteredMicro: 600_000, rateNum: 3, rateDen: 1 })).toEqual({ chargeMicro: 600_000, rawCostMicro: 200_000 });
    expect(orphanCharge({ amountMicro: 1_000_000, meteredMicro: 5_000_000, rateNum: 3, rateDen: 1 }).chargeMicro).toBe(1_000_000);
    expect(orphanCharge({ amountMicro: 1_000_000 }).chargeMicro).toBe(0);
  });
});

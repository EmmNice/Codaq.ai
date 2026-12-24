import { beforeEach, describe, expect, it, vi } from "vitest";

const getReservation = vi.fn();
const settleOrphan = vi.fn();
const send = vi.fn();
vi.mock("../jobs/orphans.js", async (orig) => ({ ...(await orig<typeof import("../jobs/orphans.js")>()), getReservation, settleOrphan }));
vi.mock("../lib/ws.js", async (orig) => ({ ...(await orig<typeof import("../lib/ws.js")>()), send }));
// Any error inside the task: here the very first read fails.
vi.mock("../lib/ledger.js", async (orig) => ({ ...(await orig<typeof import("../lib/ledger.js")>()), getProfile: vi.fn(async () => { throw new Error("DynamoDB is down"); }) }));

const { main } = await import("./generate.js");
const job = { sub: "u1", generationId: "g1", connectionId: "c1", projectId: "p1", prompt: "make it blue", model: "auto" } as never;

describe("a task that crashes inside the worker", () => {
  beforeEach(() => {
    getReservation.mockReset();
    settleOrphan.mockReset();
    send.mockReset();
    send.mockResolvedValue(true);
    vi.spyOn(console, "error").mockImplementation(() => undefined);
  });

  it("settles its reservation straight away and tells the user they were refunded", async () => {
    getReservation.mockResolvedValue({ sub: "u1", generationId: "g1", amountMicro: 3_000_000, meteredMicro: 200_000, modelId: "m" });
    settleOrphan.mockResolvedValue({ chargedMicro: 200_000, balanceMicro: 4_800_000, shortfallMicro: 0, alreadySettled: false });
    await main(job);
    expect(settleOrphan).toHaveBeenCalledWith(expect.objectContaining({ generationId: "g1" }), "worker-error");
    expect(send).toHaveBeenCalledWith("c1", expect.objectContaining({ type: "error", code: "INTERNAL", balanceMicro: 4_800_000, message: expect.stringMatching(/rest is refunded/) }));
  });

  it("falls back to the sweeper message when there's nothing to settle or settling fails", async () => {
    getReservation.mockResolvedValue(null);
    await main(job);
    expect(settleOrphan).not.toHaveBeenCalled();
    expect(send).toHaveBeenLastCalledWith("c1", expect.objectContaining({ code: "INTERNAL", message: expect.stringMatching(/within 30 minutes/) }));

    getReservation.mockResolvedValue({ sub: "u1", generationId: "g1", amountMicro: 1, modelId: "m" });
    settleOrphan.mockRejectedValue(new Error("conflict"));
    await main(job);
    expect(send).toHaveBeenLastCalledWith("c1", expect.objectContaining({ code: "INTERNAL", message: expect.stringMatching(/within 30 minutes/) }));
  });
});

import { beforeEach, describe, expect, it, vi } from "vitest";

const saved: Record<string, unknown>[] = [];
let stored: Record<string, unknown> | undefined;
const resume = vi.fn();
const teardown = vi.fn(async () => undefined);

vi.mock("../lib/env.js", () => ({ env: { tableName: "t", stage: "prod" } }));
vi.mock("../lib/db.js", () => ({
  nowIso: () => "2026-11-04T10:00:00.000Z",
  ddb: {
    send: async (cmd: { constructor: { name: string }; input: Record<string, any> }) => {
      if (cmd.constructor.name === "PutCommand") saved.push(cmd.input.Item);
      if (cmd.constructor.name === "GetCommand") return { Item: cmd.input.ProjectionExpression ? {} : stored };
      return {};
    },
  },
}));
vi.mock("../../eval/harness.js", () => ({
  Harness: class {
    resume = resume;
    teardown = teardown;
  },
}));
vi.mock("../lib/notify.js", () => ({ notifyStaff: async () => undefined }));

const run = () => ({
  runId: "2026-10-29T17:14:10.229Z#bqtd36",
  trigger: "deploy",
  suite: "quick",
  status: "running",
  remaining: ["a", "b"],
  retry: [],
  retried: [],
  results: [{ id: "x", passed: true }],
  inflight: "a",
  harness: { email: "success+evalx@simulator.amazonses.com", password: "p", sub: "s", lockOwner: "o" },
  chargedMicro: 0,
  budgetMicro: 1,
  retryFailures: false,
  startedAt: "2026-10-29T17:14:10.229Z",
  updatedAt: "2026-10-29T17:20:00.000Z",
  invocations: 1,
});

beforeEach(() => {
  saved.length = 0;
  resume.mockReset();
  teardown.mockClear();
  stored = run();
});

describe("resuming a regression run", () => {
  it("closes the run when its test account is gone, so later runs aren't blocked", async () => {
    resume.mockRejectedValue(new Error("Incorrect username or password."));
    const { main } = await import("./regression.js");
    const out = (await main({ source: "continue", runId: "2026-10-29T17:14:10.229Z#bqtd36" })) as Record<string, unknown>;
    expect(out.status).toBe("failed");
    const last = saved.at(-1)!;
    expect(last.status).toBe("failed");
    expect(last.harness).toBeUndefined();
    expect(String(last.note)).toMatch(/couldn't resume: Incorrect username or password/);
    expect(last.results).toEqual([{ id: "x", passed: true }]);
    expect(teardown).toHaveBeenCalledOnce();
  });

  it("waits, without closing the run, while another live suite holds the test lock", async () => {
    resume.mockRejectedValue(new Error("Another live test suite holds the test-account lock on t; try again later."));
    const { main } = await import("./regression.js");
    const out = (await main({ source: "continue", runId: "2026-10-29T17:14:10.229Z#bqtd36" })) as Record<string, unknown>;
    expect(out.status).toBe("waiting");
    expect(saved.at(-1)!.status).toBe("running");
    expect(saved.at(-1)!.harness).toBeDefined();
    expect(teardown).not.toHaveBeenCalled();
  });
});

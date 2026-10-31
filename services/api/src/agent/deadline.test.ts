/**
 * C4 regression tests: an agent task must always end, verify, save and settle before the worker
 * Lambda is stopped (audit 2026-10-23: worker timeout 600 s < heavy deadline 1,080 s, killed
 * tasks billed $0).
 */
import type { ConverseCommandOutput } from "@aws-sdk/client-bedrock-runtime";
import {
  AGENT_DEADLINE_MS,
  AGENT_FINISH_RESERVE_MS,
  getModel,
  hardDeadline,
  MIN_OUTPUT_TOKENS_PER_SEC,
  MIN_TURN_OUTPUT_TOKENS,
  outputTokensForTime,
  WORKER_TIMEOUT_SECONDS,
} from "@codaq/core";
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { runAgentLoop, type LoopDeps } from "./loop.js";
import { clampTimeoutSec, runTool, type ToolContext } from "./tools.js";

const sonnet = getModel("claude-sonnet-4-6");

function ctx(over: Partial<ToolContext> = {}): ToolContext {
  return {
    files: {},
    workspace: async () => {
      throw new Error("no workspace");
    },
    browser: async () => {
      throw new Error("no browser");
    },
    changed: new Set(),
    deleted: new Set(),
    read: new Set(),
    evidence: { seq: 0, lastChange: -1, lastExec: -1, lastBrowserOk: -1, commands: [], servers: [], http: [] },
    log: () => undefined,
    ...over,
  };
}

const reply = (stopReason: "tool_use" | "end_turn", content: unknown[]): ConverseCommandOutput =>
  ({ output: { message: { role: "assistant", content } }, stopReason, usage: { inputTokens: 100, outputTokens: 50, totalTokens: 150 }, metrics: { latencyMs: 1 }, $metadata: {} }) as never;

function deps(over: Partial<LoopDeps> & Pick<LoopDeps, "converse" | "ctx">): LoopDeps {
  return { models: [sonnet], verify: async () => ({ ok: true, failures: [], report: {} }), onEvent: () => undefined, isCancelled: async () => false, budgetMicro: () => 50_000_000, deadline: Date.now() + 60 * 60_000, ...over };
}

describe("time limits fit inside the worker Lambda", () => {
  it("every deadline plus the finishing reserve is shorter than the worker timeout", () => {
    for (const [complexity, ms] of Object.entries(AGENT_DEADLINE_MS)) {
      expect(ms + AGENT_FINISH_RESERVE_MS, complexity).toBeLessThan(WORKER_TIMEOUT_SECONDS * 1000);
    }
  });

  it("the worker Lambda's timeout in infra is the one in @codaq/core", () => {
    const infra = readFileSync(new URL("../../../../infra/lib/constructs/platform-api.ts", import.meta.url), "utf8");
    expect(infra).toMatch(/fn\("Worker",[^\n]*timeout: Duration\.seconds\(WORKER_TIMEOUT_SECONDS\)/);
    expect(WORKER_TIMEOUT_SECONDS).toBeLessThanOrEqual(900); // Lambda's maximum
  });

  it("the hard deadline keeps the finishing reserve free", () => {
    expect(hardDeadline(1_000, 900_000)).toBe(1_000 + 900_000 - AGENT_FINISH_RESERVE_MS);
    expect(outputTokensForTime(60_000)).toBe(60 * MIN_OUTPUT_TOKENS_PER_SEC);
  });
});

describe("verify at the soft deadline (phased build)", () => {
  const changed = () => ctx({ files: { "src/App.jsx": "x" }, changed: new Set(["src/App.jsx"]) });
  const never: LoopDeps["converse"] = async () => {
    throw new Error("no model call expected");
  };
  it("finishes when the checks pass on what was built", async () => {
    let verified = 0;
    const r = await runAgentLoop({ system: "s", history: [], userText: "u" }, deps({ converse: never, ctx: changed(), deadline: Date.now() - 1, hardDeadline: Date.now() + 400_000, verifyAtDeadline: true, verify: async () => (verified++, { ok: true, failures: [], report: {} }) }));
    expect(verified).toBe(1);
    expect(r.stopped).toBeUndefined();
    expect(r.verification?.ok).toBe(true);
  });
  it("stops for time with the failures when the checks don't pass, and not without the option or changes", async () => {
    const failing = async () => ({ ok: false, failures: ["the category filter doesn't work"], report: {} });
    const r = await runAgentLoop({ system: "s", history: [], userText: "u" }, deps({ converse: never, ctx: changed(), deadline: Date.now() - 1, hardDeadline: Date.now() + 400_000, verifyAtDeadline: true, verify: failing }));
    expect(r.stopped).toBe("time");
    expect(r.verification?.failures).toEqual(["the category filter doesn't work"]);
    let verified = 0;
    const off = await runAgentLoop({ system: "s", history: [], userText: "u" }, deps({ converse: never, ctx: changed(), deadline: Date.now() - 1, hardDeadline: Date.now() + 400_000, verify: async () => (verified++, { ok: true, failures: [], report: {} }) }));
    const none = await runAgentLoop({ system: "s", history: [], userText: "u" }, deps({ converse: never, ctx: ctx(), deadline: Date.now() - 1, hardDeadline: Date.now() + 400_000, verifyAtDeadline: true, verify: async () => (verified++, { ok: true, failures: [], report: {} }) }));
    expect([off.stopped, none.stopped, verified]).toEqual(["time", "time", 0]);
  });
});

describe("agent loop respects the hard deadline", () => {
  it("sizes each model call so it can finish before the hard deadline", async () => {
    const asked: number[] = [];
    const converse: LoopDeps["converse"] = async (_m, input) => {
      asked.push(input.inferenceConfig!.maxTokens!);
      return reply("end_turn", [{ text: "<summary>done</summary>" }]);
    };
    await runAgentLoop({ system: "s", history: [], userText: "u" }, deps({ converse, ctx: ctx(), hardDeadline: Date.now() + 100_000 }));
    expect(asked[0]).toBeLessThanOrEqual(outputTokensForTime(100_000));
    expect(asked[0]).toBeGreaterThan(MIN_TURN_OUTPUT_TOKENS);
  });

  it("gives every model call an abort signal, and a call cut off by it ends the task as out of time", async () => {
    let signal: AbortSignal | undefined;
    const converse: LoopDeps["converse"] = async (_m, _i, s) => {
      signal = s;
      throw Object.assign(new Error("The operation was aborted due to timeout"), { name: "TimeoutError" });
    };
    const r = await runAgentLoop({ system: "s", history: [], userText: "u" }, deps({ converse, ctx: ctx(), hardDeadline: Date.now() + 120_000 }));
    expect(signal).toBeInstanceOf(AbortSignal);
    expect(r.stopped).toBe("time");
  });

  it("refuses tool calls once the hard deadline has passed, and stops instead of starting another turn", async () => {
    let now = Date.now();
    const spy = vi.spyOn(Date, "now").mockImplementation(() => now);
    try {
      const hard = now + 60_000;
      let calls = 0;
      const converse: LoopDeps["converse"] = async () => {
        calls++;
        now = hard + 1; // the model call used up the remaining time
        return reply("tool_use", [{ toolUse: { toolUseId: "t1", name: "list_files", input: {} } }]);
      };
      const events: string[] = [];
      const r = await runAgentLoop({ system: "s", history: [], userText: "u" }, deps({ converse, ctx: ctx(), hardDeadline: hard, deadline: hard + 600_000, onEvent: (e) => void events.push(e.kind) }));
      expect(calls).toBe(1);
      expect(events).not.toContain("tool_start");
      expect(r.stopped).toBe("time");
    } finally {
      spy.mockRestore();
    }
  });

  it("skips repair rounds when there is no time left for them", async () => {
    let now = Date.now();
    const spy = vi.spyOn(Date, "now").mockImplementation(() => now);
    try {
      const hard = now + 60_000;
      const converse: LoopDeps["converse"] = async () => {
        now = hard - 5_000; // less than one turn's worth left after this call
        return reply("end_turn", [{ text: "<summary>done</summary>" }]);
      };
      let verifies = 0;
      const r = await runAgentLoop(
        { system: "s", history: [], userText: "u" },
        deps({ converse, ctx: ctx(), hardDeadline: hard, verify: async () => (verifies++, { ok: false, failures: ["broken"], report: {} }) }),
      );
      expect(verifies).toBe(1);
      expect(r.repairRounds).toBe(0);
      expect(r.stopped).toBe("time");
    } finally {
      spy.mockRestore();
    }
  });
});

describe("workspace commands are clamped to the time left", () => {
  it("clamps run_command's timeout and refuses when there is no time", async () => {
    const seen: number[] = [];
    const ws = { writeFiles: async () => ({ written: 0 }), exec: async (_c: string, o: { timeoutSec: number }) => (seen.push(o.timeoutSec), { exitCode: 0, stdout: "", stderr: "", durationMs: 1, timedOut: false }) };
    const c = ctx({ workspace: async () => ws as never, timeLeftMs: () => 40_000 });
    await runTool("run_command", { command: "npm test", timeoutSec: 300 }, c);
    expect(seen).toEqual([35]);
    const late = ctx({ workspace: async () => ws as never, timeLeftMs: () => 4_000 });
    const r = await runTool("run_command", { command: "npm test" }, late);
    expect(r.ok).toBe(false);
    expect(String(r.result.error)).toMatch(/Out of time/);
    expect(seen).toHaveLength(1);
  });

  it("clampTimeoutSec leaves requests alone when there is plenty of time", () => {
    expect(clampTimeoutSec(ctx({ timeLeftMs: () => 600_000 }), 120)).toBe(120);
    expect(clampTimeoutSec(ctx(), 120)).toBe(120);
  });
});

describe("Stop during a model call (E6)", () => {
  it("reports an aborted call as a user stop when the user asked to stop", async () => {
    let cancelled = false;
    const converse: LoopDeps["converse"] = async () => {
      cancelled = true; // the user pressed Stop while the model was answering
      throw Object.assign(new Error("Request aborted"), { name: "AbortError" });
    };
    const r = await runAgentLoop({ system: "s", history: [], userText: "u" }, deps({ converse, ctx: ctx(), isCancelled: async () => cancelled, hardDeadline: Date.now() + 600_000 }));
    expect(r.stopped).toBe("user");
  });

  it("stops before running further tools once the user has stopped", async () => {
    let cancelled = false;
    const ran: string[] = [];
    const converse: LoopDeps["converse"] = async () => {
      cancelled = true;
      return reply("tool_use", [{ toolUse: { toolUseId: "t1", name: "list_files", input: {} } }]);
    };
    const r = await runAgentLoop(
      { system: "s", history: [], userText: "u" },
      deps({ converse, ctx: ctx(), isCancelled: async () => cancelled, onEvent: (e) => void (e.kind === "tool_start" && ran.push(e.tool ?? "")) }),
    );
    expect(ran).toEqual([]);
    expect(r.stopped).toBe("user");
  });
});

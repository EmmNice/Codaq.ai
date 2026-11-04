// The security-fix part of the agent loop: free rounds, at most 5, stops on unchanged findings,
// never charges the customer, and ordinary repairs still come first.
import type { ContentBlock, ConverseCommandOutput } from "@aws-sdk/client-bedrock-runtime";
import { getModel } from "@codaq/core";
import { describe, expect, it } from "vitest";
import { MAX_SECURITY_ROUNDS, runAgentLoop, securityFixText, type LoopDeps, type Verification } from "./loop.js";
import type { ToolContext } from "./tools.js";

function model(texts: string[]) {
  let i = 0;
  const sent: string[] = [];
  const converse: LoopDeps["converse"] = async (_m, input) => {
    const last = (input.messages ?? []).at(-1)?.content?.map((b) => ("text" in b ? b.text : "")).join("") ?? "";
    sent.push(last);
    const content: ContentBlock[] = [{ text: texts[i++] ?? "<summary>done</summary>" }];
    return { output: { message: { role: "assistant", content } }, stopReason: "end_turn", usage: { inputTokens: 2000, outputTokens: 400, totalTokens: 2400 }, metrics: { latencyMs: 1 }, $metadata: {} } as ConverseCommandOutput;
  };
  return { converse, sent };
}
const ctx = (): ToolContext => ({
  files: {},
  workspace: async () => {
    throw new Error("none");
  },
  browser: async () => {
    throw new Error("none");
  },
  changed: new Set(),
  deleted: new Set(),
  read: new Set(),
  evidence: { seq: 0, lastChange: -1, lastExec: -1, lastBrowserOk: -1, commands: [], servers: [], http: [] },
  log: () => undefined,
});
const base = (over: Partial<LoopDeps> & Pick<LoopDeps, "converse" | "verify">): LoopDeps => ({
  models: [getModel("claude-sonnet-4-6")],
  ctx: ctx(),
  onEvent: () => undefined,
  isCancelled: async () => false,
  budgetMicro: () => 5_000_000,
  deadline: Date.now() + 60_000,
  ...over,
});
const sec = (...fps: string[]): Verification => ({ ok: true, failures: [], report: {}, security: { failures: fps.map((f) => `security [high] ${f}`), fingerprints: fps } });
const clean: Verification = { ok: true, failures: [], report: {} };

describe("security fix rounds", () => {
  it("fixes, rescans and stops when clean; the fix rounds cost the customer nothing", async () => {
    const results = [sec("a", "b"), sec("b"), clean];
    const { converse, sent } = model(["<summary>built</summary>", "<summary>fixed a</summary>", "<summary>fixed b</summary>"]);
    const r = await runAgentLoop({ system: "s", history: [], userText: "build" }, base({ converse, verify: async () => results.shift()! }));
    expect(r.securityRounds).toBe(2);
    expect(r.securityStop).toBeUndefined();
    expect(sent[1]).toMatch(/security gate found problems/);
    expect(sent[1]).toMatch(/Do NOT delete or weaken checks/);
    // Only the first (build) call is charged; both fix calls are free but their cost is tracked.
    expect(r.calls.filter((c) => c.securityFix)).toHaveLength(2);
    expect(r.calls.filter((c) => c.securityFix).every((c) => c.chargeMicro === 0)).toBe(true);
    expect(r.chargeMicro).toBe(r.calls[0]!.chargeMicro);
    expect(r.securityFix.rawMicro).toBeGreaterThan(0);
    expect(r.rawMicro).toBe(r.calls[0]!.rawMicro);
  });
  it("stops when the same findings come back unchanged", async () => {
    const { converse } = model([]);
    const r = await runAgentLoop({ system: "s", history: [], userText: "build" }, base({ converse, verify: async () => sec("same") }));
    expect(r.securityRounds).toBe(1);
    expect(r.securityStop).toBe("unchanged");
    expect(r.stopDetail).toMatch(/same security findings/);
  });
  it(`never runs more than ${MAX_SECURITY_ROUNDS} rounds`, async () => {
    let n = 0;
    const { converse } = model([]);
    const r = await runAgentLoop({ system: "s", history: [], userText: "build" }, base({ converse, verify: async () => sec(`f${n++}`) }));
    expect(r.securityRounds).toBe(MAX_SECURITY_ROUNDS);
    expect(r.securityStop).toBe("limit");
  });
  it("ordinary repairs (build/runtime) go first and are charged as usual", async () => {
    const results: Verification[] = [{ ok: false, failures: ["build error"], report: {}, security: sec("x").security }, sec("x"), clean];
    const { converse, sent } = model([]);
    const r = await runAgentLoop({ system: "s", history: [], userText: "build" }, base({ converse, verify: async () => results.shift()! }));
    expect(r.repairRounds).toBe(1);
    expect(r.securityRounds).toBe(1);
    expect(sent[1]).toMatch(/automatic check after your changes found problems/);
    expect(sent[2]).toMatch(/security gate/);
    expect(r.calls[1]!.securityFix).toBeFalsy();
    expect(r.calls[2]!.securityFix).toBe(true);
  });
  it("tells verify when it runs after a security round", async () => {
    const seen: boolean[] = [];
    const results = [sec("a"), clean];
    const { converse } = model([]);
    await runAgentLoop({ system: "s", history: [], userText: "build" }, base({ converse, verify: async (c) => (seen.push(Boolean(c?.afterSecurityRound)), results.shift()!) }));
    expect(seen).toEqual([false, true]);
  });
  it("respects Codaq's budget for free fixes", async () => {
    let n = 0;
    const { converse } = model([]);
    const r = await runAgentLoop({ system: "s", history: [], userText: "build" }, base({ converse, verify: async () => sec(`g${n++}`), securityFixBudgetRawMicro: 1 }));
    expect(r.securityStop).toBe("budget");
    expect(r.calls.filter((c) => c.securityFix)).toHaveLength(0);
  });
  it("a 'Fix with Codaq' task is free from the first call, including a repair the fix needed", async () => {
    const results: Verification[] = [{ ok: false, failures: ["build error"], report: {} }, clean];
    const { converse, sent } = model([]);
    const r = await runAgentLoop(
      { system: "s", history: [], userText: securityFixText(["security [high] a"], 1) },
      base({ converse, verify: async () => results.shift()!, securityOnly: { fingerprints: ["a"] }, budgetMicro: () => 0 }),
    );
    expect(sent[0]).toMatch(/Security round 1 of 5/);
    expect(r.calls).toHaveLength(2);
    expect(r.calls.every((c) => c.securityFix && c.chargeMicro === 0)).toBe(true);
    expect(r.chargeMicro).toBe(0);
    expect(r.securityRounds).toBe(1);
    expect(r.repairRounds).toBe(1);
  });
  it("a 'Fix with Codaq' task stops if the same findings come back", async () => {
    const { converse } = model([]);
    const r = await runAgentLoop({ system: "s", history: [], userText: "fix" }, base({ converse, verify: async () => sec("a"), securityOnly: { fingerprints: ["a"] }, budgetMicro: () => 0 }));
    expect(r.securityStop).toBe("unchanged");
    expect(r.chargeMicro).toBe(0);
  });
});

import type { ConverseCommandOutput } from "@aws-sdk/client-bedrock-runtime";
import { getModel } from "@codaq/core";
import { describe, expect, it } from "vitest";
import { compact, DEEP_COMPACT, DEEP_OUTPUT_TOKENS, runAgentLoop, type LoopDeps } from "./loop.js";
import type { ToolContext } from "./tools.js";
import { DEEP_SWAPS, TOOL_AGENT_SYSTEM_PROMPT, toolAgentSystemPrompt } from "./tool-prompt.js";

describe("deep build: instructions", () => {
  const off = { verifiedFinish: false };

  it("leaves the prompt as it was when the switch is off", () => {
    expect(toolAgentSystemPrompt(off)).toBe(TOOL_AGENT_SYSTEM_PROMPT);
  });

  it("swaps each limiting rule, so none is silently left in", () => {
    const deep = toolAgentSystemPrompt({ ...off, deepBuild: true });
    for (const [from, to] of DEEP_SWAPS) {
      expect(TOOL_AGENT_SYSTEM_PROMPT).toContain(from);
      expect(deep).not.toContain(from);
      expect(deep).toContain(to);
    }
    expect(deep).toContain("## Deep build");
  });
});

describe("deep build: longer memory", () => {
  const history = () =>
    Array.from({ length: 14 }, (_, i) => ({ role: (i % 2 ? "user" : "assistant") as "user" | "assistant", content: [{ toolResult: { toolUseId: `t${i}`, content: [{ text: "x".repeat(20_000) }] } }] })) as never[];

  it("keeps a history that the normal limits would trim", () => {
    const normal = history();
    const deep = history();
    const before = JSON.stringify(deep);
    compact(normal);
    compact(deep, DEEP_COMPACT);
    expect(JSON.stringify(normal)).not.toBe(before);
    expect(JSON.stringify(deep)).toBe(before);
  });
});

describe("deep build: longer answers", () => {
  const maxTokensFor = async (over: Partial<LoopDeps>) => {
    const seen: number[] = [];
    const converse: LoopDeps["converse"] = async (_model, input) => {
      seen.push(input.inferenceConfig!.maxTokens!);
      return { output: { message: { role: "assistant", content: [{ text: "<summary>done</summary>" }] } }, stopReason: "end_turn", usage: { inputTokens: 10, outputTokens: 10, totalTokens: 20 }, $metadata: {} } as ConverseCommandOutput;
    };
    const ctx = { files: {}, changed: new Set(), deleted: new Set(), read: new Set(), evidence: { seq: 0, lastChange: -1, lastExec: -1, lastBrowserOk: -1, commands: [], servers: [], http: [] }, log: () => undefined } as unknown as ToolContext;
    await runAgentLoop(
      { system: "s", history: [], userText: "go" },
      { models: [getModel("claude-sonnet-4-6")], converse, ctx, verify: async () => ({ ok: true, failures: [], report: {} }), onEvent: () => undefined, isCancelled: async () => false, budgetMicro: () => 50_000_000, deadline: Date.now() + 3_600_000, hardDeadline: Date.now() + 3_600_000, ...over },
    );
    return seen[0];
  };

  it("asks for longer answers only for deep builds", async () => {
    expect(await maxTokensFor({})).toBe(16_000);
    expect(await maxTokensFor({ deep: true })).toBe(DEEP_OUTPUT_TOKENS);
  });
});

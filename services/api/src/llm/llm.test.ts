import { afterEach, describe, expect, it, vi } from "vitest";
import { bedrockProvider, fromBedrockBlock, toConverseInput, toModelError } from "./bedrock.js";
import { byokModelProvider, generate, setUsageRecorder, stream, type ModelRequest, type UsageRecord } from "./index.js";

const model = { id: "claude-sonnet-4-6", bedrockModelId: "us.anthropic.claude-sonnet-4-6" };
const ask: ModelRequest = { model, purpose: "test", messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }], maxTokens: 100 };
const reply = { output: { message: { role: "assistant", content: [{ text: "hello" }] } }, stopReason: "end_turn", usage: { inputTokens: 3, outputTokens: 2, cacheReadInputTokens: 1 } };

function capture() {
  const records: UsageRecord[] = [];
  setUsageRecorder((r) => records.push(r));
  return records;
}
afterEach(() => {
  setUsageRecorder();
  vi.unstubAllGlobals();
});

describe("Converse request (same shapes the current callers send)", () => {
  it("plain call with no tools sends nothing extra", () => {
    expect(toConverseInput({ ...ask, system: "S", temperature: 0.3 })).toEqual({
      modelId: model.bedrockModelId,
      system: [{ text: "S" }],
      messages: [{ role: "user", content: [{ text: "hi" }] }],
      inferenceConfig: { maxTokens: 100, temperature: 0.3 },
    } as never);
  });

  it("agent turn: cache points, tools, auto choice and thinking", () => {
    const input = toConverseInput({
      ...ask,
      system: [{ type: "text", text: "S" }, { type: "cache_point" }],
      messages: [{ role: "user", content: [{ type: "text", text: "build" }, { type: "cache_point" }] }],
      tools: [{ name: "read_file", description: "Read", inputSchema: { type: "object" } }],
      toolChoice: "auto",
      thinking: { budgetTokens: 4000 },
    });
    expect(input).toEqual({
      modelId: model.bedrockModelId,
      system: [{ text: "S" }, { cachePoint: { type: "default" } }],
      messages: [{ role: "user", content: [{ text: "build" }, { cachePoint: { type: "default" } }] }],
      toolConfig: { tools: [{ toolSpec: { name: "read_file", description: "Read", inputSchema: { json: { type: "object" } } } }], toolChoice: { auto: {} } },
      inferenceConfig: { maxTokens: 100 },
      additionalModelRequestFields: { thinking: { type: "enabled", budget_tokens: 4000 } },
    } as never);
  });

  it("forced tool", () => {
    const input = toConverseInput({ ...ask, tools: [], toolChoice: { name: "report" }, temperature: 0 }) as any;
    expect(input.toolConfig.toolChoice).toEqual({ tool: { name: "report" } });
    expect(input.inferenceConfig.temperature).toBe(0);
  });

  it("replays an assistant turn and tool result unchanged", () => {
    const bytes = new Uint8Array([1, 2]);
    const turn = [{ reasoningContent: { reasoningText: { text: "t", signature: "sig" } } }, { reasoningContent: { redactedContent: bytes } }, { text: "x" }, { toolUse: { toolUseId: "1", name: "n", input: { a: 1 } } }, { citationsContent: { content: [] } }];
    const input = toConverseInput({ ...ask, messages: [{ role: "assistant", content: turn.map(fromBedrockBlock) }] }) as any;
    expect(input.messages[0].content).toEqual(turn);
    const result = toConverseInput({ ...ask, messages: [{ role: "user", content: [{ type: "tool_result", toolUseId: "1", status: "error", content: [{ type: "text", text: "no" }, { type: "image", format: "png", bytes }] }] }] }) as any;
    expect(result.messages[0].content).toEqual([{ toolResult: { toolUseId: "1", status: "error", content: [{ text: "no" }, { image: { format: "png", source: { bytes } } }] } }]);
  });
});

describe("generate and stream", () => {
  it("returns a neutral response and records usage", async () => {
    const records = capture();
    const send = vi.fn(async () => reply);
    const res = await generate(ask, bedrockProvider({ send }));
    const usage = { inputTokens: 3, outputTokens: 2, cacheReadTokens: 1, cacheWriteTokens: 0 };
    expect(res).toEqual({ content: [{ type: "text", text: "hello" }], stopReason: "end_turn", usage });
    expect(records).toEqual([{ provider: "bedrock", model: model.id, purpose: "test", ok: true, usage }]);
  });

  it("classifies errors, keeps the provider's error name and records the failure", async () => {
    const records = capture();
    const boom = Object.assign(new Error("slow down"), { name: "ThrottlingException" });
    const send = async () => {
      throw boom;
    };
    await expect(generate(ask, bedrockProvider({ send }))).rejects.toMatchObject({ name: "ThrottlingException", kind: "rate_limited", retryable: true });
    expect(records[0]!.ok).toBe(false);
    expect(toModelError(Object.assign(new Error("Too many tokens per day"), { name: "ThrottlingException" })).kind).toBe("quota_exhausted");
    expect(toModelError(new Error("?")).kind).toBe("unknown");
  });

  it("streams text, stop and usage", async () => {
    const records = capture();
    async function* chunks() {
      yield { contentBlockDelta: { delta: { text: "a" } } };
      yield { messageStop: { stopReason: "max_tokens" } };
      yield { metadata: { usage: { inputTokens: 1, outputTokens: 1 } } };
    }
    const seen = [];
    for await (const ev of await stream(ask, bedrockProvider({ send: async () => ({ stream: chunks() }) }))) seen.push(ev.type);
    expect(seen).toEqual(["text", "stop", "usage"]);
    expect(records).toHaveLength(1);
  });

  it("records a stream the caller stops early", async () => {
    const records = capture();
    async function* chunks() {
      yield { contentBlockDelta: { delta: { text: "a" } } };
      yield { contentBlockDelta: { delta: { text: "b" } } };
    }
    for await (const _ev of await stream(ask, bedrockProvider({ send: async () => ({ stream: chunks() }) }))) break;
    expect(records).toEqual([{ provider: "bedrock", model: model.id, purpose: "test", ok: true }]);
  });
});

describe("customer's own key", () => {
  it("never sends the Codaq model id or thinking, and replays the reply as a stream", async () => {
    const records = capture();
    let body: any;
    vi.stubGlobal("fetch", async (_url: string, init: { body: string }) => {
      body = JSON.parse(init.body);
      return new Response(JSON.stringify({ content: [{ type: "text", text: "yo" }], stop_reason: "end_turn", usage: { input_tokens: 4, output_tokens: 1 } }), { status: 200 });
    });
    const seen = [];
    for await (const ev of await stream({ ...ask, thinking: { budgetTokens: 4000 } }, byokModelProvider({ provider: "anthropic", apiKey: "test-key", model: "their-model" }))) seen.push(ev);
    expect(body.model).toBe("their-model");
    expect(body.thinking).toBeUndefined();
    expect(seen[0]).toEqual({ type: "text", text: "yo" });
    expect(records).toMatchObject([{ provider: "byok", ok: true }]);
  });
});

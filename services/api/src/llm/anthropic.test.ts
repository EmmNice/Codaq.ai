import { afterEach, describe, expect, it } from "vitest";
import { anthropicProvider, toMessagesRequest } from "./anthropic.js";
import { apiModelId, usesAnthropic } from "./config.js";
import { converse, converseStream } from "./converse.js";

const sonnet46 = "us.anthropic.claude-sonnet-4-6";
const sonnet56 = "us.anthropic.claude-sonnet-5-6";
const msg = [{ role: "user" as const, content: [{ type: "text" as const, text: "hi" }] }];
const req = (bedrockModelId: string, extra: object = {}) => ({ model: { id: "m", bedrockModelId }, purpose: "t", messages: msg, maxTokens: 600, ...extra });
const tools = [{ name: "report", description: "r", inputSchema: { type: "object" } }];
const before = process.env.CODAQ_CAPABILITIES;
afterEach(() => void (process.env.CODAQ_CAPABILITIES = before ?? ""));

describe("routing", () => {
  it("only Claude goes direct, and only with the flag", () => {
    process.env.CODAQ_CAPABILITIES = "";
    expect(usesAnthropic(sonnet46)).toBe(false);
    process.env.CODAQ_CAPABILITIES = "anthropicApi";
    expect(usesAnthropic(sonnet46)).toBe(true);
    expect(usesAnthropic("us.amazon.nova-micro-v1:0")).toBe(false);
    expect(apiModelId("us.anthropic.claude-haiku-4-5-20251001-v1:0")).toBe("claude-haiku-4-5-20251001");
    expect(apiModelId("global.anthropic.claude-opus-4-6-v1")).toBe("claude-opus-4-6");
  });
});

describe("request rules", () => {
  it("older models keep temperature, budgets and forced tools", () => {
    const { body } = toMessagesRequest(req(sonnet46, { temperature: 0.2, tools, toolChoice: { name: "report" } }) as never);
    expect(body).toMatchObject({ temperature: 0.2, max_tokens: 600, tool_choice: { type: "tool", name: "report" } });
  });
  it("5.x models get none of them", () => {
    const { body, betas } = toMessagesRequest(req(sonnet56, { temperature: 0.2, tools, toolChoice: { name: "report" }, thinking: { budgetTokens: 8000 }, purpose: "router" }) as never);
    expect(body.temperature).toBeUndefined();
    expect(body.tool_choice).toEqual({ type: "auto" });
    expect(body.output_config).toEqual({ effort: "high" });
    expect(body.thinking.budget_tokens).toBeUndefined();
    expect(body.max_tokens).toBe(2648);
    expect(betas).toHaveLength(1);
  });
  it("cache points become cache_control", () => {
    const { body } = toMessagesRequest(req(sonnet46, { system: [{ type: "text", text: "S" }, { type: "cache_point" }] }) as never);
    expect(body.system).toEqual([{ type: "text", text: "S", cache_control: { type: "ephemeral" } }]);
  });
});

const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "retry-after": "0.001" } });

describe("calls", () => {
  it("answers in Converse shape", async () => {
    process.env.CODAQ_CAPABILITIES = "anthropicApi";
    const provider = anthropicProvider({ apiKey: async () => "k", fetch: (async () => reply({ content: [{ type: "tool_use", id: "1", name: "n", input: {} }], stop_reason: "tool_use", usage: { input_tokens: 5, output_tokens: 2, cache_read_input_tokens: 3 } })) as never });
    const out = await converse({ modelId: sonnet46, messages: [{ role: "user", content: [{ text: "hi" }] }], inferenceConfig: { maxTokens: 10 } }, { purpose: "t", anthropic: provider });
    expect(out.stopReason).toBe("tool_use");
    expect(out.output!.message!.content).toEqual([{ toolUse: { toolUseId: "1", name: "n", input: {} } }]);
    expect(out.usage).toMatchObject({ inputTokens: 5, outputTokens: 2, cacheReadInputTokens: 3 });
  });
  it("retries overload once, then names the error as Bedrock would", async () => {
    let calls = 0;
    const provider = anthropicProvider({ apiKey: async () => "k", fetch: (async () => (calls++, reply({ error: { message: "busy" } }, 529))) as never });
    await expect(provider.generate(req(sonnet46) as never)).rejects.toMatchObject({ name: "ServiceUnavailableException", kind: "overloaded" });
    expect(calls).toBe(2);
  });
  it("streams", async () => {
    process.env.CODAQ_CAPABILITIES = "anthropicApi";
    const lines = [{ type: "message_start", message: { usage: { input_tokens: 4 } } }, { type: "content_block_delta", delta: { type: "text_delta", text: "yo" } }, { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 7 } }, { type: "message_stop" }];
    const provider = anthropicProvider({ apiKey: async () => "k", fetch: (async () => new Response(lines.map((l) => `data: ${JSON.stringify(l)}\n\n`).join(""))) as never });
    const seen: any[] = [];
    const res = await converseStream({ modelId: sonnet46, messages: [{ role: "user", content: [{ text: "hi" }] }] }, { purpose: "t", anthropic: provider });
    for await (const ev of res.stream!) seen.push(ev);
    expect(seen[0].contentBlockDelta.delta.text).toBe("yo");
    expect(seen.at(-1).metadata.usage).toMatchObject({ inputTokens: 4, outputTokens: 7 });
  });
});

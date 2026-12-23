/**
 * The call sites' entry point. They describe a request in Converse shape; where it goes is decided
 * here. With Anthropic off, the request reaches Bedrock exactly as written.
 */
import { ConverseCommand, ConverseStreamCommand, type ConverseCommandInput, type ConverseCommandOutput, type ConverseStreamCommandInput, type ConverseStreamOutput } from "@aws-sdk/client-bedrock-runtime";
import { bedrock } from "../lib/bedrock.js";
import { anthropicProvider } from "./anthropic.js";
import { usesAnthropic } from "./config.js";
import type { Block, ModelRequest, Provider, StopReason, ToolResultContent, Usage } from "./types.js";

export interface CallOptions {
  /** What the call is for; recorded with its tokens. */
  purpose: string;
  signal?: AbortSignal;
  /** Tests pass their own. */
  anthropic?: Provider;
}

export function fromConverseInput(input: ConverseCommandInput, options: CallOptions): ModelRequest {
  const i = input as any;
  const block = (b: any): Block => {
    if (typeof b.text === "string") return { type: "text", text: b.text };
    if (b.image) return { type: "image", format: b.image.format, bytes: b.image.source.bytes };
    if (b.cachePoint) return { type: "cache_point" };
    if (b.toolUse) return { type: "tool_use", id: b.toolUse.toolUseId, name: b.toolUse.name, input: b.toolUse.input };
    if (b.toolResult) return { type: "tool_result", toolUseId: b.toolResult.toolUseId, status: b.toolResult.status, content: (b.toolResult.content ?? []).map((c: any) => (c.json !== undefined ? { type: "json", json: c.json } : block(c)) as ToolResultContent) };
    const reasoning = b.reasoningContent;
    if (reasoning?.reasoningText) return { type: "thinking", text: reasoning.reasoningText.text ?? "", signature: reasoning.reasoningText.signature };
    if (reasoning?.redactedContent) return { type: "redacted_thinking", data: reasoning.redactedContent };
    return { type: "opaque", raw: b };
  };
  const choice = i.toolConfig?.toolChoice;
  const budget = i.additionalModelRequestFields?.thinking?.budget_tokens;
  return {
    model: { id: i.modelId, bedrockModelId: i.modelId },
    purpose: options.purpose,
    signal: options.signal,
    system: i.system?.map((s: any) => (s.cachePoint ? { type: "cache_point" } : { type: "text", text: s.text })),
    messages: (i.messages ?? []).map((m: any) => ({ role: m.role, content: (m.content ?? []).map(block) })),
    ...(i.toolConfig ? { tools: i.toolConfig.tools.map((t: any) => ({ name: t.toolSpec.name, description: t.toolSpec.description ?? "", inputSchema: t.toolSpec.inputSchema.json })) } : {}),
    ...(choice ? { toolChoice: choice.tool ? { name: choice.tool.name } : "auto" } : {}),
    maxTokens: i.inferenceConfig?.maxTokens ?? 4_096,
    temperature: i.inferenceConfig?.temperature,
    ...(budget ? { thinking: { budgetTokens: budget } } : {}),
  };
}

function toConverseBlock(b: Block): unknown {
  if (b.type === "text") return { text: b.text };
  if (b.type === "tool_use") return { toolUse: { toolUseId: b.id, name: b.name, input: b.input } };
  if (b.type === "thinking") return { reasoningContent: { reasoningText: { text: b.text, signature: b.signature } } };
  if (b.type === "redacted_thinking") return { reasoningContent: { redactedContent: b.data } };
  return b.type === "opaque" ? b.raw : b;
}

const stopReason = (s: StopReason) => (s === "refusal" || s === "filtered" ? "content_filtered" : s === "context_exceeded" ? "model_context_window_exceeded" : s === "other" ? "end_turn" : s);
const usageOut = (u: Usage) => ({ inputTokens: u.inputTokens, outputTokens: u.outputTokens, totalTokens: u.inputTokens + u.outputTokens, cacheReadInputTokens: u.cacheReadTokens, cacheWriteInputTokens: u.cacheWriteTokens });

function note(provider: string, model: string | undefined, purpose: string, usage: any): void {
  try {
    console.log(JSON.stringify({ event: "MODEL_USAGE", provider, model, purpose, ...(usage ? { usage } : {}) }));
  } catch {
    // Recording never fails a call.
  }
  // Bedrock usage is in CloudWatch already; direct calls are only visible if we count them.
  if (provider !== "anthropic" || !usage) return;
  const key = (model ?? "").replace(/[^\w-]/g, "_").slice(0, 60);
  void import("../lib/ledger.js").then((l) => l.addStats({ [`api_${key}_in`]: usage.inputTokens + (usage.cacheReadInputTokens ?? 0) + (usage.cacheWriteInputTokens ?? 0), [`api_${key}_out`]: usage.outputTokens, [`api_${key}_calls`]: 1 })).catch(() => undefined);
}

let standard: Provider | undefined;
const direct = (options: CallOptions) => options.anthropic ?? (standard ??= anthropicProvider());

export async function converse(input: ConverseCommandInput, options: CallOptions): Promise<ConverseCommandOutput> {
  if (!usesAnthropic(input.modelId)) {
    const command = new ConverseCommand(input);
    const out = (await (options.signal ? bedrock.send(command, { abortSignal: options.signal }) : bedrock.send(command))) as ConverseCommandOutput;
    note("bedrock", input.modelId, options.purpose, out.usage);
    return out;
  }
  const res = await direct(options).generate(fromConverseInput(input, options));
  const usage = res.usage ? usageOut(res.usage) : undefined;
  note("anthropic", input.modelId, options.purpose, usage);
  return { output: { message: { role: "assistant", content: res.content.map(toConverseBlock) } }, stopReason: stopReason(res.stopReason), usage, metrics: { latencyMs: 0 }, $metadata: {} } as unknown as ConverseCommandOutput;
}

export async function converseStream(input: ConverseStreamCommandInput, options: CallOptions): Promise<{ stream?: AsyncIterable<ConverseStreamOutput> }> {
  if (!usesAnthropic(input.modelId)) {
    const command = new ConverseStreamCommand(input);
    const out = await (options.signal ? bedrock.send(command, { abortSignal: options.signal }) : bedrock.send(command));
    note("bedrock", input.modelId, options.purpose, undefined);
    return out;
  }
  const source = await direct(options).stream(fromConverseInput(input as ConverseCommandInput, options));
  return {
    stream: (async function* () {
      for await (const ev of source) {
        if (ev.type === "text") yield { contentBlockDelta: { contentBlockIndex: 0, delta: { text: ev.text } } };
        else if (ev.type === "stop") yield { messageStop: { stopReason: stopReason(ev.stopReason) } };
        else {
          note("anthropic", input.modelId, options.purpose, usageOut(ev.usage));
          yield { metadata: { usage: usageOut(ev.usage), metrics: { latencyMs: 0 } } };
        }
      }
    })() as AsyncIterable<ConverseStreamOutput>,
  };
}

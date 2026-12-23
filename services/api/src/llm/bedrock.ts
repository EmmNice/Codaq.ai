import { ConverseCommand, ConverseStreamCommand, type ConverseCommandInput } from "@aws-sdk/client-bedrock-runtime";
import { bedrock, isDailyQuotaError } from "../lib/bedrock.js";
import { ModelError, type ModelErrorKind } from "./errors.js";
import type { Block, ModelRequest, ModelResponse, Provider, StopReason, StreamEvent, ToolResultContent, Usage } from "./types.js";

/** Just enough of the Bedrock client to send a command (tests pass their own). */
export interface BedrockSender {
  send(command: unknown, options?: { abortSignal?: AbortSignal }): Promise<any>;
}

/** The Converse request for a Codaq request. Only what the caller set is sent. */
export function toConverseInput(r: ModelRequest): ConverseCommandInput {
  const system = typeof r.system === "string" ? [{ text: r.system }] : r.system?.map((s) => (s.type === "text" ? { text: s.text } : { cachePoint: { type: "default" } }));
  const input = {
    modelId: r.model.bedrockModelId,
    ...(system ? { system } : {}),
    messages: r.messages.map((m) => ({ role: m.role, content: m.content.map(toBedrockBlock) })),
    ...(r.tools
      ? {
          toolConfig: {
            tools: r.tools.map((t) => ({ toolSpec: { name: t.name, description: t.description, inputSchema: { json: t.inputSchema } } })),
            ...(r.toolChoice ? { toolChoice: r.toolChoice === "auto" ? { auto: {} } : { tool: { name: r.toolChoice.name } } } : {}),
          },
        }
      : {}),
    inferenceConfig: { maxTokens: r.maxTokens, ...(r.temperature === undefined ? {} : { temperature: r.temperature }) },
    ...(r.thinking ? { additionalModelRequestFields: { thinking: { type: "enabled", budget_tokens: r.thinking.budgetTokens } } } : {}),
  };
  // The SDK's block types are closed unions that can't express pass-through blocks.
  return input as unknown as ConverseCommandInput;
}

function toBedrockBlock(b: Block): unknown {
  switch (b.type) {
    case "text":
      return { text: b.text };
    case "image":
      return { image: { format: b.format, source: { bytes: b.bytes } } };
    case "tool_use":
      return { toolUse: { toolUseId: b.id, name: b.name, input: b.input } };
    case "tool_result":
      return { toolResult: { toolUseId: b.toolUseId, content: b.content.map(toBedrockResult), ...(b.status ? { status: b.status } : {}) } };
    case "thinking":
      return { reasoningContent: { reasoningText: { text: b.text, ...(b.signature === undefined ? {} : { signature: b.signature }) } } };
    case "redacted_thinking":
      return { reasoningContent: { redactedContent: b.data } };
    case "cache_point":
      return { cachePoint: { type: "default" } };
    case "opaque":
      return b.raw;
  }
}

function toBedrockResult(c: ToolResultContent): unknown {
  if (c.type === "text") return { text: c.text };
  if (c.type === "json") return { json: c.json };
  return { image: { format: c.format, source: { bytes: c.bytes } } };
}

export function fromBedrockBlock(raw: any): Block {
  if (typeof raw?.text === "string") return { type: "text", text: raw.text };
  if (raw?.toolUse) return { type: "tool_use", id: raw.toolUse.toolUseId, name: raw.toolUse.name, input: raw.toolUse.input };
  const reasoning = raw?.reasoningContent;
  if (reasoning?.reasoningText) return { type: "thinking", text: reasoning.reasoningText.text ?? "", ...(reasoning.reasoningText.signature === undefined ? {} : { signature: reasoning.reasoningText.signature }) };
  if (reasoning?.redactedContent) return { type: "redacted_thinking", data: reasoning.redactedContent };
  return { type: "opaque", raw };
}

const STOP_REASONS: Record<string, StopReason> = {
  end_turn: "end_turn",
  tool_use: "tool_use",
  max_tokens: "max_tokens",
  stop_sequence: "stop_sequence",
  model_context_window_exceeded: "context_exceeded",
  guardrail_intervened: "filtered",
  content_filtered: "filtered",
};

const toStopReason = (s: string | undefined): StopReason => STOP_REASONS[s ?? ""] ?? "other";

function toUsage(u: any): Usage {
  return { inputTokens: u.inputTokens ?? 0, outputTokens: u.outputTokens ?? 0, cacheReadTokens: u.cacheReadInputTokens ?? 0, cacheWriteTokens: u.cacheWriteInputTokens ?? 0 };
}

const ERROR_KINDS: Record<string, ModelErrorKind> = {
  ThrottlingException: "rate_limited",
  ServiceQuotaExceededException: "quota_exhausted",
  ServiceUnavailableException: "overloaded",
  ModelNotReadyException: "unavailable",
  ResourceNotFoundException: "unavailable",
  AccessDeniedException: "denied",
  ValidationException: "invalid_request",
  ModelTimeoutException: "timeout",
  ModelStreamErrorException: "provider_error",
  InternalServerException: "provider_error",
  AbortError: "aborted",
};

export function toModelError(e: unknown): ModelError {
  if (e instanceof ModelError) return e;
  const kind = isDailyQuotaError(e) ? "quota_exhausted" : ERROR_KINDS[(e as { name?: string })?.name ?? ""] ?? "unknown";
  return new ModelError(kind, e);
}

async function* events(stream: AsyncIterable<any>): AsyncIterable<StreamEvent> {
  try {
    for await (const ev of stream) {
      if (ev.contentBlockDelta?.delta?.text) yield { type: "text", text: ev.contentBlockDelta.delta.text };
      if (ev.messageStop) yield { type: "stop", stopReason: toStopReason(ev.messageStop.stopReason) };
      if (ev.metadata?.usage) yield { type: "usage", usage: toUsage(ev.metadata.usage) };
    }
  } catch (e) {
    throw toModelError(e);
  }
}

export function bedrockProvider(client: BedrockSender = bedrock as unknown as BedrockSender): Provider {
  const send = async (command: unknown, signal?: AbortSignal) => {
    try {
      return await client.send(command, signal ? { abortSignal: signal } : undefined);
    } catch (e) {
      throw toModelError(e);
    }
  };
  return {
    name: "bedrock",
    async generate(r): Promise<ModelResponse> {
      const res = await send(new ConverseCommand(toConverseInput(r)), r.signal);
      return {
        content: (res.output?.message?.content ?? []).map(fromBedrockBlock),
        stopReason: toStopReason(res.stopReason),
        ...(res.usage ? { usage: toUsage(res.usage) } : {}),
      };
    },
    async stream(r) {
      const res = await send(new ConverseStreamCommand(toConverseInput(r)), r.signal);
      return events(res.stream ?? []);
    },
  };
}

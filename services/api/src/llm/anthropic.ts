/**
 * Claude through Anthropic's Messages API (no SDK dependency). Errors carry the same names Bedrock
 * uses, so the existing retry and fallback rules apply unchanged.
 */
import { anthropicApiKey, apiModelId } from "./config.js";
import { ModelError, type ModelErrorKind } from "./errors.js";
import type { Block, ModelRequest, ModelResponse, Provider, StopReason, StreamEvent, ToolResultContent, Usage } from "./types.js";

const URL_MESSAGES = "https://api.anthropic.com/v1/messages";

/** Models that still accept temperature, thinking budgets and forced tool choice. */
const CLASSIC = /^claude-(opus-4-6|sonnet-4-6|haiku-4-5)/;
/** Models that bind thinking blocks to the earlier conversation; our history trimming edits it. */
const BINDS_THINKING = /^claude-(fable-5-2|opus-5-6|sonnet-5-6)/;

const EPHEMERAL = { type: "ephemeral" };

/** Short internal calls with fixed limits. Chat and agent limits are sized to the user's balance, so they are never raised. */
const UTILITY = new Set(["router", "model-access", "security-triage", "recap", "assistant", "support-agent", "feature-test", "design-review", "visual-defects", "logo"]);

export interface AnthropicBody {
  [key: string]: any;
}

export function toMessagesRequest(r: ModelRequest): { body: AnthropicBody; betas: string[] } {
  const model = apiModelId(r.model.bedrockModelId);
  const classic = CLASSIC.test(model);
  const betas: string[] = [];
  const system = blocksWithCache(typeof r.system === "string" ? [{ type: "text", text: r.system }] : (r.system ?? []), (s) => s);
  const forced = typeof r.toolChoice === "object" ? r.toolChoice.name : undefined;
  if (forced && !classic) system.push({ type: "text", text: `Answer by calling the ${forced} tool. Do not reply in plain text.` });

  // Thinking tokens count against max_tokens on newer models, so short calls need headroom.
  const maxTokens = !classic && UTILITY.has(r.purpose) && r.maxTokens <= 2_500 ? r.maxTokens + 2_048 : r.maxTokens;
  const body: AnthropicBody = {
    model,
    max_tokens: maxTokens,
    messages: r.messages.map((m) => ({ role: m.role, content: blocksWithCache(m.content, toApiBlock) })),
    ...(system.length ? { system } : {}),
  };
  if (r.tools?.length) {
    body.tools = r.tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.inputSchema }));
    if (r.toolChoice) body.tool_choice = forced && classic ? { type: "tool", name: forced } : { type: "auto" };
  }
  if (classic) {
    if (r.thinking) body.thinking = { type: "enabled", budget_tokens: r.thinking.budgetTokens };
    else if (r.temperature !== undefined) body.temperature = r.temperature;
  } else {
    body.output_config = { effort: r.thinking ? (r.thinking.budgetTokens >= 8_000 ? "high" : "medium") : "low" };
    if (BINDS_THINKING.test(model)) {
      body.thinking = { type: "adaptive", block_binding: { prefix_mismatch_behavior: "drop_block" } };
      betas.push("thinking-binding-controls-2026-08-01");
    }
  }
  return { body, betas };
}

/** A cache_point marker becomes cache_control on the block before it. */
function blocksWithCache<T extends { type: string }>(blocks: T[], convert: (b: any) => any): any[] {
  const out: any[] = [];
  for (const b of blocks) {
    if (b.type !== "cache_point") out.push(convert(b));
    else if (out.length) out[out.length - 1] = { ...out[out.length - 1], cache_control: EPHEMERAL };
  }
  return out;
}

const image = (b: { format: string; bytes: Uint8Array }) => ({ type: "image", source: { type: "base64", media_type: `image/${b.format}`, data: Buffer.from(b.bytes).toString("base64") } });
const resultContent = (c: ToolResultContent) => (c.type === "image" ? image(c) : { type: "text", text: c.type === "text" ? c.text : JSON.stringify(c.json) });

function toApiBlock(b: Block): unknown {
  switch (b.type) {
    case "text":
      return { type: "text", text: b.text };
    case "image":
      return image(b);
    case "tool_use":
      return { type: "tool_use", id: b.id, name: b.name, input: b.input };
    case "tool_result":
      return { type: "tool_result", tool_use_id: b.toolUseId, content: b.content.map(resultContent), ...(b.status === "error" ? { is_error: true } : {}) };
    case "thinking":
      return { type: "thinking", thinking: b.text, signature: b.signature };
    case "redacted_thinking":
      return { type: "redacted_thinking", data: Buffer.from(b.data).toString("base64") };
    default:
      throw new ModelError("invalid_request", { name: "ValidationException", message: `Block ${b.type} can't be sent to Anthropic` });
  }
}

function fromApiBlock(b: any): Block {
  if (b.type === "text") return { type: "text", text: b.text };
  if (b.type === "tool_use") return { type: "tool_use", id: b.id, name: b.name, input: b.input };
  if (b.type === "thinking") return { type: "thinking", text: b.thinking ?? "", signature: b.signature };
  if (b.type === "redacted_thinking") return { type: "redacted_thinking", data: Buffer.from(b.data, "base64") };
  return { type: "opaque", raw: b };
}

const STOP: Record<string, StopReason> = { end_turn: "end_turn", tool_use: "tool_use", max_tokens: "max_tokens", stop_sequence: "stop_sequence", refusal: "refusal", model_context_window_exceeded: "context_exceeded" };
const toStop = (s: string | undefined): StopReason => STOP[s ?? ""] ?? "other";
const toUsage = (u: any): Usage => ({ inputTokens: u?.input_tokens ?? 0, outputTokens: u?.output_tokens ?? 0, cacheReadTokens: u?.cache_read_input_tokens ?? 0, cacheWriteTokens: u?.cache_creation_input_tokens ?? 0 });

function httpError(status: number, body: any): ModelError {
  const message: string = body?.error?.message ?? `Anthropic API error ${status}`;
  const spendLimit = body?.error?.details?.error_code === "enforced_spend_limit_reached";
  const [kind, name]: [ModelErrorKind, string] = spendLimit
    ? ["quota_exhausted", "ServiceQuotaExceededException"]
    : status === 429
      ? ["rate_limited", "ThrottlingException"]
      : status === 529 || status === 503
        ? ["overloaded", "ServiceUnavailableException"]
        : status === 404
          ? ["unavailable", "ResourceNotFoundException"]
          : status === 401 || status === 402 || status === 403
            ? ["denied", "AccessDeniedException"]
            : status >= 500 || status === 408 || status === 409
              ? ["provider_error", "InternalServerException"]
              : ["invalid_request", "ValidationException"];
  return new ModelError(kind, { name, message });
}

export interface AnthropicOptions {
  fetch?: typeof fetch;
  apiKey?: () => Promise<string>;
  /** Extra attempts for retryable failures (Bedrock's client makes one retry too). */
  retries?: number;
}

export function anthropicProvider(options: AnthropicOptions = {}): Provider {
  const { apiKey = anthropicApiKey, retries = 1 } = options;
  const post = async (r: ModelRequest, streaming: boolean): Promise<Response> => {
    const { body, betas } = toMessagesRequest(r);
    const headers = { "content-type": "application/json", "x-api-key": await apiKey(), "anthropic-version": "2023-06-01", ...(betas.length ? { "anthropic-beta": betas.join(",") } : {}) };
    for (let attempt = 0; ; attempt++) {
      let res: Response;
      let error: ModelError;
      try {
        res = await (options.fetch ?? fetch)(URL_MESSAGES, { method: "POST", headers, body: JSON.stringify(streaming ? { ...body, stream: true } : body), signal: r.signal });
        if (res.ok) return res;
        error = httpError(res.status, await res.json().catch(() => null));
      } catch (e) {
        if ((e as Error).name === "AbortError" || r.signal?.aborted) throw new ModelError("aborted", { name: "AbortError", message: "aborted" });
        error = new ModelError("provider_error", { name: "InternalServerException", message: (e as Error).message });
        res = new Response(null, { status: 500 });
      }
      if (!error.retryable || attempt >= retries) throw error;
      const wait = Number(res.headers.get("retry-after")) * 1000 || 1000 * 2 ** attempt;
      await new Promise((done) => setTimeout(done, Math.min(wait, 20_000)));
    }
  };
  return {
    name: "anthropic",
    async generate(r): Promise<ModelResponse> {
      const json: any = await (await post(r, false)).json();
      return { content: (json.content ?? []).map(fromApiBlock), stopReason: toStop(json.stop_reason), usage: toUsage(json.usage) };
    },
    async stream(r) {
      const res = await post(r, true);
      return sse(res.body!);
    },
  };
}

async function* sse(body: ReadableStream<Uint8Array>): AsyncIterable<StreamEvent> {
  const decoder = new TextDecoder();
  let buffer = "";
  let usage: Usage | undefined;
  let finished = false;
  for await (const chunk of body as unknown as AsyncIterable<Uint8Array>) {
    buffer += decoder.decode(chunk, { stream: true });
    const lines = buffer.split("\n");
    buffer = lines.pop() ?? "";
    for (const line of lines) {
      if (!line.startsWith("data:")) continue;
      const ev = JSON.parse(line.slice(5));
      if (ev.type === "message_start") usage = toUsage(ev.message.usage);
      else if (ev.type === "content_block_delta" && ev.delta.type === "text_delta") yield { type: "text", text: ev.delta.text };
      else if (ev.type === "message_delta") {
        if (usage && ev.usage) usage = { ...usage, outputTokens: ev.usage.output_tokens ?? usage.outputTokens };
        yield { type: "stop", stopReason: toStop(ev.delta.stop_reason) };
      } else if (ev.type === "message_stop") finished = true;
      else if (ev.type === "error") throw httpError(ev.error?.type === "overloaded_error" ? 529 : 500, ev);
    }
  }
  if (usage && finished) yield { type: "usage", usage };
  if (!finished) throw new ModelError("provider_error", { name: "ModelStreamErrorException", message: "The stream ended early" });
}

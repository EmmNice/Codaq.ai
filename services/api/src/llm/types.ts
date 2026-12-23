/**
 * Codaq's own shapes for calling a model. Callers build these and never see a provider's format;
 * each adapter (bedrock.ts, byok.ts) translates them.
 */

export interface ModelRef {
  /** Codaq model id, e.g. "claude-sonnet-4-6". Used for usage records. */
  id: string;
  /** Id the Bedrock adapter calls. */
  bedrockModelId: string;
}

export interface ImageBlock {
  type: "image";
  format: "png" | "jpeg" | "gif" | "webp";
  bytes: Uint8Array;
}

export type ToolResultContent = { type: "text"; text: string } | { type: "json"; json: unknown } | ImageBlock;

export type Block =
  | { type: "text"; text: string }
  | ImageBlock
  | { type: "tool_use"; id: string; name: string; input: unknown }
  | { type: "tool_result"; toolUseId: string; content: ToolResultContent[]; status?: "success" | "error" }
  /** Model reasoning. The signature must travel back unchanged on the next turn. */
  | { type: "thinking"; text: string; signature?: string }
  | { type: "redacted_thinking"; data: Uint8Array }
  /** Everything before this marker may be cached by the provider. */
  | { type: "cache_point" }
  /** A block this layer doesn't model, kept as the provider sent it so nothing is lost on replay. */
  | { type: "opaque"; raw: unknown };

export interface Message {
  role: "user" | "assistant";
  content: Block[];
}

export interface ToolDefinition {
  name: string;
  description: string;
  /** JSON Schema for the tool's arguments. */
  inputSchema: unknown;
}

export interface ModelRequest {
  model: ModelRef;
  /** What the call is for ("agent", "router", "recap"…). Every usage record carries it. */
  purpose: string;
  system?: string | Array<{ type: "text"; text: string } | { type: "cache_point" }>;
  messages: Message[];
  tools?: ToolDefinition[];
  /** "auto" lets the model choose; { name } forces one tool. */
  toolChoice?: "auto" | { name: string };
  maxTokens: number;
  temperature?: number;
  thinking?: { budgetTokens: number };
  signal?: AbortSignal;
}

export type StopReason = "end_turn" | "tool_use" | "max_tokens" | "stop_sequence" | "refusal" | "context_exceeded" | "filtered" | "other";

export interface Usage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
}

export interface ModelResponse {
  content: Block[];
  stopReason: StopReason;
  /** Absent when the provider reported none. */
  usage?: Usage;
}

export type StreamEvent = { type: "text"; text: string } | { type: "stop"; stopReason: StopReason } | { type: "usage"; usage: Usage };

export interface Provider {
  readonly name: string;
  generate(request: ModelRequest): Promise<ModelResponse>;
  /** Rejects if the model can't be reached; failures after that surface while iterating. */
  stream(request: ModelRequest): Promise<AsyncIterable<StreamEvent>>;
}

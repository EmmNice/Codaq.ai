import { byokConverse } from "../lib/byok-providers.js";
import { fromBedrockBlock, toConverseInput } from "./bedrock.js";
import type { ModelResponse, Provider, StopReason, StreamEvent } from "./types.js";

type Creds = { provider: Parameters<typeof byokConverse>[0]; apiKey: string; model: Parameters<typeof byokConverse>[2] };

/**
 * A customer's own provider key. Reuses the existing translator, which speaks the Converse shape.
 * Errors stay ByokError: callers show the customer what to fix from its code.
 */
export function byokModelProvider(creds: Creds): Provider {
  const call = async (r: Parameters<Provider["generate"]>[0]) => {
    const { modelId: _modelId, additionalModelRequestFields: _thinking, ...input } = toConverseInput(r);
    void _modelId;
    void _thinking;
    return byokConverse(creds.provider, creds.apiKey, creds.model, input, r.signal);
  };
  const stop = (s: string | undefined): StopReason => (s === "tool_use" || s === "max_tokens" || s === "end_turn" ? s : "other");
  const usage = (u: { inputTokens?: number; outputTokens?: number }) => ({ inputTokens: u.inputTokens ?? 0, outputTokens: u.outputTokens ?? 0, cacheReadTokens: 0, cacheWriteTokens: 0 });
  return {
    name: "byok",
    async generate(r): Promise<ModelResponse> {
      const res = await call(r);
      return {
        content: (res.output?.message?.content ?? []).map(fromBedrockBlock),
        stopReason: stop(res.stopReason),
        ...(res.usage ? { usage: usage(res.usage) } : {}),
      };
    },
    /** The customer's provider is called without streaming; the reply is replayed as one chunk. */
    async stream(r) {
      const res = await this.generate(r);
      const text = res.content.map((c) => (c.type === "text" ? c.text : "")).join("");
      return (async function* (): AsyncIterable<StreamEvent> {
        if (text) yield { type: "text", text };
        yield { type: "stop", stopReason: res.stopReason };
        if (res.usage) yield { type: "usage", usage: res.usage };
      })();
    },
  };
}

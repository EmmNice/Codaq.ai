/**
 * Server only: the service behind each Codaq model and its real price per million tokens
 * (input, output). Imported by the API (lib/env.ts) and by build-time pages; never by client code.
 * Importing it fills these fields into MODELS.
 */
import { MODELS, type ModelId, type ModelPricing } from "./models.js";
import { ratePerMillion } from "./money.js";

const m = (usdPerMInput: number, usdPerMOutput: number, cacheRead?: number): ModelPricing => ({
  input: ratePerMillion(usdPerMInput),
  output: ratePerMillion(usdPerMOutput),
  ...(cacheRead === undefined ? {} : { cacheRead: ratePerMillion(cacheRead) }),
});

export const MODEL_ENDPOINTS: Record<ModelId, { bedrockModelId: string; pricing: ModelPricing }> = {
  "claude-opus-4-6": { bedrockModelId: "us.anthropic.claude-opus-4-6-v1", pricing: m(5.5, 27.5) },
  "claude-sonnet-4-6": { bedrockModelId: "us.anthropic.claude-sonnet-4-6", pricing: m(3.3, 16.5) },
  "claude-haiku-4-5": { bedrockModelId: "us.anthropic.claude-haiku-4-5-20251001-v1:0", pricing: m(1.1, 5.5) },
  "llama-4-maverick": { bedrockModelId: "us.meta.llama4-maverick-17b-instruct-v1:0", pricing: m(0.24, 0.97) },
  "nova-pro": { bedrockModelId: "us.amazon.nova-pro-v1:0", pricing: m(0.8, 3.2) },
  "gpt-oss-120b": { bedrockModelId: "openai.gpt-oss-120b-1:0", pricing: m(0.15, 0.6) },
  "claude-opus-5-6": { bedrockModelId: "us.anthropic.claude-opus-5-6", pricing: m(4.4, 22, 0.22) },
  "claude-sonnet-5-6": { bedrockModelId: "us.anthropic.claude-sonnet-5-6", pricing: m(2.2, 11, 0.11) },
  "claude-opus-5-5": { bedrockModelId: "us.anthropic.claude-opus-5-5", pricing: m(4.4, 22, 0.22) },
  "claude-sonnet-5-5": { bedrockModelId: "us.anthropic.claude-sonnet-5-5", pricing: m(2.2, 11, 0.11) },
  "claude-fable-5-2": { bedrockModelId: "us.anthropic.claude-fable-5-2", pricing: m(8.8, 44, 0.22) },
  "claude-fable-5-1": { bedrockModelId: "us.anthropic.claude-fable-5-1", pricing: m(11, 55) },
  "claude-opus-4-8": { bedrockModelId: "us.anthropic.claude-opus-4-8", pricing: m(5.5, 27.5) },
  "claude-opus-4-7": { bedrockModelId: "us.anthropic.claude-opus-4-7", pricing: m(5.5, 27.5) },
  "claude-opus-5": { bedrockModelId: "us.anthropic.claude-opus-5", pricing: m(5.5, 27.5) },
  "claude-sonnet-5": { bedrockModelId: "us.anthropic.claude-sonnet-5", pricing: m(2.2, 11) },
  "claude-haiku-5-5": { bedrockModelId: "us.anthropic.claude-haiku-5-5", pricing: m(0.11, 0.55) },
  "claude-fable-5": { bedrockModelId: "us.anthropic.claude-fable-5", pricing: m(11, 55) },
  "gpt-6-1-sol": { bedrockModelId: "us.openai.gpt-6.1-sol", pricing: m(2.2, 11) },
  "gpt-6-astra": { bedrockModelId: "us.openai.gpt-6-astra", pricing: m(11, 55) },
  "gpt-6-luna": { bedrockModelId: "us.openai.gpt-6-luna", pricing: m(0.11, 0.55) },
  "nova-micro": { bedrockModelId: "us.amazon.nova-micro-v1:0", pricing: m(0.035, 0.14) },
};

/** Anthropic's own list prices (no Bedrock regional uplift), used when Claude is called directly. */
export const DIRECT_PRICING: Partial<Record<ModelId, ModelPricing>> = {
  "claude-fable-5-2": m(8, 40, 0.2),
  "claude-fable-5-1": m(10, 50, 0.25),
  "claude-fable-5": m(10, 50),
  "claude-opus-5-6": m(4, 20, 0.2),
  "claude-opus-5-5": m(4, 20, 0.2),
  "claude-opus-5": m(5, 25),
  "claude-opus-4-8": m(5, 25),
  "claude-opus-4-7": m(5, 25),
  "claude-opus-4-6": m(5, 25),
  "claude-sonnet-5-6": m(2, 10, 0.1),
  "claude-sonnet-5-5": m(2, 10, 0.1),
  "claude-sonnet-5": m(2, 10),
  "claude-sonnet-4-6": m(3, 15),
  "claude-haiku-5-5": { ...m(0.1, 0.5), long: { above: 100_000, ...m(0.5, 2.5) } },
  "claude-haiku-4-5": m(1, 5),
};

// Read at import, like the rest of the stage's capability list. Absent in browsers and site builds.
const stage = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env;
const direct = (stage?.CODAQ_CAPABILITIES ?? "").split(",").includes("anthropicApi");

for (const [id, e] of Object.entries(MODEL_ENDPOINTS)) {
  Object.assign(MODELS[id as ModelId], e, direct && DIRECT_PRICING[id as ModelId] ? { pricing: DIRECT_PRICING[id as ModelId] } : {});
}

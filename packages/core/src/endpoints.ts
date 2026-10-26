/**
 * Server only: the service behind each Codaq model and its real price per million tokens
 * (input, output). Imported by the API (lib/env.ts) and by build-time pages; never by client code.
 * Importing it fills these fields into MODELS.
 */
import { MODELS, type ModelId, type ModelPricing } from "./models.js";
import { ratePerMillion } from "./money.js";

const m = (usdPerMInput: number, usdPerMOutput: number): ModelPricing => ({ input: ratePerMillion(usdPerMInput), output: ratePerMillion(usdPerMOutput) });

export const MODEL_ENDPOINTS: Record<ModelId, { bedrockModelId: string; pricing: ModelPricing }> = {
  "claude-opus-4-6": { bedrockModelId: "us.anthropic.claude-opus-4-6-v1", pricing: m(5.5, 27.5) },
  "claude-sonnet-4-6": { bedrockModelId: "us.anthropic.claude-sonnet-4-6", pricing: m(3.3, 16.5) },
  "claude-haiku-4-5": { bedrockModelId: "us.anthropic.claude-haiku-4-5-20251001-v1:0", pricing: m(1.1, 5.5) },
  "llama-4-maverick": { bedrockModelId: "us.meta.llama4-maverick-17b-instruct-v1:0", pricing: m(0.24, 0.97) },
  "nova-pro": { bedrockModelId: "us.amazon.nova-pro-v1:0", pricing: m(0.8, 3.2) },
  "gpt-oss-120b": { bedrockModelId: "openai.gpt-oss-120b-1:0", pricing: m(0.15, 0.6) },
  "claude-opus-5-5": { bedrockModelId: "us.anthropic.claude-opus-5-5", pricing: m(4.4, 22) },
  "claude-sonnet-5-5": { bedrockModelId: "us.anthropic.claude-sonnet-5-5", pricing: m(2.2, 11) },
  "claude-fable-5-1": { bedrockModelId: "us.anthropic.claude-fable-5-1", pricing: m(11, 55) },
  "claude-opus-4-8": { bedrockModelId: "us.anthropic.claude-opus-4-8", pricing: m(5.5, 27.5) },
  "claude-opus-4-7": { bedrockModelId: "us.anthropic.claude-opus-4-7", pricing: m(5.5, 27.5) },
  "claude-opus-5": { bedrockModelId: "us.anthropic.claude-opus-5", pricing: m(2.75, 13.75) },
  "claude-sonnet-5": { bedrockModelId: "us.anthropic.claude-sonnet-5", pricing: m(2.2, 11) },
  "claude-haiku-5-5": { bedrockModelId: "us.anthropic.claude-haiku-5-5", pricing: m(0.11, 0.55) },
  "claude-fable-5": { bedrockModelId: "us.anthropic.claude-fable-5", pricing: m(11, 55) },
  "gpt-6-1-sol": { bedrockModelId: "us.openai.gpt-6.1-sol", pricing: m(2.2, 11) },
  "gpt-6-astra": { bedrockModelId: "us.openai.gpt-6-astra", pricing: m(11, 55) },
  "gpt-6-luna": { bedrockModelId: "us.openai.gpt-6-luna", pricing: m(0.11, 0.55) },
  "nova-micro": { bedrockModelId: "us.amazon.nova-micro-v1:0", pricing: m(0.035, 0.14) },
};

for (const [id, e] of Object.entries(MODEL_ENDPOINTS)) Object.assign(MODELS[id as ModelId], e);

import { ratePerMillion, type NanoUsd } from "./money.js";

/**
 * Centralized model catalog + pricing.
 *
 * Rates are the official AWS Price List API on-demand prices for us-east-1, queried 2026-10-22.
 * Claude models are invoked via `us.` cross-region inference profiles, which AWS bills at the
 * "Regional" rate (+10% over Global). If the endpoint changes, the rate here MUST change with it.
 *
 * In production the API loads this catalog from the `PRICING#` items in DynamoDB (seeded from
 * this file), so prices can be updated without a deploy. This file is the source of truth for
 * seeding and the fallback if the table is unreachable.
 */

export type ModelId =
  | "claude-opus-4-6"
  | "claude-sonnet-4-6"
  | "claude-haiku-4-5"
  | "llama-4-maverick"
  | "nova-pro"
  | "nova-2-lite"
  | "nova-micro";

export type ModelTier = "router" | "fast" | "balanced" | "frontier";

export interface ModelPricing {
  /** nano-USD per input token */
  input: NanoUsd;
  /** nano-USD per output token */
  output: NanoUsd;
}

export interface ModelSpec {
  id: ModelId;
  label: string;
  provider: "Anthropic" | "Meta" | "Amazon";
  bedrockModelId: string;
  tier: ModelTier;
  /** Hard cap on output tokens per call (runaway-generation guard). */
  maxOutputTokens: number;
  contextWindow: number;
  pricing: ModelPricing;
  /** Shown in the model picker. Router-only models are hidden. */
  selectable: boolean;
  description: string;
}

const m = (usdPerMInput: number, usdPerMOutput: number): ModelPricing => ({
  input: ratePerMillion(usdPerMInput),
  output: ratePerMillion(usdPerMOutput),
});

export const MODELS: Record<ModelId, ModelSpec> = {
  "claude-opus-4-6": {
    id: "claude-opus-4-6",
    label: "Claude Opus 4.6",
    provider: "Anthropic",
    bedrockModelId: "us.anthropic.claude-opus-4-6-v1",
    tier: "frontier",
    maxOutputTokens: 16_000,
    contextWindow: 200_000,
    pricing: m(5.5, 27.5),
    selectable: true,
    description: "Deepest reasoning for hard architecture and debugging work.",
  },
  "claude-sonnet-4-6": {
    id: "claude-sonnet-4-6",
    label: "Claude Sonnet 4.6",
    provider: "Anthropic",
    bedrockModelId: "us.anthropic.claude-sonnet-4-6",
    tier: "balanced",
    maxOutputTokens: 16_000,
    contextWindow: 200_000,
    pricing: m(3.3, 16.5),
    selectable: true,
    description: "Best all-round builder for full-stack, multi-file apps.",
  },
  "claude-haiku-4-5": {
    id: "claude-haiku-4-5",
    label: "Claude Haiku 4.5",
    provider: "Anthropic",
    bedrockModelId: "us.anthropic.claude-haiku-4-5-20251001-v1:0",
    tier: "fast",
    maxOutputTokens: 8_000,
    contextWindow: 200_000,
    pricing: m(1.1, 5.5),
    selectable: true,
    description: "Fast, low-cost edits and UI tweaks.",
  },
  "llama-4-maverick": {
    id: "llama-4-maverick",
    label: "Llama 4 Maverick",
    provider: "Meta",
    bedrockModelId: "us.meta.llama4-maverick-17b-instruct-v1:0",
    tier: "fast",
    maxOutputTokens: 8_000,
    contextWindow: 128_000,
    pricing: m(0.24, 0.97),
    selectable: true,
    description: "Open-weight model for quick, budget-friendly changes.",
  },
  "nova-pro": {
    id: "nova-pro",
    label: "Amazon Nova Pro",
    provider: "Amazon",
    bedrockModelId: "us.amazon.nova-pro-v1:0",
    tier: "fast",
    maxOutputTokens: 8_000,
    contextWindow: 300_000,
    pricing: m(0.8, 3.2),
    selectable: true,
    description: "Amazon's capable general model with a long context window.",
  },
  "nova-2-lite": {
    id: "nova-2-lite",
    label: "Amazon Nova 2 Lite",
    provider: "Amazon",
    bedrockModelId: "us.amazon.nova-2-lite-v1:0",
    tier: "router",
    maxOutputTokens: 4_000,
    contextWindow: 256_000,
    pricing: m(0.33, 2.75),
    selectable: false,
    description: "Summaries and lightweight planning.",
  },
  "nova-micro": {
    id: "nova-micro",
    label: "Amazon Nova Micro",
    provider: "Amazon",
    bedrockModelId: "us.amazon.nova-micro-v1:0",
    tier: "router",
    maxOutputTokens: 512,
    contextWindow: 128_000,
    pricing: m(0.035, 0.14),
    selectable: false,
    description: "Intent classification and routing.",
  },
};

export const SELECTABLE_MODELS: ModelSpec[] = Object.values(MODELS).filter((x) => x.selectable);

export const DEFAULT_BUILD_MODEL: ModelId = "claude-sonnet-4-6";
export const ROUTER_MODEL: ModelId = "nova-micro";

export function getModel(id: string): ModelSpec {
  const spec = (MODELS as Record<string, ModelSpec | undefined>)[id];
  if (!spec) throw new Error(`Unknown model: ${id}`);
  return spec;
}

export function isModelId(id: string): id is ModelId {
  return Object.prototype.hasOwnProperty.call(MODELS, id);
}

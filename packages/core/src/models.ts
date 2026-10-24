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

/**
 * Curated line-up. Which plan gets which model lives in entitlements.ts.
 *   Claude Opus 4.6, Sonnet 4.6, Haiku 4.5 · Amazon Nova Pro · Llama 4 Maverick · OpenAI gpt-oss-120b
 *   Amazon Nova Micro is the internal router and never user-selectable.
 *
 * Models marked `access: "pending"` are newer models AWS has not yet enabled for this account
 * (calls return AccessDeniedException). They stay hidden until the hourly access check
 * (jobs/model-access.ts) gets a real answer from them, then appear automatically for the plans
 * entitlements.ts gives them. Their prices are the providers' published list prices plus the 10%
 * Regional uplift for `us.` profiles; re-check against the AWS Price List when access arrives.
 */
export type ModelId =
  | "claude-opus-4-6"
  | "claude-sonnet-4-6"
  | "claude-haiku-4-5"
  | "llama-4-maverick"
  | "nova-pro"
  | "gpt-oss-120b"
  | "nova-micro"
  // Awaiting AWS access
  | "claude-opus-5-5"
  | "claude-sonnet-5-5"
  | "claude-fable-5-1"
  | "gpt-6-1-sol"
  | "gpt-6-astra"
  | "gpt-6-luna";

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
  provider: "Anthropic" | "Meta" | "Amazon" | "OpenAI";
  bedrockModelId: string;
  tier: ModelTier;
  /** Hard cap on output tokens per call (runaway-generation guard). */
  maxOutputTokens: number;
  contextWindow: number;
  pricing: ModelPricing;
  /** Shown in the model picker. Router-only models are hidden. */
  selectable: boolean;
  /** "pending": AWS hasn't enabled it for this account yet; hidden until the access check passes. */
  access?: "granted" | "pending";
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
  "gpt-oss-120b": {
    id: "gpt-oss-120b",
    label: "OpenAI gpt-oss-120b",
    provider: "OpenAI",
    // Invoked directly (no inference profile): AWS Price List us-east-1 USE1-gpt-oss-120b-*-tokens.
    bedrockModelId: "openai.gpt-oss-120b-1:0",
    tier: "fast",
    maxOutputTokens: 8_000,
    contextWindow: 128_000,
    pricing: m(0.15, 0.6),
    selectable: true,
    description: "OpenAI's open-weight model: quick answers and planning at a low cost.",
  },
  "claude-opus-5-5": {
    id: "claude-opus-5-5",
    label: "Claude Opus 5.5",
    provider: "Anthropic",
    bedrockModelId: "us.anthropic.claude-opus-5-5",
    tier: "frontier",
    maxOutputTokens: 16_000,
    contextWindow: 200_000,
    pricing: m(4.4, 22),
    selectable: true,
    access: "pending",
    description: "Anthropic's newest Opus: the strongest reasoning for complex apps.",
  },
  "claude-sonnet-5-5": {
    id: "claude-sonnet-5-5",
    label: "Claude Sonnet 5.5",
    provider: "Anthropic",
    bedrockModelId: "us.anthropic.claude-sonnet-5-5",
    tier: "balanced",
    maxOutputTokens: 16_000,
    contextWindow: 200_000,
    pricing: m(2.2, 11),
    selectable: true,
    access: "pending",
    description: "Anthropic's newest Sonnet: fast, strong all-round builder.",
  },
  "claude-fable-5-1": {
    id: "claude-fable-5-1",
    label: "Claude Fable 5.1",
    provider: "Anthropic",
    bedrockModelId: "us.anthropic.claude-fable-5-1",
    tier: "frontier",
    maxOutputTokens: 16_000,
    contextWindow: 200_000,
    pricing: m(11, 55),
    selectable: true,
    access: "pending",
    description: "Anthropic's flagship for the hardest, longest tasks.",
  },
  "gpt-6-1-sol": {
    id: "gpt-6-1-sol",
    label: "OpenAI GPT-6.1 Sol",
    provider: "OpenAI",
    bedrockModelId: "us.openai.gpt-6.1-sol",
    tier: "balanced",
    maxOutputTokens: 16_000,
    contextWindow: 200_000,
    pricing: m(2.2, 11),
    selectable: true,
    access: "pending",
    description: "OpenAI's strong everyday model for coding and multi-step work.",
  },
  "gpt-6-astra": {
    id: "gpt-6-astra",
    label: "OpenAI GPT-6 Astra",
    provider: "OpenAI",
    bedrockModelId: "us.openai.gpt-6-astra",
    tier: "frontier",
    maxOutputTokens: 16_000,
    contextWindow: 200_000,
    pricing: m(11, 55),
    selectable: true,
    access: "pending",
    description: "OpenAI's most capable model.",
  },
  "gpt-6-luna": {
    id: "gpt-6-luna",
    label: "OpenAI GPT-6 Luna",
    provider: "OpenAI",
    bedrockModelId: "us.openai.gpt-6-luna",
    tier: "fast",
    maxOutputTokens: 8_000,
    contextWindow: 200_000,
    pricing: m(0.11, 0.55),
    selectable: true,
    access: "pending",
    description: "OpenAI's fast, low-cost model for quick edits.",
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

/** Models still waiting for AWS to enable them on this account. */
export const PENDING_MODELS: ModelSpec[] = Object.values(MODELS).filter((x) => x.access === "pending");

/**
 * Whether a model can be called. `approved` is the set of pending models the access check has
 * confirmed; models AWS already enabled are always callable.
 */
export function modelReachable(id: string, approved: ReadonlySet<string> | readonly string[] = []): boolean {
  const spec = (MODELS as Record<string, ModelSpec | undefined>)[id];
  if (!spec) return false;
  if (spec.access !== "pending") return true;
  return Array.isArray(approved) ? approved.includes(id) : (approved as ReadonlySet<string>).has(id);
}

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

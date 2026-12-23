import { ratePerMillion, type NanoUsd } from "./money.js";

/**
 * Centralized model catalog + pricing.
 *
 * Rates are the official AWS Price List API on-demand prices for us-east-1.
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
  | "claude-opus-5-6"
  | "claude-sonnet-5-6"
  | "claude-opus-5-5"
  | "claude-sonnet-5-5"
  | "claude-fable-5-2"
  | "claude-fable-5-1"
  | "claude-opus-4-8"
  | "claude-opus-4-7"
  | "claude-opus-5"
  | "claude-sonnet-5"
  | "claude-haiku-5-5"
  | "claude-fable-5"
  | "gpt-6-1-sol"
  | "gpt-6-astra"
  | "gpt-6-luna";

export type ModelTier = "router" | "fast" | "balanced" | "frontier";

export interface ModelPricing {
  /** nano-USD per input token */
  input: NanoUsd;
  /** nano-USD per output token */
  output: NanoUsd;
  /** Cache prices where they differ from the usual 0.1x (read) and 1.25x (write) of input. */
  cacheRead?: NanoUsd;
  cacheWrite?: NanoUsd;
  /** Rates for a single request whose whole prompt is longer than `above` tokens. */
  long?: { above: number; input: NanoUsd; output: NanoUsd; cacheRead?: NanoUsd; cacheWrite?: NanoUsd };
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

/**
 * The public model catalog: names, tiers and limits only. Which service runs each model and what
 * it costs Codaq are added on the server by @codaq/core/endpoints (never shipped to browsers or the
 * mobile app, so customers can't see suppliers or raw costs).
 */
export const MODELS: Record<ModelId, ModelSpec> = (<Record<ModelId, Omit<ModelSpec, "bedrockModelId" | "pricing">>>{
  "claude-opus-4-6": {
    id: "claude-opus-4-6",
    label: "Claude Opus 4.6",
    provider: "Anthropic",
    tier: "frontier",
    maxOutputTokens: 16_000,
    contextWindow: 200_000,
    selectable: true,
    description: "Deepest reasoning for hard architecture and debugging work.",
  },
  "claude-sonnet-4-6": {
    id: "claude-sonnet-4-6",
    label: "Claude Sonnet 4.6",
    provider: "Anthropic",
    tier: "balanced",
    maxOutputTokens: 16_000,
    contextWindow: 200_000,
    selectable: true,
    description: "Best all-round builder for full-stack, multi-file apps.",
  },
  "claude-haiku-4-5": {
    id: "claude-haiku-4-5",
    label: "Claude Haiku 4.5",
    provider: "Anthropic",
    tier: "fast",
    maxOutputTokens: 8_000,
    contextWindow: 200_000,
    selectable: true,
    description: "Fast, low-cost edits and UI tweaks.",
  },
  "llama-4-maverick": {
    id: "llama-4-maverick",
    label: "Llama 4 Maverick",
    provider: "Meta",
    tier: "fast",
    maxOutputTokens: 8_000,
    contextWindow: 128_000,
    selectable: true,
    description: "Open-weight model for quick, budget-friendly changes.",
  },
  "nova-pro": {
    id: "nova-pro",
    label: "Nova Pro",
    provider: "Amazon",
    tier: "fast",
    maxOutputTokens: 8_000,
    contextWindow: 300_000,
    selectable: true,
    description: "Amazon's capable general model with a long context window.",
  },
  "gpt-oss-120b": {
    id: "gpt-oss-120b",
    label: "GPT-OSS 120B",
    provider: "OpenAI",
    // Invoked directly (no inference profile): AWS Price List us-east-1 USE1-gpt-oss-120b-*-tokens.
    tier: "fast",
    maxOutputTokens: 8_000,
    contextWindow: 128_000,
    selectable: true,
    description: "OpenAI's open-weight model: quick answers and planning at a low cost.",
  },
  "claude-opus-5-6": {
    id: "claude-opus-5-6",
    label: "Claude Opus 5.6",
    provider: "Anthropic",
    tier: "frontier",
    maxOutputTokens: 16_000,
    contextWindow: 200_000,
    selectable: true,
    access: "pending",
    description: "Anthropic's Opus 5.6: for hard, large builds.",
  },
  "claude-sonnet-5-6": {
    id: "claude-sonnet-5-6",
    label: "Claude Sonnet 5.6",
    provider: "Anthropic",
    tier: "balanced",
    maxOutputTokens: 16_000,
    contextWindow: 200_000,
    selectable: true,
    access: "pending",
    description: "Anthropic's Sonnet 5.6: the everyday builder.",
  },
  "claude-opus-5-5": {
    id: "claude-opus-5-5",
    label: "Claude Opus 5.5",
    provider: "Anthropic",
    tier: "frontier",
    maxOutputTokens: 16_000,
    contextWindow: 200_000,
    selectable: true,
    access: "pending",
    description: "Anthropic's newest Opus: the strongest reasoning for complex apps.",
  },
  "claude-sonnet-5-5": {
    id: "claude-sonnet-5-5",
    label: "Claude Sonnet 5.5",
    provider: "Anthropic",
    tier: "balanced",
    maxOutputTokens: 16_000,
    contextWindow: 200_000,
    selectable: true,
    access: "pending",
    description: "Anthropic's newest Sonnet: fast, strong all-round builder.",
  },
  "claude-fable-5-2": {
    id: "claude-fable-5-2",
    label: "Claude Fable 5.2",
    provider: "Anthropic",
    tier: "frontier",
    maxOutputTokens: 16_000,
    contextWindow: 200_000,
    selectable: true,
    access: "pending",
    description: "Anthropic's most capable model, for the hardest builds. Team only.",
  },
  "claude-fable-5-1": {
    id: "claude-fable-5-1",
    label: "Claude Fable 5.1",
    provider: "Anthropic",
    tier: "frontier",
    maxOutputTokens: 16_000,
    contextWindow: 200_000,
    selectable: true,
    access: "pending",
    description: "Anthropic's flagship for the hardest, longest tasks.",
  },
  "claude-opus-4-8": {
    id: "claude-opus-4-8",
    label: "Claude Opus 4.8",
    provider: "Anthropic",
    tier: "frontier",
    maxOutputTokens: 16_000,
    contextWindow: 200_000,
    selectable: true,
    access: "pending",
    description: "Anthropic's Opus 4.8: deep reasoning for complex apps.",
  },
  "claude-opus-4-7": {
    id: "claude-opus-4-7",
    label: "Claude Opus 4.7",
    provider: "Anthropic",
    tier: "frontier",
    maxOutputTokens: 16_000,
    contextWindow: 200_000,
    selectable: true,
    access: "pending",
    description: "Anthropic's Opus 4.7: deep reasoning for complex apps.",
  },
  "claude-opus-5": {
    id: "claude-opus-5",
    label: "Claude Opus 5",
    provider: "Anthropic",
    tier: "frontier",
    maxOutputTokens: 16_000,
    contextWindow: 200_000,
    selectable: true,
    access: "pending",
    description: "Anthropic's Opus 5: strong reasoning at a lower price than 5.5.",
  },
  "claude-sonnet-5": {
    id: "claude-sonnet-5",
    label: "Claude Sonnet 5",
    provider: "Anthropic",
    tier: "balanced",
    maxOutputTokens: 16_000,
    contextWindow: 200_000,
    selectable: true,
    access: "pending",
    description: "Anthropic's Sonnet 5: fast, strong all-round builder.",
  },
  "claude-haiku-5-5": {
    id: "claude-haiku-5-5",
    label: "Claude Haiku 5.5",
    provider: "Anthropic",
    tier: "fast",
    maxOutputTokens: 8_000,
    contextWindow: 200_000,
    selectable: true,
    access: "pending",
    description: "Anthropic's newest Haiku: very fast, low-cost edits and chat.",
  },
  "claude-fable-5": {
    id: "claude-fable-5",
    label: "Claude Fable 5",
    provider: "Anthropic",
    tier: "frontier",
    maxOutputTokens: 16_000,
    contextWindow: 200_000,
    selectable: true,
    access: "pending",
    description: "Anthropic's Fable 5: for the hardest, longest tasks.",
  },
  "gpt-6-1-sol": {
    id: "gpt-6-1-sol",
    label: "GPT-6.1 Sol",
    provider: "OpenAI",
    tier: "balanced",
    maxOutputTokens: 16_000,
    contextWindow: 200_000,
    selectable: true,
    access: "pending",
    description: "OpenAI's strong everyday model for coding and multi-step work.",
  },
  "gpt-6-astra": {
    id: "gpt-6-astra",
    label: "GPT-6 Astra",
    provider: "OpenAI",
    tier: "frontier",
    maxOutputTokens: 16_000,
    contextWindow: 200_000,
    selectable: true,
    access: "pending",
    description: "OpenAI's most capable model.",
  },
  "gpt-6-luna": {
    id: "gpt-6-luna",
    label: "GPT-6 Luna",
    provider: "OpenAI",
    tier: "fast",
    maxOutputTokens: 8_000,
    contextWindow: 200_000,
    selectable: true,
    access: "pending",
    description: "OpenAI's fast, low-cost model for quick edits.",
  },
  "nova-micro": {
    id: "nova-micro",
    label: "Codaq router",
    provider: "Amazon",
    tier: "router",
    maxOutputTokens: 512,
    contextWindow: 128_000,
    selectable: false,
    description: "Intent classification and routing.",
  },
}) as Record<ModelId, ModelSpec>;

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

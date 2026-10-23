import { nanoToMicroCeil, usd, type MicroUsd, type NanoUsd } from "./money.js";
import type { ModelPricing, ModelSpec } from "./models.js";

/**
 * Codaq billing engine.
 *
 *   RawCost        = InputTokens * InputRate + OutputTokens * OutputRate     (exact, nano-USD)
 *   UserDeduction  = RawCost * 3                                            (rounded up to µ$)
 *
 * The multiplier is an exact integer (3) so no floating point is involved. It is a deploy-time
 * constant, not a runtime setting: a task reserves credit up front and settles later, so the rate
 * must be identical at reserve and settle time — hot-swapping it mid-flight could overcharge. To
 * change the platform margin, change this one value and redeploy; the admin console shows the
 * current rate.
 */
export const PLATFORM_MULTIPLIER = { numerator: 3, denominator: 1 } as const;

/** Human-readable current markup, e.g. "3x", for display in the admin console. */
export const MARKUP_LABEL = `${PLATFORM_MULTIPLIER.numerator / PLATFORM_MULTIPLIER.denominator}x`;

/** Minimum balance required to start any generation. */
export const MIN_BALANCE_TO_GENERATE: MicroUsd = usd(0.1);

export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
}

export interface ChargeBreakdown {
  inputTokens: number;
  outputTokens: number;
  rawCostNano: NanoUsd;
  /** Raw AWS cost in micro-USD (rounded up) — used for margin analytics. */
  rawCostMicro: MicroUsd;
  /** What the user pays, in micro-USD. */
  userChargeMicro: MicroUsd;
}

function assertTokens(n: number, label: string) {
  if (!Number.isSafeInteger(n) || n < 0) throw new RangeError(`${label} must be a non-negative integer`);
}

export function rawCostNano(usage: TokenUsage, pricing: ModelPricing): NanoUsd {
  assertTokens(usage.inputTokens, "inputTokens");
  assertTokens(usage.outputTokens, "outputTokens");
  const cost = usage.inputTokens * pricing.input + usage.outputTokens * pricing.output;
  if (!Number.isSafeInteger(cost)) throw new RangeError("Cost overflow");
  return cost;
}

export function applyMultiplier(rawNano: NanoUsd): MicroUsd {
  const markedUpNano = Math.ceil((rawNano * PLATFORM_MULTIPLIER.numerator) / PLATFORM_MULTIPLIER.denominator);
  return nanoToMicroCeil(markedUpNano);
}

export function computeCharge(usage: TokenUsage, pricing: ModelPricing): ChargeBreakdown {
  const raw = rawCostNano(usage, pricing);
  return {
    inputTokens: usage.inputTokens,
    outputTokens: usage.outputTokens,
    rawCostNano: raw,
    rawCostMicro: nanoToMicroCeil(raw),
    userChargeMicro: applyMultiplier(raw),
  };
}

/**
 * Worst-case charge for a call, reserved atomically BEFORE invoking the model so that
 * concurrent requests can never overdraw a balance. Unused reservation is refunded on settle.
 */
export function maxChargeForCall(model: ModelSpec, inputTokens: number, maxOutputTokens: number): MicroUsd {
  return computeCharge({ inputTokens, outputTokens: maxOutputTokens }, model.pricing).userChargeMicro;
}

/**
 * Given a balance and a model, how many output tokens can we afford after paying for input?
 * Used to shrink `maxTokens` so a generation stops cleanly at the user's balance rather than
 * overrunning it.
 */
export function affordableOutputTokens(model: ModelSpec, inputTokens: number, availableMicro: MicroUsd): number {
  const inputCharge = computeCharge({ inputTokens, outputTokens: 0 }, model.pricing).userChargeMicro;
  const remaining = availableMicro - inputCharge;
  if (remaining <= 0) return 0;
  // userCharge(out) ≈ out * outputRate * MARKUP / 1000  (µ$). Solve conservatively and verify.
  const perTokenMicro = (model.pricing.output * PLATFORM_MULTIPLIER.numerator) / PLATFORM_MULTIPLIER.denominator / 1000;
  let tokens = Math.floor(remaining / perTokenMicro);
  while (tokens > 0 && computeCharge({ inputTokens, outputTokens: tokens }, model.pricing).userChargeMicro > availableMicro) {
    tokens -= 1;
  }
  return Math.max(0, tokens);
}

/**
 * Rough token estimate for pre-flight reservation (≈4 chars/token for English & code,
 * padded 10%). Actual usage from Bedrock is always what gets billed.
 */
export function estimateTokens(text: string): number {
  return Math.ceil((text.length / 4) * 1.1);
}

/** Streaming meter: tracks cost of output as it arrives and trips when the budget is exhausted. */
export class StreamMeter {
  private outputChars = 0;
  constructor(
    private readonly model: ModelSpec,
    private readonly inputTokens: number,
    private readonly budgetMicro: MicroUsd,
  ) {}

  /** Returns false once the estimated cost of output so far reaches the budget. */
  push(chunk: string): boolean {
    this.outputChars += chunk.length;
    return this.estimatedChargeMicro() < this.budgetMicro;
  }

  estimatedOutputTokens(): number {
    return Math.ceil(this.outputChars / 4);
  }

  estimatedChargeMicro(): MicroUsd {
    return computeCharge({ inputTokens: this.inputTokens, outputTokens: this.estimatedOutputTokens() }, this.model.pricing)
      .userChargeMicro;
  }
}

/**
 * Usage including Anthropic prompt caching (multi-step agent tasks resend the same prefix every
 * step; caching makes repeat input ~10x cheaper). Bedrock bills cache reads at 0.1x and cache
 * writes at 1.25x the model's input rate.
 */
export interface DetailedUsage extends TokenUsage {
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
}

export function rawCostNanoDetailed(usage: DetailedUsage, pricing: ModelPricing): NanoUsd {
  const read = usage.cacheReadTokens ?? 0;
  const write = usage.cacheWriteTokens ?? 0;
  assertTokens(read, "cacheReadTokens");
  assertTokens(write, "cacheWriteTokens");
  const base = rawCostNano(usage, pricing);
  return base + Math.ceil((read * pricing.input) / 10) + Math.ceil((write * pricing.input * 5) / 4);
}

export function computeChargeDetailed(usage: DetailedUsage, pricing: ModelPricing): ChargeBreakdown {
  const raw = rawCostNanoDetailed(usage, pricing);
  return {
    inputTokens: usage.inputTokens + (usage.cacheReadTokens ?? 0) + (usage.cacheWriteTokens ?? 0),
    outputTokens: usage.outputTokens,
    rawCostNano: raw,
    rawCostMicro: nanoToMicroCeil(raw),
    userChargeMicro: applyMultiplier(raw),
  };
}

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
 * must be identical at reserve and settle time; hot-swapping it mid-flight could overcharge. To
 * change the platform margin, change this one value and redeploy; the admin console shows the
 * current rate.
 */
export const PLATFORM_MULTIPLIER = { numerator: 3, denominator: 1 } as const;

/** Human-readable default markup, e.g. "3x", for display in the admin console. */
export const MARKUP_LABEL = `${PLATFORM_MULTIPLIER.numerator / PLATFORM_MULTIPLIER.denominator}x`;

/**
 * A markup rate as an exact integer fraction (numerator/denominator) so all charge math stays
 * in integers: no floating point ever touches a balance. The platform markup is configurable by
 * staff, but a task CAPTURES its rate once at reserve time and carries that exact rate through
 * metering and settlement; the live setting only affects tasks that start afterwards. This keeps
 * the hard invariant that a reservation is always settled at the rate it was priced with, so a
 * mid-flight rate change can never overcharge or undercharge an in-progress task.
 */
export interface MarkupRate {
  numerator: number;
  denominator: number;
}

/** Fixed denominator for staff-configured multipliers, giving 0.01× granularity (e.g. 2.5×). */
export const MARKUP_DENOMINATOR = 100;
/** The platform never sells below raw AWS cost. A saved setting below this floor is clamped up. */
export const MIN_MARKUP_X = 1;
/** Sanity ceiling so a fat-fingered setting (e.g. 500×) can't nuke a customer's balance. */
export const MAX_MARKUP_X = 20;
/** Default multiplier when none is configured (matches PLATFORM_MULTIPLIER = 3×). */
export const DEFAULT_MARKUP_X = 3;
/** Default multiplier for Pay as you go accounts. */
export const DEFAULT_PAYG_MARKUP_X = 4;

/** Clamps a requested multiplier into the safe [MIN_MARKUP_X, MAX_MARKUP_X] range. */
export function clampMarkupX(x: number | null | undefined): number {
  if (typeof x !== "number" || !Number.isFinite(x)) return DEFAULT_MARKUP_X;
  return Math.min(MAX_MARKUP_X, Math.max(MIN_MARKUP_X, x));
}

/** Builds an exact integer rate from a (possibly out-of-range) multiplier, clamped to the floor. */
export function rateFromMultiplier(x: number | null | undefined): MarkupRate {
  return { numerator: Math.round(clampMarkupX(x) * MARKUP_DENOMINATOR), denominator: MARKUP_DENOMINATOR };
}

/** The multiplier a stored rate represents (for display/analytics). */
export function multiplierOf(rate: MarkupRate): number {
  return rate.numerator / rate.denominator;
}

/**
 * Validates a rate read back from a stored reservation. A rate that is missing or malformed (old
 * reservation written before this field existed, or corrupt data) falls back to the default 3×,
 * never to free. Settlement must never charge zero markup because of a bad record.
 */
export function safeRate(rate: Partial<MarkupRate> | null | undefined): MarkupRate {
  const n = rate?.numerator;
  const d = rate?.denominator;
  if (Number.isSafeInteger(n) && Number.isSafeInteger(d) && (n as number) > 0 && (d as number) > 0) {
    return { numerator: n as number, denominator: d as number };
  }
  return { ...PLATFORM_MULTIPLIER };
}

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
  /** Raw AWS cost in micro-USD (rounded up), used for margin analytics. */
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
  const rates = pricing.long && usage.inputTokens > pricing.long.above ? pricing.long : pricing;
  const cost = usage.inputTokens * rates.input + usage.outputTokens * rates.output;
  if (!Number.isSafeInteger(cost)) throw new RangeError("Cost overflow");
  return cost;
}

export function applyMultiplier(rawNano: NanoUsd, rate: MarkupRate = PLATFORM_MULTIPLIER): MicroUsd {
  const markedUpNano = Math.ceil((rawNano * rate.numerator) / rate.denominator);
  return nanoToMicroCeil(markedUpNano);
}

export function computeCharge(usage: TokenUsage, pricing: ModelPricing, rate: MarkupRate = PLATFORM_MULTIPLIER): ChargeBreakdown {
  const raw = rawCostNano(usage, pricing);
  return {
    inputTokens: usage.inputTokens,
    outputTokens: usage.outputTokens,
    rawCostNano: raw,
    rawCostMicro: nanoToMicroCeil(raw),
    userChargeMicro: applyMultiplier(raw, rate),
  };
}

/**
 * Worst-case charge for a call, reserved atomically BEFORE invoking the model so that
 * concurrent requests can never overdraw a balance. Unused reservation is refunded on settle.
 */
export function maxChargeForCall(model: ModelSpec, inputTokens: number, maxOutputTokens: number, rate: MarkupRate = PLATFORM_MULTIPLIER): MicroUsd {
  return computeCharge({ inputTokens, outputTokens: maxOutputTokens }, model.pricing, rate).userChargeMicro;
}

/**
 * Given a balance and a model, how many output tokens can we afford after paying for input?
 * Used to shrink `maxTokens` so a generation stops cleanly at the user's balance rather than
 * overrunning it.
 */
export function affordableOutputTokens(model: ModelSpec, inputTokens: number, availableMicro: MicroUsd, rate: MarkupRate = PLATFORM_MULTIPLIER): number {
  const inputCharge = computeCharge({ inputTokens, outputTokens: 0 }, model.pricing, rate).userChargeMicro;
  const remaining = availableMicro - inputCharge;
  if (remaining <= 0) return 0;
  // userCharge(out) ≈ out * outputRate * MARKUP / 1000  (µ$). Solve conservatively and verify.
  const perTokenMicro = (model.pricing.output * rate.numerator) / rate.denominator / 1000;
  let tokens = Math.floor(remaining / perTokenMicro);
  while (tokens > 0 && computeCharge({ inputTokens, outputTokens: tokens }, model.pricing, rate).userChargeMicro > availableMicro) {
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
    private readonly rate: MarkupRate = PLATFORM_MULTIPLIER,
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
    return computeCharge({ inputTokens: this.inputTokens, outputTokens: this.estimatedOutputTokens() }, this.model.pricing, this.rate)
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
  // Some models charge more for a request with a very long prompt.
  const rates = pricing.long && usage.inputTokens + read + write > pricing.long.above ? pricing.long : pricing;
  const base = rawCostNano(usage, { input: rates.input, output: rates.output });
  const readCost = rates.cacheRead === undefined ? Math.ceil((read * rates.input) / 10) : read * rates.cacheRead;
  const writeCost = rates.cacheWrite === undefined ? Math.ceil((write * rates.input * 5) / 4) : write * rates.cacheWrite;
  return base + readCost + writeCost;
}

export function computeChargeDetailed(usage: DetailedUsage, pricing: ModelPricing, rate: MarkupRate = PLATFORM_MULTIPLIER): ChargeBreakdown {
  const raw = rawCostNanoDetailed(usage, pricing);
  return {
    inputTokens: usage.inputTokens + (usage.cacheReadTokens ?? 0) + (usage.cacheWriteTokens ?? 0),
    outputTokens: usage.outputTokens,
    rawCostNano: raw,
    rawCostMicro: nanoToMicroCeil(raw),
    userChargeMicro: applyMultiplier(raw, rate),
  };
}

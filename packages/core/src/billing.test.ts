import { describe, expect, it } from "vitest";
import {
  affordableOutputTokens,
  applyMultiplier,
  clampMarkupX,
  computeCharge,
  computeChargeDetailed,
  DEFAULT_MARKUP_X,
  MARKUP_DENOMINATOR,
  MAX_MARKUP_X,
  maxChargeForCall,
  MIN_BALANCE_TO_GENERATE,
  MIN_MARKUP_X,
  multiplierOf,
  PLATFORM_MULTIPLIER,
  rateFromMultiplier,
  safeRate,
  StreamMeter,
} from "./billing.js";
import { configuredRate, DEFAULT_PLATFORM_CONFIG, normalizeConfig } from "./platform-config.js";
import { formatUsd, ratePerMillion, usd } from "./money.js";
import { MODELS } from "./models.js";
import { FREE_SIGNUP_CREDIT, PAID_PLANS, PLANS } from "./plans.js";

describe("money", () => {
  it("converts per-million rates to integer nano-USD per token", () => {
    expect(ratePerMillion(3.3)).toBe(3300);
    expect(ratePerMillion(0.035)).toBe(35);
    expect(ratePerMillion(27.5)).toBe(27500);
  });

  it("formats by flooring so users never see more than they have", () => {
    expect(formatUsd(4_859_999)).toBe("$4.85");
    expect(formatUsd(usd(1000))).toBe("$1,000.00");
    expect(formatUsd(123, { precision: 4 })).toBe("$0.0001");
  });

  it("shows whole-cent amounts exactly (no floating-point floor drift)", () => {
    expect(formatUsd(4_850_000)).toBe("$4.85");
    expect(formatUsd(1_150_000)).toBe("$1.15");
    expect(formatUsd(100_000)).toBe("$0.10");
    for (let cents = 0; cents < 200_000; cents += 7) {
      expect(formatUsd(cents * 10_000)).toBe(`$${(cents / 100).toLocaleString("en-US", { minimumFractionDigits: 2 })}`);
    }
  });

  it("formats the same without Intl (Hermes builds without it), including grouping and negatives", () => {
    expect(formatUsd(usd(1_234_567.891))).toBe("$1,234,567.89");
    expect(formatUsd(0)).toBe("$0.00");
    expect(formatUsd(-1_500_000)).toBe("$-1.50");
    expect(formatUsd(-1)).toBe("$-0.01");
    expect(formatUsd(usd(12.5), { precision: 0 })).toBe("$12");
    expect(formatUsd(usd(1), { precision: 6 })).toBe("$1.000000");
  });
});

describe("billing: RawCost x 3", () => {
  it("Claude Sonnet 4.6: 1k in + 1k out", () => {
    const c = computeCharge({ inputTokens: 1000, outputTokens: 1000 }, MODELS["claude-sonnet-4-6"].pricing);
    // raw = 1000*$3.30/M + 1000*$16.50/M = $0.0198
    expect(c.rawCostNano).toBe(19_800_000);
    expect(c.rawCostMicro).toBe(19_800);
    // user = $0.0198 * 3 = $0.0594
    expect(c.userChargeMicro).toBe(59_400);
  });

  it("Claude Haiku 4.5: 12,345 in + 6,789 out", () => {
    const c = computeCharge({ inputTokens: 12_345, outputTokens: 6_789 }, MODELS["claude-haiku-4-5"].pricing);
    // raw = 12345*1100 + 6789*5500 = 13,579,500 + 37,339,500 = 50,919,000 n$
    expect(c.rawCostNano).toBe(50_919_000);
    // *3 = 152,757,000 n$ -> 152,757 µ$
    expect(c.userChargeMicro).toBe(152_757);
  });

  it("Nova Micro: tiny calls still round up to at least 1 µ$", () => {
    const c = computeCharge({ inputTokens: 1, outputTokens: 1 }, MODELS["nova-micro"].pricing);
    expect(c.rawCostNano).toBe(35 + 140);
    expect(c.userChargeMicro).toBe(1);
  });

  it("zero usage costs nothing", () => {
    expect(computeCharge({ inputTokens: 0, outputTokens: 0 }, MODELS["claude-opus-4-6"].pricing).userChargeMicro).toBe(0);
  });

  it("multiplier is exactly 3x", () => {
    expect(applyMultiplier(1_000_000_000)).toBe(usd(3));
    expect(applyMultiplier(4_000)).toBe(12);
  });

  it("rejects invalid token counts", () => {
    const p = MODELS["claude-sonnet-4-6"].pricing;
    expect(() => computeCharge({ inputTokens: -1, outputTokens: 0 }, p)).toThrow();
    expect(() => computeCharge({ inputTokens: 1.5, outputTokens: 0 }, p)).toThrow();
  });
});

describe("reservations & affordability", () => {
  it("max charge covers the full output cap", () => {
    const sonnet = MODELS["claude-sonnet-4-6"];
    // 2k in + 16k out = 2000*3300 + 16000*16500 = 270.6M n$ -> *3 = $0.8118
    expect(maxChargeForCall(sonnet, 2000, sonnet.maxOutputTokens)).toBe(811_800);
  });

  it("shows why a $0.10 pre-check alone is insufficient", () => {
    const sonnet = MODELS["claude-sonnet-4-6"];
    expect(maxChargeForCall(sonnet, 2000, sonnet.maxOutputTokens)).toBeGreaterThan(MIN_BALANCE_TO_GENERATE);
  });

  it("affordableOutputTokens never exceeds the available balance", () => {
    const sonnet = MODELS["claude-sonnet-4-6"];
    for (const balance of [usd(0.02), usd(0.1), usd(0.37), usd(5)]) {
      const t = affordableOutputTokens(sonnet, 1500, balance);
      expect(computeCharge({ inputTokens: 1500, outputTokens: t }, sonnet.pricing).userChargeMicro).toBeLessThanOrEqual(balance);
      expect(computeCharge({ inputTokens: 1500, outputTokens: t + 1 }, sonnet.pricing).userChargeMicro).toBeGreaterThan(
        balance - 50,
      );
    }
  });

  it("returns 0 when the input alone is unaffordable", () => {
    expect(affordableOutputTokens(MODELS["claude-opus-4-6"], 1_000_000, usd(0.1))).toBe(0);
  });

  it("stream meter trips when budget is exhausted", () => {
    const meter = new StreamMeter(MODELS["claude-sonnet-4-6"], 1000, usd(0.01));
    let ok = true;
    let chunks = 0;
    while (ok && chunks < 10_000) {
      ok = meter.push("x".repeat(40));
      chunks++;
    }
    expect(ok).toBe(false);
    expect(meter.estimatedChargeMicro()).toBeGreaterThanOrEqual(usd(0.01));
  });
});

describe("plans", () => {
  it("free plan is a one-time $5 credit", () => {
    expect(FREE_SIGNUP_CREDIT).toBe(usd(5));
    expect(PLANS.FREE.recurring).toBe(false);
  });

  it("paid plan credits equal price", () => {
    expect(PLANS.PRO.creditsMicro).toBe(usd(20));
    expect(PLANS.SCALE.creditsMicro).toBe(usd(80));
    expect(PLANS.TEAM.creditsMicro).toBe(usd(250));
  });

  it("Team ($250) is the highest plan", () => {
    expect(PAID_PLANS).toEqual(["PRO", "SCALE", "TEAM"]);
    expect(Math.max(...PAID_PLANS.map((p) => PLANS[p].priceMicro))).toBe(usd(250));
  });
});

describe("model line-up", () => {
  it("exposes the 6 enabled models (newer ones wait for AWS access) and keeps the router hidden", async () => {
    const { SELECTABLE_MODELS, MODELS } = await import("./models.js");
    expect(SELECTABLE_MODELS.filter((m) => m.access !== "pending").map((m) => m.id)).toEqual([
      "claude-opus-4-6",
      "claude-sonnet-4-6",
      "claude-haiku-4-5",
      "llama-4-maverick",
      "nova-pro",
      "gpt-oss-120b",
    ]);
    expect(MODELS["nova-micro"].selectable).toBe(false);
  });
});

describe("configurable per-reservation markup", () => {
  it("default rate matches the historical 3x", () => {
    expect(DEFAULT_MARKUP_X).toBe(3);
    expect(multiplierOf(PLATFORM_MULTIPLIER)).toBe(3);
    expect(DEFAULT_PLATFORM_CONFIG.markupX).toBe(3);
  });

  it("clamps a requested multiplier to the safe floor and ceiling", () => {
    expect(clampMarkupX(0.5)).toBe(MIN_MARKUP_X); // never sell below raw cost
    expect(clampMarkupX(0)).toBe(MIN_MARKUP_X);
    expect(clampMarkupX(-10)).toBe(MIN_MARKUP_X);
    expect(clampMarkupX(999)).toBe(MAX_MARKUP_X);
    expect(clampMarkupX(2.5)).toBe(2.5);
    expect(clampMarkupX(NaN)).toBe(DEFAULT_MARKUP_X);
    expect(clampMarkupX(undefined)).toBe(DEFAULT_MARKUP_X);
  });

  it("builds an exact integer rate with 0.01x granularity", () => {
    expect(rateFromMultiplier(2.5)).toEqual({ numerator: 250, denominator: MARKUP_DENOMINATOR });
    expect(rateFromMultiplier(3)).toEqual({ numerator: 300, denominator: 100 });
    // out-of-range inputs are clamped before conversion
    expect(rateFromMultiplier(1000)).toEqual({ numerator: MAX_MARKUP_X * 100, denominator: 100 });
    expect(rateFromMultiplier(0.1)).toEqual({ numerator: MIN_MARKUP_X * 100, denominator: 100 });
  });

  it("3x via fraction {300,100} equals the hardcoded {3,1} to the micro-dollar", () => {
    const usage = { inputTokens: 12_345, outputTokens: 6_789 };
    const p = MODELS["claude-haiku-4-5"].pricing;
    expect(computeCharge(usage, p, rateFromMultiplier(3)).userChargeMicro).toBe(computeCharge(usage, p, PLATFORM_MULTIPLIER).userChargeMicro);
  });

  it("applies a custom rate to the charge but never the raw cost", () => {
    const usage = { inputTokens: 1000, outputTokens: 1000 };
    const p = MODELS["claude-sonnet-4-6"].pricing;
    const at2x = computeCharge(usage, p, rateFromMultiplier(2));
    const at4x = computeCharge(usage, p, rateFromMultiplier(4));
    expect(at2x.rawCostNano).toBe(at4x.rawCostNano); // raw AWS cost is independent of markup
    expect(at2x.userChargeMicro).toBe(39_600); // $0.0198 * 2
    expect(at4x.userChargeMicro).toBe(79_200); // $0.0198 * 4
  });

  it("floor rate (1x) still charges at least raw cost, never below", () => {
    const usage = { inputTokens: 5000, outputTokens: 5000 };
    const p = MODELS["claude-sonnet-4-6"].pricing;
    const atFloor = computeCharge(usage, p, rateFromMultiplier(MIN_MARKUP_X));
    expect(atFloor.userChargeMicro).toBeGreaterThanOrEqual(atFloor.rawCostMicro);
  });

  it("threads the rate through detailed (cache-aware) charges", () => {
    const usage = { inputTokens: 1000, outputTokens: 1000, cacheReadTokens: 2000, cacheWriteTokens: 500 };
    const p = MODELS["claude-sonnet-4-6"].pricing;
    const a = computeChargeDetailed(usage, p, rateFromMultiplier(3));
    const b = computeChargeDetailed(usage, p, rateFromMultiplier(6));
    // ~2x apart (not exact: each rate rounds up to the micro-dollar independently).
    expect(Math.abs(b.userChargeMicro - a.userChargeMicro * 2)).toBeLessThanOrEqual(1);
    expect(a.rawCostNano).toBe(b.rawCostNano);
  });

  it("reservation sizing and metering both honour the task's rate", () => {
    const sonnet = MODELS["claude-sonnet-4-6"];
    const rate = rateFromMultiplier(5);
    const reserve3 = maxChargeForCall(sonnet, 2000, sonnet.maxOutputTokens, rateFromMultiplier(3));
    const reserve5 = maxChargeForCall(sonnet, 2000, sonnet.maxOutputTokens, rate);
    expect(reserve5).toBe(Math.round((reserve3 / 3) * 5)); // proportional to the multiplier
    // affordable output must respect the higher rate (fewer tokens affordable at 5x than 3x)
    const budget = usd(1);
    expect(affordableOutputTokens(sonnet, 1500, budget, rate)).toBeLessThan(affordableOutputTokens(sonnet, 1500, budget, rateFromMultiplier(3)));
    // and the meter trips within the same budget priced at the task's rate
    const meter = new StreamMeter(sonnet, 1000, usd(0.02), rate);
    const under = computeCharge({ inputTokens: 1000, outputTokens: meter.estimatedOutputTokens() }, sonnet.pricing, rate);
    expect(under.userChargeMicro).toBeLessThanOrEqual(usd(0.02));
  });

  it("safeRate falls back to 3x for missing/corrupt stored rates (never free)", () => {
    expect(safeRate(undefined)).toEqual(PLATFORM_MULTIPLIER);
    expect(safeRate(null)).toEqual(PLATFORM_MULTIPLIER);
    expect(safeRate({ numerator: NaN, denominator: 100 })).toEqual(PLATFORM_MULTIPLIER);
    expect(safeRate({ numerator: 0, denominator: 0 })).toEqual(PLATFORM_MULTIPLIER);
    expect(safeRate({ numerator: -5, denominator: 100 })).toEqual(PLATFORM_MULTIPLIER);
    expect(safeRate({ numerator: 250, denominator: 100 })).toEqual({ numerator: 250, denominator: 100 });
  });

  it("normalizeConfig clamps a saved markup and configuredRate converts it", () => {
    expect(normalizeConfig({ markupX: 0.1 }).markupX).toBe(MIN_MARKUP_X);
    expect(normalizeConfig({ markupX: 10_000 }).markupX).toBe(MAX_MARKUP_X);
    expect(normalizeConfig({}).markupX).toBe(DEFAULT_MARKUP_X);
    expect(configuredRate({ markupX: 2.5 })).toEqual({ numerator: 250, denominator: 100 });
  });

  it("configurable margin floor lifts the effective rate and is never below cost", () => {
    // Default floor is the hard minimum (1x) so existing behaviour is unchanged.
    expect(DEFAULT_PLATFORM_CONFIG.minMarkupX).toBe(MIN_MARKUP_X);
    // A stored markup below the floor is clamped UP to the floor by normalizeConfig.
    expect(normalizeConfig({ markupX: 2, minMarkupX: 2.5 }).markupX).toBe(2.5);
    // The floor itself can never drop below raw cost (1x).
    expect(normalizeConfig({ minMarkupX: 0.1 }).minMarkupX).toBe(MIN_MARKUP_X);
    expect(normalizeConfig({ minMarkupX: 500 }).minMarkupX).toBe(MAX_MARKUP_X);
    // Defense in depth: configuredRate lifts a too-low markup to the floor even if it slipped through.
    expect(configuredRate({ markupX: 1.2, minMarkupX: 3 })).toEqual(rateFromMultiplier(3));
    expect(configuredRate({ markupX: 4, minMarkupX: 3 })).toEqual(rateFromMultiplier(4));
    // A charge priced at the floor always covers raw cost.
    const p = MODELS["claude-sonnet-4-6"].pricing;
    const atFloor = computeCharge({ inputTokens: 4000, outputTokens: 4000 }, p, configuredRate({ markupX: 1, minMarkupX: 1.5 }));
    expect(atFloor.userChargeMicro).toBeGreaterThanOrEqual(Math.ceil(atFloor.rawCostMicro * 1.5) - 1);
  });

  it("two concurrent tasks captured at different rates settle independently", () => {
    // Simulates the per-reservation capture: each task holds its own rate; a later rate change
    // (taskB at 5x) does not retroactively change taskA (3x).
    const p = MODELS["claude-haiku-4-5"].pricing;
    const usage = { inputTokens: 8000, outputTokens: 4000 };
    const taskA = computeCharge(usage, p, rateFromMultiplier(3));
    const taskB = computeCharge(usage, p, rateFromMultiplier(5));
    expect(taskA.rawCostNano).toBe(taskB.rawCostNano); // same work, same raw cost
    expect(taskB.userChargeMicro).toBeGreaterThan(taskA.userChargeMicro);
    // Each settles at its own captured ratio (independent of the other).
    expect(Math.round(taskA.userChargeMicro / taskA.rawCostMicro)).toBe(3);
    expect(Math.round(taskB.userChargeMicro / taskB.rawCostMicro)).toBe(5);
    // A swept/failed task (raw back-derived from charged) recovers the raw cost at its own rate.
    const sweptRawA = Math.ceil((taskA.userChargeMicro * rateFromMultiplier(3).denominator) / rateFromMultiplier(3).numerator);
    expect(Math.abs(sweptRawA - taskA.rawCostMicro)).toBeLessThanOrEqual(1);
  });

  it("the sweeper's raw back-derivation inverts the stored rate", () => {
    // charged = ceil(raw * num/den)  ⇒  raw ≈ ceil(charged * den/num)
    const rate = rateFromMultiplier(2.5);
    const charged = applyMultiplier(10_000_000, rate); // 10,000 µ$ raw at 2.5x
    const derivedRawMicro = Math.ceil((charged * rate.denominator) / rate.numerator);
    expect(derivedRawMicro).toBeGreaterThanOrEqual(9_999);
    expect(derivedRawMicro).toBeLessThanOrEqual(10_001);
  });
});

describe("code runner pricing", () => {
  it("charges 3x the Fargate cost per started minute", async () => {
    const { runnerChargeMicro, RUNNER_RAW_MICRO_PER_MINUTE } = await import("./runner.js");
    // Fargate (0.25 vCPU × $0.03238 + 0.5 GB × $0.00356) + public IPv4 $0.005, per hour → per minute
    expect(RUNNER_RAW_MICRO_PER_MINUTE).toBe(Math.ceil(((0.25 * 0.03238 + 0.5 * 0.00356 + 0.005) * 1e6) / 60));
    expect(runnerChargeMicro(1)).toEqual({ rawMicro: 248, chargeMicro: 744 });
    expect(runnerChargeMicro(0.2).chargeMicro).toBe(744);
    expect(runnerChargeMicro(30)).toEqual({ rawMicro: 7440, chargeMicro: 22320 });
    expect(runnerChargeMicro(0)).toEqual({ rawMicro: 0, chargeMicro: 0 });
  });
});

describe("credits and elapsed time (chat footer)", async () => {
  const { formatCredits, formatElapsed } = await import("./money.js");
  it("formats credits (1 credit = $0.01)", () => {
    expect(formatCredits(23_100)).toBe("2.31");
    expect(formatCredits(6_420_000)).toBe("642");
    expect(formatCredits(12_345_000)).toBe("1,235");
    expect(formatCredits(50)).toBe("<0.01");
    expect(formatCredits(0)).toBe("0");
  });
  it("formats elapsed time", () => {
    expect(formatElapsed(16_200)).toBe("16s");
    expect(formatElapsed(125_000)).toBe("2m 05s");
    expect(formatElapsed(3_780_000)).toBe("1h 03m");
  });
});

import { describe, expect, it } from "vitest";
import {
  affordableOutputTokens,
  applyMultiplier,
  computeCharge,
  maxChargeForCall,
  MIN_BALANCE_TO_GENERATE,
  StreamMeter,
} from "./billing.js";
import { formatUsd, ratePerMillion, usd } from "./money.js";
import { MODELS } from "./models.js";
import { enterprisePlan, FREE_SIGNUP_CREDIT, PLANS } from "./plans.js";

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
});

describe("billing: RawCost x 2.5", () => {
  it("Claude Sonnet 4.6: 1k in + 1k out", () => {
    const c = computeCharge({ inputTokens: 1000, outputTokens: 1000 }, MODELS["claude-sonnet-4-6"].pricing);
    // raw = 1000*$3.30/M + 1000*$16.50/M = $0.0198
    expect(c.rawCostNano).toBe(19_800_000);
    expect(c.rawCostMicro).toBe(19_800);
    // user = $0.0198 * 2.5 = $0.0495
    expect(c.userChargeMicro).toBe(49_500);
  });

  it("Claude Haiku 4.5: 12,345 in + 6,789 out", () => {
    const c = computeCharge({ inputTokens: 12_345, outputTokens: 6_789 }, MODELS["claude-haiku-4-5"].pricing);
    // raw = 12345*1100 + 6789*5500 = 13,579,500 + 37,339,500 = 50,919,000 n$
    expect(c.rawCostNano).toBe(50_919_000);
    // *2.5 = 127,297,500 n$ -> 127,298 µ$ (ceil)
    expect(c.userChargeMicro).toBe(127_298);
  });

  it("Nova Micro: tiny calls still round up to at least 1 µ$", () => {
    const c = computeCharge({ inputTokens: 1, outputTokens: 1 }, MODELS["nova-micro"].pricing);
    expect(c.rawCostNano).toBe(35 + 140);
    expect(c.userChargeMicro).toBe(1);
  });

  it("zero usage costs nothing", () => {
    expect(computeCharge({ inputTokens: 0, outputTokens: 0 }, MODELS["claude-opus-4-6"].pricing).userChargeMicro).toBe(0);
  });

  it("multiplier is exactly 2.5x", () => {
    expect(applyMultiplier(1_000_000_000)).toBe(usd(2.5));
    expect(applyMultiplier(4_000)).toBe(10);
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
    // 2k in + 16k out = 2000*3300 + 16000*16500 = 270.6M n$ -> *2.5 = $0.6765
    expect(maxChargeForCall(sonnet, 2000, sonnet.maxOutputTokens)).toBe(676_500);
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
    expect(enterprisePlan(usd(450)).creditsMicro).toBe(usd(450));
  });

  it("enterprise enforces range and step", () => {
    expect(() => enterprisePlan(usd(100))).toThrow();
    expect(() => enterprisePlan(usd(1050))).toThrow();
    expect(() => enterprisePlan(usd(175))).toThrow();
    expect(enterprisePlan(usd(1000)).priceMicro).toBe(usd(1000));
  });
});

describe("model line-up", () => {
  it("exposes exactly 5 models to users and keeps the router hidden", async () => {
    const { SELECTABLE_MODELS, MODELS } = await import("./models.js");
    expect(SELECTABLE_MODELS.map((m) => m.id)).toEqual([
      "claude-opus-4-6",
      "claude-sonnet-4-6",
      "claude-haiku-4-5",
      "llama-4-maverick",
      "nova-pro",
    ]);
    expect(MODELS["nova-micro"].selectable).toBe(false);
  });
});

describe("code runner pricing", () => {
  it("charges 2.5x the Fargate cost per started minute", async () => {
    const { runnerChargeMicro, RUNNER_RAW_MICRO_PER_MINUTE } = await import("./runner.js");
    // Fargate (0.25 vCPU × $0.03238 + 0.5 GB × $0.00356) + public IPv4 $0.005, per hour → per minute
    expect(RUNNER_RAW_MICRO_PER_MINUTE).toBe(Math.ceil(((0.25 * 0.03238 + 0.5 * 0.00356 + 0.005) * 1e6) / 60));
    expect(runnerChargeMicro(1)).toEqual({ rawMicro: 248, chargeMicro: 620 });
    expect(runnerChargeMicro(0.2).chargeMicro).toBe(620);
    expect(runnerChargeMicro(30)).toEqual({ rawMicro: 7440, chargeMicro: 18600 });
    expect(runnerChargeMicro(0)).toEqual({ rawMicro: 0, chargeMicro: 0 });
  });
});

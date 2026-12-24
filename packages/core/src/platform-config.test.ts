import { describe, expect, it } from "vitest";
import { DEFAULT_PLATFORM_CONFIG, effectiveCapMicro, normalizeConfig } from "./platform-config.js";

describe("platform config", () => {
  it("falls back to safe defaults for a missing or partial config", () => {
    expect(normalizeConfig(null)).toEqual(DEFAULT_PLATFORM_CONFIG);
    const c = normalizeConfig({ features: { runner: false } as never });
    expect(c.features).toEqual({ ...DEFAULT_PLATFORM_CONFIG.features, runner: false });
  });

  it("ignores unknown or router-only models in the disabled list", () => {
    expect(normalizeConfig({ disabledModels: ["nova-micro", "made-up", "claude-opus-4-6"] as never }).disabledModels).toEqual(["claude-opus-4-6"]);
  });

  it("a console cap can go below or above the default, never above the ceiling", () => {
    const d = 50_000_000, ceil = 500_000_000;
    expect(effectiveCapMicro(d, ceil, null)).toBe(d);
    expect(effectiveCapMicro(d, ceil, 20)).toBe(20_000_000);
    expect(effectiveCapMicro(d, ceil, 200)).toBe(200_000_000);
    expect(effectiveCapMicro(d, ceil, 5_000)).toBe(ceil);
    expect(effectiveCapMicro(d, ceil, -1)).toBe(d);
    expect(effectiveCapMicro(d, ceil, 0)).toBe(0);
    // A ceiling below the default (misconfigured deploy) never lowers the default.
    expect(effectiveCapMicro(d, 10_000_000, null)).toBe(d);
  });
});

import { rateFor, rateForPlan } from "./platform-config.js";
import { multiplierOf } from "./billing.js";
describe("mode pricing", () => {
  const cfg = normalizeConfig({});
  const x = (plan: string, mode: "fast" | "pro" | "max" | null) => multiplierOf(rateFor(cfg, plan, mode));
  it("Fast 2×, Pro 3×, Max 5× by default; Auto keeps the plan rate", () => {
    expect(x("PRO", "fast")).toBe(2);
    expect(x("PRO", "pro")).toBe(3);
    expect(x("SCALE", "max")).toBe(5);
    expect(x("SCALE", null)).toBe(3);
  });
  it("Free always pays its plan rate", () => {
    expect(x("FREE", null)).toBe(multiplierOf(rateForPlan(cfg, "FREE")));
    expect(x("FREE", "max")).toBe(3);
  });
  it("Pay as you go keeps its premium over plans in every mode", () => {
    expect(x("PAYG", null)).toBe(4);
    expect(x("PAYG", "pro")).toBe(4);
    expect(x("PAYG", "fast")).toBe(2.67); // rates are kept to 2 decimals
  });
  it("a mode markup is never below the margin floor", () => {
    const floored = normalizeConfig({ minMarkupX: 2.5, markupX: 3, modeMarkupX: { fast: 1, pro: 3, max: 5 } });
    expect(floored.modeMarkupX.fast).toBe(2.5);
    expect(multiplierOf(rateFor(floored, "PRO", "fast"))).toBe(2.5);
  });
});

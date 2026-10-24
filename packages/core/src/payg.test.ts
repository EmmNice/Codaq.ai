import { describe, expect, it } from "vitest";
import { computeCharge, multiplierOf } from "./billing.js";
import { defaultPlanModels, PLAN_LIMITS } from "./entitlements.js";
import { getModel } from "./models.js";
import { DEFAULT_PLATFORM_CONFIG, normalizeConfig, rateForPlan } from "./platform-config.js";
import { purchasedCreditKept, validTopUpUsd } from "./plans.js";

describe("pay as you go", () => {
  it("charges PAYG accounts at 4x and every other plan at the plan markup", () => {
    expect(multiplierOf(rateForPlan(DEFAULT_PLATFORM_CONFIG, "PAYG"))).toBe(4);
    for (const plan of ["FREE", "PRO", "SCALE", "TEAM"]) expect(multiplierOf(rateForPlan(DEFAULT_PLATFORM_CONFIG, plan))).toBe(3);
  });

  it("never prices PAYG below the plan markup, even with a bad setting", () => {
    const cfg = normalizeConfig({ markupX: 5, paygMarkupX: 2 });
    expect(cfg.paygMarkupX).toBe(5);
    expect(multiplierOf(rateForPlan(cfg, "PAYG"))).toBe(5);
  });

  it("the same usage costs 4/3 as much on PAYG", () => {
    const sonnet = getModel("claude-sonnet-4-6");
    const usage = { inputTokens: 100_000, outputTokens: 20_000 };
    expect(computeCharge(usage, sonnet.pricing, rateForPlan(DEFAULT_PLATFORM_CONFIG, "PRO")).userChargeMicro).toBe(1_980_000);
    expect(computeCharge(usage, sonnet.pricing, rateForPlan(DEFAULT_PLATFORM_CONFIG, "PAYG")).userChargeMicro).toBe(2_640_000);
  });

  it("includes the agent and the Pro models", () => {
    expect(PLAN_LIMITS.PAYG.agent).toBe(true);
    expect(defaultPlanModels().PAYG).toEqual(defaultPlanModels().PRO);
    expect(defaultPlanModels().FREE).not.toContain("claude-sonnet-4-6");
  });

  it("keeps bought credit: plan credit is spent first", () => {
    expect(purchasedCreditKept(10_000_000, 25_000_000)).toBe(10_000_000);
    expect(purchasedCreditKept(10_000_000, 4_000_000)).toBe(4_000_000);
    expect(purchasedCreditKept(undefined, 4_000_000)).toBe(0);
  });

  it("accepts top-ups from $5 to $500 in whole cents", () => {
    for (const ok of [5, 500, 12.5]) expect(validTopUpUsd(ok)).toBe(true);
    for (const bad of [4.99, 501, 10.001]) expect(validTopUpUsd(bad)).toBe(false);
  });
});

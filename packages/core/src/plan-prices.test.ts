import { describe, expect, it } from "vitest";
import { buildAppConfig } from "./app-config.js";
import { defaultPlanPrices, normalizePlanPrices, PLANS, plansWith } from "./plans.js";
import { normalizeConfig } from "./platform-config.js";
import { periodCreditsMicro, periodPriceMinor, planCreditLine } from "./subscriptions.js";

const prices = { ...defaultPlanPrices(), PRO: { priceUsd: 25, creditUsd: 22 } };

describe("plan prices set by staff", () => {
  it("changes nothing until staff save prices", () => {
    expect(normalizeConfig({}).planPrices).toBeNull();
    expect(plansWith(null)).toBe(PLANS);
  });

  it("sells at the saved price and credit, with matching wording", () => {
    const plans = plansWith(prices);
    expect(periodPriceMinor("PRO", "month", "USD", 1, plans)).toBe(2500);
    expect(plans.PRO.features).toContain("$22.00 AI credits every month");
    expect(planCreditLine("PRO", "month", (m) => `${m / 1e6}`, plans)).toBe("22 AI credits / month");
    expect(plans.SCALE).toEqual(PLANS.SCALE);
  });

  it("keeps a subscriber's own credit", () => {
    expect(periodCreditsMicro("PRO", "month")).toBe(PLANS.PRO.creditsMicro);
    expect(periodCreditsMicro("PRO", "year", 22_000_000)).toBe(264_000_000);
  });

  it("cleans bad values", () => {
    const n = normalizePlanPrices({ PRO: { priceUsd: -3, creditUsd: Number.NaN } });
    expect(n?.PRO).toEqual({ priceUsd: 1, creditUsd: 20 });
    expect(n?.TEAM).toEqual(defaultPlanPrices().TEAM);
  });

  it("reaches the apps through the public config", () => {
    const c = buildAppConfig({ features: normalizeConfig({}).features, maintenanceMessage: "", supportEmail: "a@b.co", planPrices: prices });
    expect(c.plans.PRO.priceMicro).toBe(25_000_000);
  });
});

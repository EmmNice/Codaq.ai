import { describe, expect, it } from "vitest";
import { computeCharge, rateFromMultiplier } from "./billing.js";
import {
  appErrorSignature,
  DEFAULT_MONITORING_POLICY,
  groupErrors,
  incidentHeadline,
  isNoise,
  monitoringPrompt,
  monitoringRate,
  normalizeMonitoringPolicy,
  normalizeMonitoringSettings,
  pickMonitoringModel,
  shouldOpenIncident,
} from "./monitoring.js";
import { normalizeConfig } from "./platform-config.js";

describe("monitoring price", () => {
  it("charges the plan's normal rate times the multiplier", () => {
    const rate = monitoringRate(rateFromMultiplier(3), { priceMultiplier: 4 });
    expect(rate).toEqual({ numerator: 1200, denominator: 100 });
    const pricing = { input: 3_000, output: 15_000 } as never;
    const normal = computeCharge({ inputTokens: 10_000, outputTokens: 1_000 }, pricing, rateFromMultiplier(3)).userChargeMicro;
    const agent = computeCharge({ inputTokens: 10_000, outputTokens: 1_000 }, pricing, rate).userChargeMicro;
    expect(agent).toBe(normal * 4);
  });

  it("keeps the multiplier inside its limits", () => {
    expect(monitoringRate(rateFromMultiplier(3), { priceMultiplier: 0 }).numerator).toBe(300);
    expect(monitoringRate(rateFromMultiplier(3), { priceMultiplier: 50 }).numerator).toBe(3000);
    expect(monitoringRate(rateFromMultiplier(3), { priceMultiplier: Number.NaN }).numerator).toBe(1200);
  });

  it("is part of the platform config with safe defaults", () => {
    expect(normalizeConfig({}).monitoringAgent).toEqual(DEFAULT_MONITORING_POLICY);
    expect(normalizeConfig({ monitoringAgent: { priceMultiplier: 6 } as never }).monitoringAgent.priceMultiplier).toBe(6);
    expect(normalizeMonitoringPolicy({ priceMultiplier: -1, defaultMaxFixesPerDay: 2.6 })).toMatchObject({ priceMultiplier: 1, defaultMaxFixesPerDay: 3 });
  });
});

describe("project settings", () => {
  it("is off until the owner turns it on, with the policy's defaults", () => {
    expect(normalizeMonitoringSettings(undefined)).toEqual({ enabled: false, autoPublish: false, dailyBudgetUsd: 5, maxFixesPerDay: 3 });
    expect(normalizeMonitoringSettings({ enabled: true, dailyBudgetUsd: 1000 }).dailyBudgetUsd).toBe(100);
  });
});

describe("errors", () => {
  it("treats the same error with different values as one problem", () => {
    expect(appErrorSignature("Cannot read properties of undefined (reading 'name') at line 42")).toBe(appErrorSignature("Cannot read properties of undefined (reading 'email') at line 7"));
    expect(appErrorSignature("Order 5f3a9c0d1e not found")).toBe(appErrorSignature("Order 77aa00bb11 not found"));
    expect(appErrorSignature("x is not a function")).not.toBe(appErrorSignature("y is not defined"));
  });

  it("ignores errors from the visitor's browser", () => {
    expect(isNoise("ResizeObserver loop limit exceeded")).toBe(true);
    expect(isNoise("Script error.")).toBe(true);
    expect(isNoise("TypeError: items.map is not a function")).toBe(false);
  });

  it("groups samples, most frequent first", () => {
    const g = groupErrors([
      { message: "a is not defined", at: "2026-01-01T00:00:01Z", path: "/" },
      { message: "TypeError: items.map is not a function", at: "2026-01-01T00:00:02Z", path: "/shop" },
      { message: "TypeError: items.map is not a function", at: "2026-01-01T00:00:03Z", path: "/shop" },
      { message: "ResizeObserver loop limit exceeded", at: "2026-01-01T00:00:04Z" },
    ]);
    expect(g.map((x) => [x.message, x.count])).toEqual([
      ["TypeError: items.map is not a function", 2],
      ["a is not defined", 1],
    ]);
    expect(g[0]).toMatchObject({ firstAt: "2026-01-01T00:00:02Z", lastAt: "2026-01-01T00:00:03Z", path: "/shop" });
  });
});

describe("opening an incident", () => {
  const settings = normalizeMonitoringSettings({ enabled: true });
  const base = { group: { signature: "s", count: 3 }, handled: new Set<string>(), fixesToday: 0, spentTodayMicro: 0, settings, taskRunning: false };

  it("opens for a repeated new error", () => expect(shouldOpenIncident(base).open).toBe(true));
  it("waits for a second occurrence", () => expect(shouldOpenIncident({ ...base, group: { signature: "s", count: 1 } })).toMatchObject({ open: false, reason: "seen only once so far" }));
  it("doesn't handle the same error twice", () => expect(shouldOpenIncident({ ...base, handled: new Set(["s"]) }).open).toBe(false));
  it("respects the daily fix limit", () => expect(shouldOpenIncident({ ...base, fixesToday: 3 }).reason).toMatch(/3 fixes/));
  it("respects the daily budget", () => expect(shouldOpenIncident({ ...base, spentTodayMicro: 5_000_000 }).reason).toMatch(/\$5/));
  it("never runs alongside another task", () => expect(shouldOpenIncident({ ...base, taskRunning: true }).open).toBe(false));
  it("does nothing when monitoring is off", () => expect(shouldOpenIncident({ ...base, settings: { ...settings, enabled: false } }).open).toBe(false));
});

describe("model and wording", () => {
  it("uses the strongest reachable Claude 5 model, else Sonnet 4.6", () => {
    expect(pickMonitoringModel(() => false)).toBe("claude-sonnet-4-6");
    expect(pickMonitoringModel((id) => id === "claude-sonnet-5-5")).toBe("claude-sonnet-5-5");
    expect(pickMonitoringModel(() => true)).toBe("claude-opus-5-5");
  });

  it("puts the error after the fix marker", () => {
    const p = monitoringPrompt({ message: "x is not defined", path: "/", count: 4, firstAt: "a", lastAt: "b" });
    expect(p.split("\n\nError to fix:\n")[1]).toMatch(/^x is not defined\nPage: \/\. Seen 4 times/);
  });

  it("describes each outcome in one line", () => {
    expect(incidentHeadline({ status: "published", message: "x is not defined" })).toBe("Fixed and published: x is not defined");
    expect(incidentHeadline({ status: "held", message: "y".repeat(100) })).toMatch(/^A fix didn't pass its checks: y{67}…$/);
  });
});

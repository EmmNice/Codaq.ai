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

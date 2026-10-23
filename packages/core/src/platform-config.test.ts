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

  it("can lower a spend cap but never raise it above the deployed hard cap", () => {
    expect(effectiveCapMicro(50_000_000, null)).toBe(50_000_000);
    expect(effectiveCapMicro(50_000_000, 20)).toBe(20_000_000);
    expect(effectiveCapMicro(50_000_000, 500)).toBe(50_000_000);
    expect(effectiveCapMicro(50_000_000, -1)).toBe(50_000_000);
    expect(effectiveCapMicro(50_000_000, 0)).toBe(0);
  });
});

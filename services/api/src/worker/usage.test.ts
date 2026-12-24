import { describe, expect, it } from "vitest";
import { resolveBilledUsage } from "./usage.js";

const estimate = { inputTokens: 1200, outputTokens: 800 };

describe("resolveBilledUsage", () => {
  it("bills exactly what Bedrock reports when plausible", () => {
    const reported = { inputTokens: 1100, outputTokens: 750 };
    expect(resolveBilledUsage({ reported, producedOutput: true, failedBeforeOutput: false, estimate })).toBe(reported);
  });

  it("bills nothing when the request failed before any output", () => {
    expect(resolveBilledUsage({ reported: null, producedOutput: false, failedBeforeOutput: true, estimate })).toEqual({ inputTokens: 0, outputTokens: 0 });
  });

  it("never bills zero for real output (missing or zeroed usage)", () => {
    expect(resolveBilledUsage({ reported: { inputTokens: 0, outputTokens: 0 }, producedOutput: true, failedBeforeOutput: false, estimate })).toEqual(estimate);
    expect(resolveBilledUsage({ reported: null, producedOutput: true, failedBeforeOutput: false, estimate })).toEqual(estimate);
    expect(resolveBilledUsage({ reported: { inputTokens: 1500, outputTokens: 0 }, producedOutput: true, failedBeforeOutput: false, estimate })).toEqual({
      inputTokens: 1500,
      outputTokens: 800,
    });
  });
});

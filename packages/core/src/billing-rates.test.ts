import { describe, expect, it } from "vitest";
import { rawCostNano, rawCostNanoDetailed } from "./billing.js";
import { DIRECT_PRICING, MODEL_ENDPOINTS } from "./endpoints.js";

const usage = (inputTokens: number, cacheReadTokens = 0) => ({ inputTokens, outputTokens: 0, cacheReadTokens });

describe("cache and long-prompt prices", () => {
  it("uses a model's own cache-read price, else a tenth of input", () => {
    const sonnet = DIRECT_PRICING["claude-sonnet-5-6"]!;
    expect(rawCostNanoDetailed(usage(0, 1000), sonnet)).toBe(1000 * sonnet.input * 0.05);
    const older = DIRECT_PRICING["claude-sonnet-4-6"]!;
    expect(rawCostNanoDetailed(usage(0, 1000), older)).toBe(1000 * older.input * 0.1);
  });
  it("charges Haiku 5.5 the long rate only above 100k prompt tokens", () => {
    const haiku = DIRECT_PRICING["claude-haiku-5-5"]!;
    expect(rawCostNanoDetailed(usage(100_000), haiku)).toBe(100_000 * haiku.input);
    expect(rawCostNanoDetailed(usage(100_001), haiku)).toBe(100_001 * haiku.long!.input);
  });
  it("prices Opus 5 on Bedrock like the other Opus models", () => {
    expect(MODEL_ENDPOINTS["claude-opus-5"].pricing).toEqual(MODEL_ENDPOINTS["claude-opus-4-8"].pricing);
  });
});

describe("long prompts without caching", () => {
  it("also pay the long rate", () => {
    const haiku = DIRECT_PRICING["claude-haiku-5-5"]!;
    expect(rawCostNano({ inputTokens: 150_000, outputTokens: 0 }, haiku)).toBe(150_000 * haiku.long!.input);
  });
});

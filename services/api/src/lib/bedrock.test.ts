import { describe, expect, it } from "vitest";
import { globalProfileOf, isDailyQuotaError } from "./bedrock.js";

describe("daily quota fallback to the global profile", () => {
  it("recognises the daily-quota throttle, not ordinary throttling", () => {
    expect(isDailyQuotaError({ name: "ThrottlingException", message: "Too many tokens per day, please wait before trying again." })).toBe(true);
    expect(isDailyQuotaError({ name: "ThrottlingException", message: "Too many requests, please wait before trying again." })).toBe(false);
    expect(isDailyQuotaError({ name: "ValidationException", message: "per day" })).toBe(false);
  });
  it("maps US profiles to global ones and leaves others alone", () => {
    expect(globalProfileOf("us.anthropic.claude-sonnet-4-6")).toBe("global.anthropic.claude-sonnet-4-6");
    expect(globalProfileOf("amazon.nova-micro-v1:0")).toBeNull();
    expect(globalProfileOf(undefined)).toBeNull();
  });
});

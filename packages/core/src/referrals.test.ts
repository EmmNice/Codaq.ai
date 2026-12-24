import { describe, expect, it } from "vitest";
import { maskEmail, newReferralCode, normalizeReferralCode, REFERRAL, REFERRAL_CODE_PATTERN, referralLink } from "./referrals.js";

describe("referral codes", () => {
  it("are 10 readable characters and unique in practice", () => {
    const seen = new Set(Array.from({ length: 5000 }, () => newReferralCode()));
    expect(seen.size).toBe(5000);
    for (const c of seen) expect(c).toMatch(REFERRAL_CODE_PATTERN);
  });
  it("normalize what people type (case, spaces, dashes, O/0 and I/L/1) and reject junk", () => {
    expect(normalizeReferralCode(" ab3d-efgh 9k ")).toBe("AB3DEFGH9K");
    expect(normalizeReferralCode("AB0DEFGHOK")).toBe("AB0DEFGH0K");
    expect(normalizeReferralCode("ABIDEFGHLK")).toBe("AB1DEFGH1K");
    expect(normalizeReferralCode("short")).toBeNull();
    expect(normalizeReferralCode("<script>")).toBeNull();
    expect(normalizeReferralCode(42)).toBeNull();
  });
  it("build the sign-up link", () => {
    expect(referralLink("https://getcodaq.com/", "AB3DEFGH9K")).toBe("https://getcodaq.com/signup?ref=AB3DEFGH9K");
  });
  it("mask emails for the dashboard", () => {
    expect(maskEmail("ada.obi@gmail.com")).toBe("a***i@gmail.com");
    expect(maskEmail("jo@x.ng")).toBe("j*@x.ng");
  });
  it("pays a fixed $10", () => expect(REFERRAL.rewardMicro).toBe(10_000_000));
});

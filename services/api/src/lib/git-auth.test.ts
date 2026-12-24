import { describe, expect, it } from "vitest";

process.env.ALLOWED_ORIGINS = "https://d2yvy815ljuq3n.cloudfront.net,http://localhost:3000";
process.env.PUBLIC_SITE_URL = "https://getcodaq.com";
const { callbackUrl } = await import("./git-auth.js");

describe("sign-in callback", () => {
  it("sends people back only to Codaq's own sites", () => {
    expect(callbackUrl("github", "https://d2yvy815ljuq3n.cloudfront.net")).toBe("https://d2yvy815ljuq3n.cloudfront.net/integrations/github/callback");
    expect(callbackUrl("gitlab", "https://getcodaq.com/")).toBe("https://getcodaq.com/integrations/gitlab/callback");
    expect(() => callbackUrl("github", "https://evil.example")).toThrow();
    expect(() => callbackUrl("github", undefined)).toThrow();
  });
});

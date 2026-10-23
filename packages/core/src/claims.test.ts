import { describe, expect, it } from "vitest";
import { unverifiedClaims } from "./claims.js";

describe("unverified claims", () => {
  it.each([
    ["I tested the checkout flow and it works.", "claims it ran tests"],
    ["All tests pass.", "claims it ran tests"],
    ["Your app is now live at codaq.app.", "claims a deployment"],
    ["The project builds successfully.", "claims the build/check passed"],
    ["I ran the server and the endpoint responds.", "claims it ran the code"],
    ["Everything works perfectly now.", "claims it works"],
  ])("flags %j", (text, label) => {
    expect(unverifiedClaims(text)).toContain(label);
  });

  it.each([
    "I added a pricing page and linked it from the navbar. Open Pricing in the preview to try it.",
    "To test this locally, run npm test.",
    "Once you deploy, set STRIPE_SECRET_KEY in your provider.",
    "Hi! What would you like to build today?",
  ])("does not flag honest text %j", (text) => {
    expect(unverifiedClaims(text)).toEqual([]);
  });
});

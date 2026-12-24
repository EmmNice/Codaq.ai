import { describe, expect, it } from "vitest";
import {
  BUSINESS_FILE,
  businessFileContent,
  cleanDetails,
  detailsFromPrompt,
  looksLikeBusinessSite,
  missingKeyDetails,
  PLACEHOLDER_BUSINESS,
  readBusinessFile,
  updateBusinessFile,
  withPlaceholders,
} from "./business-details.js";

describe("business details", () => {
  it("recognises builds of a business's own website", () => {
    expect(looksLikeBusinessSite("Build a website for my bakery in London")).toBe(true);
    expect(looksLikeBusinessSite("Create a landing page for a dental clinic")).toBe(true);
    expect(looksLikeBusinessSite("Build a todo app with dark mode")).toBe(false);
    expect(looksLikeBusinessSite("Make a dashboard that charts my sales CSV")).toBe(false);
  });

  it("takes details the user already gave from the request", () => {
    const d = detailsFromPrompt("Build a website for Ada's Bakery at 12 Market Street, Bristol. Call us on +44 117 496 0000 or hello@adasbakery.co.uk");
    expect(d).toMatchObject({ brandName: "Ada's Bakery", address: "12 Market Street, Bristol", phone: "+44 117 496 0000", email: "hello@adasbakery.co.uk" });
    expect(detailsFromPrompt('A site for my bakery called "The Rolling Pin"').brandName).toBe("The Rolling Pin");
    expect(missingKeyDetails(detailsFromPrompt("Build a website for my bakery"))).toEqual(["brandName", "address", "phone"]);
  });

  it("fills only what's missing with placeholders and lists them", () => {
    const b = withPlaceholders({ brandName: "  Crumbs  ", phone: "not a phone", email: "x@y.io" });
    expect(b.details).toEqual({ ...PLACEHOLDER_BUSINESS, brandName: "Crumbs", email: "x@y.io" });
    expect(b.placeholders).toEqual(["address", "phone", "hours"]);
  });

  it("round-trips the single config file and replaces placeholders with real values", () => {
    const files = { [BUSINESS_FILE]: businessFileContent(withPlaceholders({ brandName: "Crumbs" })) };
    expect(readBusinessFile(files)?.placeholders).toEqual(["address", "phone", "email", "hours"]);
    const next = { [BUSINESS_FILE]: updateBusinessFile(files, { phone: "020 7946 0000", address: "1 High Street, Leeds" }) };
    const r = readBusinessFile(next)!;
    expect(r.details).toMatchObject({ brandName: "Crumbs", phone: "020 7946 0000", address: "1 High Street, Leeds" });
    expect(r.placeholders).toEqual(["email", "hours"]);
    expect(readBusinessFile({ [BUSINESS_FILE]: "{oops" })).toBeNull();
    expect(readBusinessFile({})).toBeNull();
  });

  it("cleans user input: control characters, lengths, unknown fields", () => {
    expect(cleanDetails({ brandName: "A\u0000B\nC", evil: "x", address: "x".repeat(500) })).toEqual({ brandName: "A B C", address: "x".repeat(200) });
  });
});

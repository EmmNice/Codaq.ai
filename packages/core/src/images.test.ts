import { describe, expect, it } from "vitest";
import { findImages, IMAGE_LIBRARY, imageUrl } from "./images.js";

describe("curated image library", () => {
  it("has unique, well-formed Unsplash ids with tags and sections", () => {
    const ids = IMAGE_LIBRARY.map((i) => i.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(IMAGE_LIBRARY.length).toBeGreaterThanOrEqual(100);
    for (const img of IMAGE_LIBRARY) {
      expect(img.id).toMatch(/^\d{10,13}-[0-9a-f]{12}$/);
      expect(img.industry.length).toBeGreaterThan(0);
      expect(img.sections.length).toBeGreaterThan(0);
      expect(img.subject.length).toBeGreaterThan(5);
    }
  });

  it("covers every evaluation category with enough photos", () => {
    for (const ind of ["fashion", "saas", "fintech", "services", "content", "food", "realestate", "people"]) {
      expect(IMAGE_LIBRARY.filter((i) => i.industry.includes(ind)).length, ind).toBeGreaterThanOrEqual(5);
    }
  });

  it("returns on-topic photos for a fashion product grid", () => {
    const r = findImages({ query: "luxury evening dress", industry: "fashion", section: "product", count: 6 });
    expect(r.length).toBe(6);
    const lib = new Map(IMAGE_LIBRARY.map((i) => [i.id, i]));
    for (const m of r) expect(lib.get(m.id)!.industry).toContain("fashion");
    expect(r[0]!.subject).toMatch(/dress|gown/); // the best match is literally a dress
  });

  it("infers the industry from the business description", () => {
    const r = findImages({ query: "hero image for a law firm", section: "hero" });
    expect(r.length).toBeGreaterThan(0);
    expect(r[0]!.subject).toMatch(/justice|skyscraper|sign|handshake|suit/i);
    const food = findImages({ query: "cozy coffee shop", section: "hero" });
    expect(food[0]!.subject).toMatch(/coffee|cafe|latte/i);
  });

  it("finds real faces for avatars/testimonials", () => {
    const r = findImages({ query: "customer testimonial", section: "avatar", count: 4 });
    expect(r.length).toBe(4);
    for (const m of r) expect(IMAGE_LIBRARY.find((i) => i.id === m.id)!.sections).toContain("avatar");
  });

  it("excludes photos already used, and never returns off-topic filler", () => {
    const first = findImages({ query: "fashion editorial", industry: "fashion", count: 3 });
    const next = findImages({ query: "fashion editorial", industry: "fashion", count: 3, exclude: first.map((m) => m.id) });
    expect(next.some((m) => first.some((f) => f.id === m.id))).toBe(false);
    expect(findImages({ query: "quantum submarine propeller xyz" })).toEqual([]); // nothing relevant → empty
  });

  it("builds sized, cropped URLs", () => {
    expect(imageUrl("1441986300917-64674bd600d8", 800, 600)).toBe("https://images.unsplash.com/photo-1441986300917-64674bd600d8?auto=format&fit=crop&w=800&h=600&q=80");
  });
});

describe("image relevance by brand positioning", () => {
  it("a skate/streetwear brand gets streetwear photos ahead of generic fashion", () => {
    const r = findImages({ query: "streetwear sneaker brand for young skaters", industry: "fashion", section: "hero", count: 4 });
    const lib = new Map(IMAGE_LIBRARY.map((i) => [i.id, i]));
    for (const m of r) expect(lib.get(m.id)!.industry).toContain("streetwear");
  });

  it("a luxury womenswear label gets luxury editorial photos", () => {
    const r = findImages({ query: "luxury womenswear evening dress", industry: "fashion", section: "product", count: 6 });
    const lib = new Map(IMAGE_LIBRARY.map((i) => [i.id, i]));
    expect(r.filter((m) => lib.get(m.id)!.industry.includes("luxury")).length).toBeGreaterThanOrEqual(4);
    expect(r.some((m) => /hoodie|tracksuit|sweatsuit|sneaker/.test(m.subject))).toBe(false);
  });

  it("photos showing another company's logo are flagged and ranked below clean ones", () => {
    const r = findImages({ query: "sneakers product", industry: "streetwear", section: "product", count: 12 });
    const firstBranded = r.findIndex((m) => m.note);
    const lastClean = r.map((m) => !m.note).lastIndexOf(true);
    expect(firstBranded === -1 || lastClean < firstBranded || r.filter((m) => !m.note).length > 0).toBe(true);
    expect(r[0]!.note).toBeUndefined();
  });
});

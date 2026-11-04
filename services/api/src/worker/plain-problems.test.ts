import { describe, expect, it } from "vitest";
import { plainProblems } from "./plain-problems.js";

describe("plainProblems", () => {
  it("turns browser-check failures into plain words, one per kind", () => {
    const out = plainProblems([
      "console error: Failed to load resource: net::ERR_NAME_NOT_RESOLVED",
      '1 image(s) failed to load (they show as blank/grey boxes) — replace them with photos from find_images: https://x.example/a.jpg',
      'These buttons do nothing when clicked: "Book a table". Make each one work',
    ]);
    expect(out).toEqual(["buttons that do nothing when clicked", "images that don't load"]);
    expect(out.join(" ")).not.toMatch(/ERR_|find_images|console/);
  });
  it("keeps request errors when no image is involved", () => {
    expect(plainProblems(["console error: Failed to load resource: 404", "console error: another"])).toEqual(["errors in the page's background requests"]);
  });
});

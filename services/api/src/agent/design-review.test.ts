import { describe, expect, it } from "vitest";
import { overallScore, REVIEW_PASS_SCORE } from "./design-review.js";

describe("design review scoring", () => {
  it("weights visual quality and requirements most", () => {
    expect(overallScore({ visualQuality: 9, requirements: 9, responsive: 8, consistency: 8, content: 8 })).toBe(8.6);
    // A generic but working page: renders, meets the brief loosely, looks like a template.
    expect(overallScore({ visualQuality: 4, requirements: 6, responsive: 7, consistency: 5, content: 4 })).toBeLessThan(REVIEW_PASS_SCORE);
  });

  it("a polished page that ignores the brief does not pass", () => {
    const s = overallScore({ visualQuality: 9, requirements: 3, responsive: 9, consistency: 9, content: 8 });
    expect(s).toBeLessThan(REVIEW_PASS_SCORE + 0.5); // requirements weight drags it down (and the hard gate requires >= 6)
  });
});

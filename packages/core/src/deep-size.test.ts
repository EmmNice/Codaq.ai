import { describe, expect, it } from "vitest";
import { estimateSize } from "./phases.js";

describe("deep build: large products without a feature list", () => {
  it("plans a short fintech or marketplace request in phases", () => {
    for (const p of ["Build me a fintech app", "Create a marketplace for farmers", "Make a school management system"]) {
      expect(estimateSize(p).large).toBe(false);
      const deep = estimateSize(p, 0, { deep: true });
      expect(deep.large).toBe(true);
      expect(deep.modules.length).toBeGreaterThanOrEqual(5);
    }
  });

  it("leaves pages, existing apps and questions alone", () => {
    for (const p of ["Build a landing page for my fintech", "Make a logo for a marketplace", "What is a fintech app?", "Build a todo app"]) {
      expect(estimateSize(p, 0, { deep: true }).large).toBe(false);
    }
    expect(estimateSize("Create a wallet page", 30, { deep: true }).large).toBe(false);
  });
});

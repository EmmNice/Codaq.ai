import { describe, expect, it } from "vitest";
import { parseDefects, type VisualDefect } from "./visual-defects.js";
import { actionableDefects, healFailures, HEAL_MAX_DIFF_RATIO, judgeHeal } from "./visual-heal.js";

const d = (over: Partial<VisualDefect> = {}): VisualDefect => ({ kind: "text_wrap", severity: "medium", confidence: 0.8, viewport: "mobile", where: "the 'Get started' button", fix: "add whitespace-nowrap", ...over });

describe("parseDefects", () => {
  it("keeps well-formed known defects and drops taste, unknown kinds and junk", () => {
    const text = `Here you go: {"defects":[
      {"kind":"text_wrap","severity":"high","confidence":0.9,"viewport":"mobile","where":"Pricing 'Get started'","fix":"whitespace-nowrap"},
      {"kind":"colour_preference","severity":"low","confidence":0.9,"viewport":"desktop","where":"hero","fix":"use blue"},
      {"kind":"overlap","severity":"medium","confidence":2,"viewport":"desktop","where":"nav","fix":"x"},
      "nonsense"
    ]}`;
    expect(parseDefects(text)).toEqual([{ kind: "text_wrap", severity: "high", confidence: 0.9, viewport: "mobile", where: "Pricing 'Get started'", fix: "whitespace-nowrap" }]);
    expect(parseDefects('{"defects":[]}')).toEqual([]);
    expect(parseDefects("no json")).toBeNull();
    expect(parseDefects('{"defects":"x"}')).toBeNull();
  });
});

describe("heal items", () => {
  it("only confident medium/high defects count, high first", () => {
    const list = actionableDefects([d({ severity: "low" }), d({ confidence: 0.5 }), d({ severity: "medium", where: "m" }), d({ severity: "high", where: "h" })]);
    expect(list.map((x) => x.where)).toEqual(["h", "m"]);
  });

  it("puts exact DOM findings first and caps the list", () => {
    const items = healFailures([d(), d({ where: "b" }), d({ where: "c" }), d({ where: "e" })], { desktop: [{ kind: "clipped", text: "Total due" }], mobile: [{ kind: "wrapped", text: "Sign up" }] });
    expect(items).toHaveLength(5);
    expect(items[0]).toMatch(/desktop.*"Total due" is cut off/);
    expect(items[1]).toMatch(/mobile \(390px\).*"Sign up" breaks onto several lines/);
    expect(items[2]).toMatch(/text wraps where it shouldn't — the 'Get started' button\. Smallest fix: add whitespace-nowrap/);
    expect(healFailures([], { desktop: [], mobile: [] })).toEqual([]);
  });
});

describe("judgeHeal", () => {
  const before = { failures: [], defectCount: 3 };
  it("accepts a fix with fewer defects, no new failures and a small visual change", () => {
    expect(judgeHeal(before, { failures: [], defectCount: 0, diffRatio: 0.04 })).toEqual({ verdict: "accept", reason: "all visual defects fixed" });
    expect(judgeHeal(before, { failures: [], defectCount: 1, diffRatio: null })).toMatchObject({ verdict: "accept", reason: "fixed 2 of 3 visual defects" });
  });
  it("reverts when the fix broke something, redesigned the page or didn't help", () => {
    expect(judgeHeal(before, { failures: ["runtime error: x is not defined"], defectCount: 0, diffRatio: 0.01 })).toMatchObject({ verdict: "revert", reason: expect.stringMatching(/new problems/) });
    expect(judgeHeal(before, { failures: [], defectCount: 0, diffRatio: HEAL_MAX_DIFF_RATIO + 0.1 })).toMatchObject({ verdict: "revert", reason: expect.stringMatching(/changed 45% of the page/) });
    expect(judgeHeal(before, { failures: [], defectCount: 3, diffRatio: 0.02 })).toMatchObject({ verdict: "revert", reason: expect.stringMatching(/still there/) });
    // failures that already existed before the heal don't count against it
    expect(judgeHeal({ failures: ["old"], defectCount: 2 }, { failures: ["old"], defectCount: 1, diffRatio: 0.1 })).toMatchObject({ verdict: "accept" });
  });
});

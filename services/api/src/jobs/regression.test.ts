import { describe, expect, it, vi } from "vitest";

vi.mock("../lib/env.js", () => ({ env: { tableName: "t", stage: "dev" } }));
vi.mock("../lib/db.js", () => ({ ddb: { send: async () => ({}) }, nowIso: () => "2026-10-23T00:00:00.000Z" }));

describe("regression runs", () => {
  it("the quick set is a strict subset of the full set and covers the recent fixes", async () => {
    const { casesFor } = await import("./regression.js");
    const full = casesFor("full").map((c) => c.id);
    const quick = casesFor("quick").map((c) => c.id);
    expect(quick.length).toBeGreaterThan(5);
    expect(quick.length).toBeLessThan(full.length);
    expect(quick.every((id) => full.includes(id))).toBe(true);
    expect(quick).toEqual(expect.arrayContaining(["scope-preexisting", "scope-readonly", "confidential-suppliers"]));
    // Full builds and backend runs are slow and cost dollars: never in the after-deploy check.
    expect(quick).not.toContain("new-tip");
    expect(quick).not.toContain("run-python");
  });
  it("case ids are unique", async () => {
    const { casesFor } = await import("./regression.js");
    const ids = casesFor("full").map((c) => c.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
  it("a regression is a case that passed last time and fails now", async () => {
    const { regressions } = await import("./regression.js");
    const prev = { results: [{ id: "a", passed: true }, { id: "b", passed: false }, { id: "c", passed: true }] };
    expect(regressions(prev, [{ id: "a", passed: false }, { id: "b", passed: false }, { id: "c", passed: true }, { id: "d", passed: false }])).toEqual(["a"]);
    expect(regressions(undefined, [{ id: "a", passed: false }])).toEqual([]);
  });
});

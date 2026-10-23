import { describe, expect, it } from "vitest";
import { mergeTaskChanges } from "./merge.js";

describe("three-way merge of agent changes (E5)", () => {
  const base = { "a.js": "a0", "b.js": "b0", "c.js": "c0" };

  it("applies the task's changes when nobody else edited", () => {
    const r = mergeTaskChanges(base, { ...base, "a.js": "a1", "new.js": "n" }, base);
    expect(r.files).toEqual({ "a.js": "a1", "b.js": "b0", "c.js": "c0", "new.js": "n" });
    expect(r.conflicts).toEqual([]);
  });

  it("keeps a user edit to a file the task didn't touch", () => {
    const r = mergeTaskChanges(base, { ...base, "a.js": "a1" }, { ...base, "b.js": "USER" });
    expect(r.files["a.js"]).toBe("a1");
    expect(r.files["b.js"]).toBe("USER");
    expect(r.conflicts).toEqual([]);
  });

  it("keeps the user's version of a file both changed, and reports the conflict", () => {
    const r = mergeTaskChanges(base, { ...base, "a.js": "AGENT" }, { ...base, "a.js": "USER" });
    expect(r.files["a.js"]).toBe("USER");
    expect(r.conflicts).toEqual(["a.js"]);
  });

  it("keeps a file the user created during the task", () => {
    const r = mergeTaskChanges(base, base, { ...base, "mine.js": "x" });
    expect(r.files["mine.js"]).toBe("x");
  });

  it("applies the task's deletes, but not over a user edit", () => {
    const ours = { "b.js": "b0", "c.js": "c0" }; // task deleted a.js and…
    const r1 = mergeTaskChanges(base, ours, base);
    expect("a.js" in r1.files).toBe(false);
    const r2 = mergeTaskChanges(base, ours, { ...base, "a.js": "USER" });
    expect(r2.files["a.js"]).toBe("USER");
    expect(r2.conflicts).toEqual(["a.js"]);
  });

  it("doesn't resurrect a file the user deleted that the task left alone", () => {
    const { "c.js": _c, ...theirs } = base;
    const r = mergeTaskChanges(base, { ...base, "a.js": "a1" }, theirs);
    expect("c.js" in r.files).toBe(false);
  });
});

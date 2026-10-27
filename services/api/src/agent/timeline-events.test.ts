import { applyStep, type TimelineItem } from "@codaq/core";
import { describe, expect, it } from "vitest";
import { compactTimeline, stepsFor, toolDetail, toolLabel } from "./timeline-events.js";

const counter = () => {
  let n = 0;
  return () => `s${++n}`;
};

describe("stepsFor", () => {
  it("splits a turn into reasoning and narration, never the plan", () => {
    const steps = stepsFor({ kind: "text", text: "<thinking>Hero first.</thinking><plan>\n- Design: x\n</plan>I'll build the hero section." }, counter());
    expect(steps).toEqual([
      { kind: "think", id: "s1", text: "Hero first." },
      { kind: "say", id: "s2", text: "I'll build the hero section." },
    ]);
  });

  it("pairs tool_start and tool_end by the tool call id, with the command and its output", () => {
    const seq = counter();
    let t: TimelineItem[] = [];
    for (const s of stepsFor({ kind: "tool_start", id: "tu1", tool: "run_command", input: { command: "npm test" } }, seq)) t = applyStep(t, s);
    expect(t[0]).toMatchObject({ kind: "tool", status: "running", label: "Running npm test" });
    for (const s of stepsFor({ kind: "tool_end", id: "tu1", tool: "run_command", ok: true, input: { command: "npm test" }, result: { ok: true, exitCode: 0, stdout: "3 passed", stderr: "" } }, seq)) t = applyStep(t, s);
    expect(t).toHaveLength(1);
    expect(t[0]).toMatchObject({ status: "ok", label: "Ran npm test", hasDetail: true, detail: { command: "npm test", output: "3 passed", exitCode: 0 } });
  });

  it("reasoning events become thoughts", () => {
    expect(stepsFor({ kind: "thinking", text: "Consider the grid." }, counter())).toEqual([{ kind: "think", id: "s1", text: "Consider the grid." }]);
  });
});

describe("toolDetail", () => {
  it("shows the code a write produced and the diff of an edit", () => {
    expect(toolDetail("write_file", { path: "src/App.jsx", content: "export default 1" }, { ok: true })).toMatchObject({ path: "src/App.jsx", lang: "jsx", code: "export default 1" });
    expect(toolDetail("edit_file", { path: "a.css" }, { ok: true, diff: "-a\n+b" })).toMatchObject({ diff: "-a\n+b" });
  });

  it("caps big outputs and redacts secrets", () => {
    const d = toolDetail("run_command", { command: "cat log" }, { ok: true, stdout: `key=AKIAABCDEFGHIJKLMNOP ${"x".repeat(10_000)}` })!;
    expect(d.output!.length).toBeLessThan(4_100);
    expect(d.output).not.toContain("AKIAABCDEFGHIJKLMNOP");
    expect(d.truncated).toBe(true);
  });

  it("nothing to show: no detail", () => {
    expect(toolDetail("list_files", {}, { ok: true })).toBeUndefined();
  });
});

it("labels are plain words", () => {
  expect(toolLabel("write_file", { path: "src/components/Layout.jsx" }, true)).toBe("Wrote Layout.jsx");
  expect(toolLabel("check_build", {}, true, false)).toBe("Build check found problems");
});

describe("compactTimeline", () => {
  it("fits the budget by dropping read/search details first", () => {
    const big = "y".repeat(2_400);
    const items: TimelineItem[] = Array.from({ length: 60 }, (_, i) => ({ kind: "tool", id: `t${i}`, tool: i % 2 ? "read_file" : "write_file", label: "L", status: "ok", hasDetail: true, detail: { code: big } }));
    const out = compactTimeline(items, 100_000);
    expect(JSON.stringify(out).length).toBeLessThanOrEqual(100_000);
    expect(out).toHaveLength(60);
    const kept = (tool: string) => out.filter((x) => x.kind === "tool" && x.tool === tool && x.detail).length;
    expect(kept("write_file")).toBe(30);
    expect(kept("read_file")).toBeLessThan(30);
  });
});

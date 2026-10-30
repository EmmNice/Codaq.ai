import { describe, expect, it } from "vitest";
import { applyStep, codeLang, groupTimeline, isStopRequest, splitTurnText, workTitle, type TimelineItem } from "./timeline";

describe("applyStep", () => {
  it("appends items and updates a tool in place by id", () => {
    let t: TimelineItem[] = [];
    t = applyStep(t, { kind: "say", id: "1", text: "Let me look." });
    t = applyStep(t, { kind: "tool", id: "tu1", tool: "read_file", label: "Reading App.jsx", status: "running" });
    t = applyStep(t, { kind: "update", id: "tu1", status: "ok", label: "Read App.jsx", detail: { path: "src/App.jsx", code: "x" }, hasDetail: true });
    expect(t).toHaveLength(2);
    expect(t[1]).toMatchObject({ kind: "tool", status: "ok", label: "Read App.jsx", detail: { code: "x" }, hasDetail: true });
  });

  it("ignores updates for unknown ids and replays the same item without duplicating it", () => {
    const t = applyStep([], { kind: "say", id: "1", text: "a" });
    expect(applyStep(t, { kind: "update", id: "nope", status: "ok" })).toBe(t);
    expect(applyStep(t, { kind: "say", id: "1", text: "a" })).toHaveLength(1);
  });

  it("does not mutate the input", () => {
    const t: TimelineItem[] = [{ kind: "tool", id: "a", tool: "x", label: "L", status: "running" }];
    applyStep(t, { kind: "update", id: "a", status: "ok" });
    expect(t[0]).toMatchObject({ status: "running" });
  });
});

describe("groupTimeline", () => {
  it("folds a narration that leads into work as the block's lead (Kiro-style)", () => {
    const items: TimelineItem[] = [
      { kind: "say", id: "s1", text: "I'll start." },
      { kind: "think", id: "k1", text: "Need a layout." },
      { kind: "tool", id: "t1", tool: "write_file", label: "Wrote Layout.jsx", status: "ok" },
      { kind: "tool", id: "t2", tool: "run_command", label: "Running npm test", status: "running" },
      { kind: "say", id: "s2", text: "Tests run." },
      { kind: "tool", id: "t3", tool: "check_build", label: "Checked the build", status: "ok" },
    ];
    const b = groupTimeline(items);
    // Both narrations lead straight into work, so each is a work block's lead, with no floating prose.
    expect(b.map((x) => x.type)).toEqual(["work", "work"]);
    const w = b[0] as Extract<(typeof b)[number], { type: "work" }>;
    expect(w).toMatchObject({ lead: "I'll start.", thoughts: 1, tools: 2, running: true, current: "Running npm test" });
    expect(workTitle(w)).toBe("Thought (1) + Tools (2)");
    const w2 = b[1] as Extract<(typeof b)[number], { type: "work" }>;
    expect(w2).toMatchObject({ lead: "Tests run.", tools: 1 });
    expect(workTitle(w2)).toBe("Tools (1)");
  });

  it("a narration with no work after it stands alone; two in a row both stand alone", () => {
    const items: TimelineItem[] = [
      { kind: "tool", id: "t1", tool: "read_file", label: "Read App.jsx", status: "ok" },
      { kind: "say", id: "s1", text: "First thought." },
      { kind: "say", id: "s2", text: "All done — take a look." },
    ];
    const b = groupTimeline(items);
    expect(b.map((x) => x.type)).toEqual(["work", "say", "say"]);
    expect(b[0]).not.toHaveProperty("lead"); // work with no leading narration
    expect(b[1]).toMatchObject({ type: "say", text: "First thought." });
    expect(b[2]).toMatchObject({ type: "say", text: "All done — take a look." });
  });
});

describe("splitTurnText", () => {
  it("keeps reasoning and narration, drops the plan and the summary", () => {
    const r = splitTurnText("<thinking>The header needs a nav.</thinking>\n<plan>\n- Design: Spider-Man newspaper\n</plan>\nNow I'll write the header.<summary>Done</summary>");
    expect(r.think).toEqual(["The header needs a nav."]);
    expect(r.say).toBe("Now I'll write the header.");
  });
  it("handles an unclosed thinking block while streaming", () => {
    expect(splitTurnText("<thinking>half a thought").think).toEqual(["half a thought"]);
  });
});

describe("isStopRequest", () => {
  it.each(["Stop", "stop!", "please stop", "Stop now", "stop it", "cancel", "Cancel it.", "STOP RIGHT NOW", "abort"])("%s is a stop", (t) => {
    expect(isStopRequest(t)).toBe(true);
  });
  it.each(["stop the music player bug", "Hell", "Don't stop the animation", "cancel button should be red", "stopwatch page", ""])("%s is not a stop", (t) => {
    expect(isStopRequest(t)).toBe(false);
  });
});

it("codeLang maps file extensions", () => {
  expect(codeLang("src/App.jsx")).toBe("jsx");
  expect(codeLang("README")).toBe("text");
});

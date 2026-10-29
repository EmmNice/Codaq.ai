import { describe, expect, it } from "vitest";
import { applyStep, groupTimeline, type TimelineItem } from "./timeline.js";
import { boardFromTimeline, buildBoard, diffStats, plainNow, stepDigest, formatDuration, mergePlan, parseSummarySections, planStepsFromText, retryLabel, stripFiller, type BuildEvent, type PlanStep } from "./build-board.js";

const at = (n: number) => new Date(Date.UTC(2026, 9, 28, 10, 0, n)).toISOString();
const ev = (e: Partial<BuildEvent> & Pick<BuildEvent, "id" | "type">): BuildEvent => ({ run_id: "g1", title: e.id, status: "done", timestamp: at(0), ...e });
const plan = (steps: PlanStep[], n = 0): BuildEvent => ev({ id: "plan", type: "plan", title: "Plan", details: { steps }, timestamp: at(n) });

describe("buildBoard", () => {
  const steps: PlanStep[] = [
    { id: "p1", title: "Set up login", status: "done" },
    { id: "p2", title: "Photo gallery", status: "running" },
    { id: "p3", title: "Test on mobile", status: "pending" },
  ];

  it("groups events under their plan step in plan order, with loose work before and after", () => {
    const b = buildBoard([
      ev({ id: "e0", type: "command", title: "Looked at the project" }),
      plan(steps),
      ev({ id: "e1", type: "file_edit", step_id: "p1", title: "Edited Login.jsx" }),
      ev({ id: "e2", type: "command", step_id: "p2", title: "Running npm test", status: "running" }),
      ev({ id: "e3", type: "summary", title: "Summary" }),
    ]);
    expect(b.groups.map((g) => g.step?.id ?? "-")).toEqual(["-", "p1", "p2"]);
    expect(b.now?.id).toBe("e2");
    expect(b.currentStep?.id).toBe("p2");
    expect(b.summary?.id).toBe("e3");
    expect(b.counts).toEqual({ done: 1, total: 3 });
  });

  it("follows a reordered plan and keeps the first timestamp when an event is updated", () => {
    const b = buildBoard([
      plan(steps),
      ev({ id: "e1", type: "file_edit", step_id: "p1" }),
      ev({ id: "e2", type: "file_edit", step_id: "p2", status: "running", timestamp: at(5) }),
      ev({ id: "e2", type: "file_edit", step_id: "p2", status: "done", timestamp: at(9) }),
      plan([steps[1]!, steps[0]!], 10),
    ]);
    expect(b.groups.map((g) => g.step?.id)).toEqual(["p2", "p1"]);
    expect(b.events.find((e) => e.id === "e2")).toMatchObject({ status: "done", timestamp: at(5) });
  });

  it("lists approvals that wait for the user and finished checkpoints", () => {
    const b = buildBoard([ev({ id: "a1", type: "approval_request", status: "awaiting_approval" }), ev({ id: "c1", type: "checkpoint" })]);
    expect(b.waiting.map((e) => e.id)).toEqual(["a1"]);
    expect(b.checkpoints.map((e) => e.id)).toEqual(["c1"]);
  });

  it("is rebuilt from a saved timeline, and the classic timeline ignores board events", () => {
    let items: TimelineItem[] = [];
    items = applyStep(items, { kind: "event", id: "e1", event: ev({ id: "e1", type: "command", status: "running" }) });
    items = applyStep(items, { kind: "event", id: "e1", event: ev({ id: "e1", type: "command", status: "done" }) });
    items = applyStep(items, { kind: "say", id: "s1", text: "hi" });
    expect(items).toHaveLength(2);
    expect(boardFromTimeline(JSON.parse(JSON.stringify(items)))?.events[0]?.status).toBe("done");
    expect(groupTimeline(items)).toEqual([{ type: "say", id: "s1", text: "hi" }]);
    expect(boardFromTimeline([{ kind: "say" }])).toBeNull();
    expect(boardFromTimeline([{ kind: "event", event: { id: "x" } }])).toBeNull();
  });
});

describe("plans", () => {
  let n = 0;
  const id = () => `p${++n}`;

  it("reads steps from the agent's <plan>, leaving out the design note", () => {
    n = 0;
    expect(planStepsFromText("<plan>\nDesign: calm, blue\n- Add login with email\n- Photo grid\n</plan>", id)).toEqual([
      { id: "p1", title: "Add login with email", status: "pending" },
      { id: "p2", title: "Photo grid", status: "pending" },
    ]);
  });

  it("merges a revised plan: keeps ids by id or title, adds new steps, drops removed ones", () => {
    n = 10;
    const cur: PlanStep[] = [
      { id: "p1", title: "Add login", status: "done" },
      { id: "p2", title: "Photo grid", status: "running" },
      { id: "p3", title: "Polish", status: "pending" },
    ];
    expect(mergePlan(cur, [{ title: "Photo grid" }, { id: "p1", title: "Add Google login" }, { title: "Upload photos" }], id)).toEqual([
      { id: "p2", title: "Photo grid", status: "running" },
      { id: "p1", title: "Add Google login", status: "done" },
      { id: "p11", title: "Upload photos", status: "pending" },
    ]);
  });
});

describe("text helpers", () => {
  it("removes filler but keeps real words", () => {
    expect(stripFiller("Great! The build passes.")).toBe("The build passes.");
    expect(stripFiller("Perfect, now I add login. Excellent! Done.")).toBe("Now I add login. Done.");
    expect(stripFiller("Great! Perfect. It works")).toBe("It works");
    expect(stripFiller("I added a great hero image.")).toBe("I added a great hero image.");
  });

  it("labels retries and elapsed time", () => {
    expect(retryLabel(1)).toBe("Retrying (1/3)");
    expect(retryLabel(3)).toBe("Failed 3 times");
    expect(formatDuration(9_500)).toBe("9s");
    expect(formatDuration(185_000)).toBe("3m 05s");
    expect(formatDuration(3_720_000)).toBe("1h 02m");
  });

  it("counts diff lines", () => {
    expect(diffStats("--- a\n+++ b\n@@\n-old\n+new\n+more\n same")).toEqual({ added: 2, removed: 1 });
  });

  it("splits a summary into sections", () => {
    const s = parseSummarySections("Built a photo app with login.\n\n**Check manually:**\n- Sign in with a real Google account\n\nLimitations:\n- No video uploads");
    expect(s).toEqual({ built: ["Built a photo app with login."], manual: ["Sign in with a real Google account"], limitations: ["No video uploads"] });
  });
});

describe("simple view", () => {
  it("sums a step up in plain words and knows when a problem was fixed", () => {
    const evs = [
      ev({ id: "n1", type: "thinking", title: "Adding the photo grid now.", timestamp: at(1) }),
      ev({ id: "t-1", type: "file_edit", timestamp: at(2) }),
      ev({ id: "t-2", type: "file_edit", timestamp: at(3) }),
      ev({ id: "x1", type: "error", status: "failed", details: { attempt: 1, maxAttempts: 3 }, timestamp: at(4) }),
      ev({ id: "t-3", type: "browser_test", timestamp: at(5) }),
      ev({ id: "c1", type: "checkpoint", details: { checkpointId: "step-g-p1" }, timestamp: at(6) }),
    ];
    const d = stepDigest(evs);
    expect(d.line).toBe("2 changes · 1 check passed · fixed 1 problem");
    expect(d.note).toBe("Adding the photo grid now.");
    expect(d.openProblem).toBeUndefined();
    expect(d.checkpoint?.id).toBe("c1");
    expect(stepDigest(evs.slice(0, 4)).openProblem?.id).toBe("x1");
  });

  it("says what's happening without commands or file names", () => {
    expect(plainNow(ev({ id: "t-9", type: "command", title: "Running npm run build" }))).toBe("Checking the app builds");
    expect(plainNow(ev({ id: "t-9", type: "browser_test", details: { viewport: "mobile" } }))).toBe("Testing it on a phone screen");
    expect(plainNow(ev({ id: "t-9", type: "file_edit", title: "Editing App.jsx" }), { id: "p1", title: "Photo gallery", status: "running" })).toBe("Working on: Photo gallery");
  });
});

import { describe, expect, it } from "vitest";
import { buildBoard, type BuildEvent, type TimelineStep } from "@codaq/core";
import { BoardRecorder } from "./board.js";
import { assessRisk } from "./permissions.js";

function recorder(files: Record<string, string> = {}) {
  const sent: TimelineStep[] = [];
  let t = 0;
  const b = new BoardRecorder({ runId: "run1", send: async (s) => void sent.push(s), files: () => files, now: () => new Date(Date.UTC(2026, 9, 28, 10, 0, t++)) });
  const events = () => sent.map((s) => (s.kind === "event" ? s.event : null)).filter((e): e is BuildEvent => Boolean(e));
  return { b, sent, events, board: () => buildBoard(events()) };
}

describe("BoardRecorder", () => {
  it("turns the plan, tools and the summary into typed events grouped by step", async () => {
    const files: Record<string, string> = { "src/App.jsx": "old\n" };
    const { b, board, events } = recorder(files);
    await b.planFromText("<plan>\nDesign: clean\n- Add login\n- Photo grid\n</plan>");
    await b.updatePlan([{ id: "p1", title: "Add login", status: "running" }, { id: "p2", title: "Photo grid", status: "pending" }], "agent");
    await b.onLoopEvent({ kind: "text", text: "Great! I'll add the login page first." });
    await b.onLoopEvent({ kind: "tool_start", id: "1", tool: "edit_file", input: { path: "src/App.jsx" } });
    files["src/App.jsx"] = "new\n";
    await b.onLoopEvent({ kind: "tool_end", id: "1", tool: "edit_file", ok: true, input: { path: "src/App.jsx" }, result: { ok: true, diff: "--- a\n+++ b\n-old\n+new\n+more" } });
    await b.onLoopEvent({ kind: "tool_start", id: "2", tool: "http_request", input: { method: "POST", path: "/api/login" } });
    await b.onLoopEvent({ kind: "tool_end", id: "2", tool: "http_request", ok: true, input: { method: "POST", path: "/api/login" }, result: { ok: true, status: 200, body: "{}" } });

    const bd = board();
    expect(bd.plan.map((s) => [s.id, s.status])).toEqual([["p1", "running"], ["p2", "pending"]]);
    const step1 = bd.groups.find((g) => g.step?.id === "p1")!;
    expect(step1.events.map((e) => e.type)).toEqual(["thinking", "file_edit", "api_test"]);
    expect(step1.events[0]!.title).toBe("I'll add the login page first.");
    expect(step1.events[1]).toMatchObject({ status: "done", details: { added: 2, removed: 1, path: "src/App.jsx" } });
    expect(step1.events[2]).toMatchObject({ details: { request: "POST /api/login", httpStatus: 200 } });
    expect(events().every((e) => e.run_id === "run1")).toBe(true);
    expect(b.beforeEdit("t-1")).toEqual([{ path: "src/App.jsx", content: "old\n" }]);

    await b.summary("Built a photo app.\n\n**What changed**\n- Login\n\n**How I checked it**\n- Tested it\n\n**Check manually**\n- Real Google sign-in\n\n**Limitations**\n- No uploads");
    expect(board().summary?.details?.summary).toEqual({
      built: ["Built a photo app.", "Login"],
      tested: [{ name: "Called POST /api/login", ok: true }],
      manual: ["Real Google sign-in"],
      limitations: ["No uploads", "Not finished: Add login", "Not finished: Photo grid"],
    });
  });

  it("counts failures of a check inside a step and asks after the third", async () => {
    const { b, board } = recorder();
    const stuck: string[] = [];
    b.onStuck = async ({ title }) => void stuck.push(title);
    await b.planFromText("<plan>\n- Build it\n</plan>");
    await b.updatePlan([{ id: "p1", title: "Build it", status: "running" }], "agent");
    for (let i = 1; i <= 3; i++) {
      await b.onLoopEvent({ kind: "tool_start", id: `b${i}`, tool: "check_build", input: {} });
      await b.onLoopEvent({ kind: "tool_end", id: `b${i}`, tool: "check_build", ok: false, input: {}, result: { ok: false, errors: ["App.jsx: Unexpected token"] } });
    }
    const errors = board().events.filter((e) => e.type === "error");
    expect(errors.map((e) => e.details?.attempt)).toEqual([1, 2, 3]);
    expect(errors[0]!.title).toContain("Retrying (1/3)");
    expect(errors[2]!.title).toContain("Failed 3 times, asking you");
    expect(stuck).toHaveLength(1);
    // A pass resets the count.
    await b.onLoopEvent({ kind: "tool_start", id: "b4", tool: "check_build", input: {} });
    await b.onLoopEvent({ kind: "tool_end", id: "b4", tool: "check_build", ok: true, input: {}, result: { ok: true } });
    await b.onLoopEvent({ kind: "tool_start", id: "b5", tool: "check_build", input: {} });
    await b.onLoopEvent({ kind: "tool_end", id: "b5", tool: "check_build", ok: false, input: {}, result: { ok: false, errors: ["x"] } });
    expect(board().events.filter((e) => e.type === "error").at(-1)!.details?.attempt).toBe(1);
  });

  it("checkpoints a step when it's done, keeps user plan edits, and records approvals", async () => {
    const { b, board } = recorder();
    const done: string[] = [];
    b.onStepDone = async (s) => {
      done.push(s.id);
      await b.checkpoint(s, `step-g-${s.id}`, 3);
    };
    await b.planFromText("<plan>\n- Login\n- Gallery\n</plan>");
    await b.updatePlan([{ id: "p1", title: "Login", status: "done" }, { id: "p2", title: "Gallery", status: "running" }], "agent");
    expect(done).toEqual(["p1"]);
    // The user renames, reorders and adds; statuses stay the agent's.
    await b.updatePlan([{ id: "p2", title: "Gallery" }, { id: "p1", title: "Google login" }, { title: "Share links" }], "user");
    expect(board().plan).toEqual([
      { id: "p2", title: "Gallery", status: "running" },
      { id: "p1", title: "Google login", status: "done" },
      { id: "p3", title: "Share links", status: "pending" },
    ]);
    expect(board().planEditedBy).toBe("user");
    expect(board().checkpoints[0]).toMatchObject({ step_id: "p1", details: { checkpointId: "step-g-p1" } });

    await b.approvalAsked({ requestId: "r1", kind: "payments", title: "Add payments (stripe)", detail: "…" });
    expect(board().waiting).toHaveLength(1);
    await b.approvalResolved("r1", "denied", "Use PayPal instead");
    expect(board().waiting).toHaveLength(0);
    expect(board().events.find((e) => e.id === "a-r1")).toMatchObject({ status: "skipped", details: { approval: { decision: "modified" } } });
  });

  it("keeps a browser test's screenshot on its card", async () => {
    const { b, board } = recorder();
    await b.onLoopEvent({ kind: "tool_start", id: "s1", tool: "check_in_browser", input: { viewport: "mobile" } });
    await b.onLoopEvent({ kind: "tool_end", id: "s1", tool: "check_in_browser", ok: true, input: { viewport: "mobile" }, result: { ok: true, screenshotUrl: "https://assets.example/x.png" } });
    expect(board().events[0]).toMatchObject({ type: "browser_test", status: "done", details: { viewport: "mobile", screenshot: "https://assets.example/x.png" } });
  });

  it("closes the plan honestly at the end", async () => {
    const { b, board } = recorder();
    await b.planFromText("<plan>\n- One\n- Two\n</plan>");
    await b.updatePlan([{ id: "p1", title: "One", status: "done" }, { id: "p2", title: "Two", status: "running" }], "agent");
    await b.finishPlan(false, false);
    expect(board().plan.map((s) => s.status)).toEqual(["done", "failed"]);
  });
});

describe("approval gates", () => {
  const ctx = (startFiles: Record<string, string>, files = startFiles) => ({ startFiles, files });

  it("asks before adding payments or a paid service", async () => {
    const pkg = (deps: Record<string, string>) => JSON.stringify({ dependencies: deps });
    const start = { "package.json": pkg({ react: "18" }) };
    expect((await assessRisk("write_file", { path: "package.json", content: pkg({ react: "18", stripe: "14" }) }, ctx(start)))?.kind).toBe("payments");
    expect((await assessRisk("write_file", { path: "package.json", content: pkg({ react: "18", openai: "4" }) }, ctx(start)))?.kind).toBe("paid-service");
    expect((await assessRisk("run_command", { command: "npm install @stripe/stripe-js" }, ctx(start)))?.kind).toBe("payments");
    expect(await assessRisk("write_file", { path: "package.json", content: pkg({ react: "18", clsx: "2" }) }, ctx(start))).toBeNull();
  });

  it("asks before changing an existing schema, not when creating the first one", async () => {
    const schema = "model User {\n  id Int @id\n}\n";
    expect((await assessRisk("write_file", { path: "prisma/schema.prisma", content: `${schema}model Photo {\n  id Int @id\n}\n` }, ctx({ "prisma/schema.prisma": schema })))?.kind).toBe("schema-change");
    expect(await assessRisk("write_file", { path: "prisma/schema.prisma", content: schema }, ctx({}))).toBeNull();
    expect((await assessRisk("write_file", { path: "migrations/002.sql", content: "ALTER TABLE users ADD COLUMN age int;" }, ctx({ "schema.sql": "CREATE TABLE users (id int);" })))?.kind).toBe("schema-change");
  });
});

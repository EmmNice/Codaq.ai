/**
 * The Build Board recorder (server side of @codaq/core build-board): turns the agent loop's events,
 * plan updates, approvals and checkpoints into BuildEvents, and sends each one as a timeline item
 * (kind "event") so it goes out live, is kept on the live task record and is saved with the task.
 *
 * It also keeps what steering needs while the task runs: the canonical plan (the agent's and the
 * user's edits merged), which step is running, how often a check failed inside the step, and the
 * file contents before each edit (so the user can reject one change).
 */
import {
  MAX_STEP_ATTEMPTS,
  diffStats,
  mergePlan,
  parseSummarySections,
  planForAgent,
  planStepsFromText,
  retryLabel,
  splitTurnText,
  stripFiller,
  type ApprovalDetails,
  type BuildEvent,
  type BuildEventDetails,
  type BuildEventStatus,
  type BuildEventType,
  type PlanStep,
  type SummaryDetails,
  type TimelineStep,
} from "@codaq/core";
import type { LoopEvent } from "./loop.js";
import { toolDetail, toolLabel } from "./timeline-events.js";

const FILE_TOOLS = new Set(["write_file", "edit_file", "delete_file", "rename_file"]);
/** Tools that look around; shown as light "thinking" rows. */
const LOOK_TOOLS = new Set(["list_files", "read_file", "read_files", "search_files", "git_status", "web_search", "fetch_url", "package_info", "server_logs", "docs_query"]);
/** Tools whose events are drawn another way (the plan, approval and question cards). */
const HIDDEN_TOOLS = new Set(["update_plan", "request_permission"]);
const TEST_COMMAND = /\b(test|vitest|jest|pytest|mocha|playwright|cypress|go\s+test|cargo\s+test|tsc|eslint|lint|build)\b/i;

export function eventType(tool: string): BuildEventType {
  if (FILE_TOOLS.has(tool)) return "file_edit";
  if (tool === "check_in_browser" || tool === "look_at_page") return "browser_test";
  if (tool === "http_request") return "api_test";
  if (LOOK_TOOLS.has(tool) || tool === "ask_user") return "thinking";
  return "command";
}

/** A failure that counts toward the step's retries (a check, not a typo in a file path). */
function isCheckFailure(tool: string, input: Record<string, unknown>, ok: boolean): boolean {
  if (ok) return false;
  if (tool === "check_build" || tool === "check_in_browser" || tool === "http_request" || tool === "start_server") return true;
  return tool === "run_command" && TEST_COMMAND.test(String(input.command ?? ""));
}

export interface BoardOptions {
  runId: string;
  send: (step: TimelineStep) => Promise<void>;
  now?: () => Date;
  /** The project files right now (to remember a file before it's edited). */
  files: () => Record<string, string>;
  /** Long tasks: this part's number, so later parts' events never reuse an earlier part's ids. */
  part?: number;
}

export class BoardRecorder {
  readonly runId: string;
  plan: PlanStep[] = [];
  private seq = 0;
  private stepSeq = 0;
  private planEvents = 0;
  private readonly send: BoardOptions["send"];
  private readonly now: () => Date;
  private readonly files: () => Record<string, string>;
  private readonly part: string;
  private readonly started = new Map<string, string>();
  /** Per step and check, how many times in a row it failed. */
  private readonly failures = new Map<string, number>();
  /** Every check that ran, last result per check. */
  private readonly tested = new Map<string, { name: string; ok: boolean; detail?: string }>();
  /** File edit event id → the file(s) before the edit. */
  private readonly before = new Map<string, { path: string; content: string | undefined }[]>();
  private readonly events = new Map<string, BuildEvent>();
  /** Set by the worker: what to do when a check failed MAX_STEP_ATTEMPTS times in a step. */
  onStuck?: (info: { step?: PlanStep; title: string; problems: string[] }) => Promise<void>;
  /** Set by the worker: save a checkpoint when a step is done. */
  onStepDone?: (step: PlanStep) => Promise<void>;

  constructor(o: BoardOptions) {
    this.runId = o.runId;
    this.send = o.send;
    this.now = o.now ?? (() => new Date());
    this.files = o.files;
    this.part = o.part && o.part > 1 ? `${o.part}_` : "";
  }

  private id(prefix: string) {
    return `${prefix}${this.part}${++this.seq}`;
  }
  private newStepId = () => `p${++this.stepSeq}`;

  /** The step new work belongs to: the running one, else none. */
  currentStep(): PlanStep | undefined {
    return this.plan.find((s) => s.status === "running");
  }

  async emit(e: Omit<BuildEvent, "run_id" | "timestamp"> & { timestamp?: string }): Promise<BuildEvent> {
    const iso = this.now().toISOString();
    const prev = this.events.get(e.id);
    const event: BuildEvent = { ...e, run_id: this.runId, timestamp: prev?.timestamp ?? e.timestamp ?? iso, ...(prev ? { updated_at: iso } : {}) };
    if (event.details) event.details = Object.fromEntries(Object.entries(event.details).filter(([, v]) => v !== undefined)) as BuildEventDetails;
    this.events.set(event.id, event);
    await this.send({ kind: "event", id: event.id, event });
    return event;
  }

  get(id: string): BuildEvent | undefined {
    return this.events.get(id);
  }

  private async emitPlan(editedBy: "agent" | "user") {
    this.planEvents++;
    await this.emit({ id: "plan", type: "plan", title: editedBy === "user" ? "Plan (edited by you)" : "Plan", status: this.plan.every((s) => s.status === "done" || s.status === "skipped") && this.plan.length ? "done" : "running", details: { steps: this.plan, editedBy } });
  }

  /** A later part of a long task: the plan as the previous part left it. */
  async restorePlan(steps: PlanStep[]): Promise<string> {
    this.plan = steps.map((s) => ({ ...s }));
    this.stepSeq = Math.max(0, ...this.plan.map((s) => Number(s.id.replace(/\D/g, "")) || 0));
    await this.emitPlan("agent");
    return planForAgent(this.plan);
  }

  /** The agent's first <plan>: becomes the board's plan (only once; later changes go through update_plan). */
  async planFromText(text: string): Promise<boolean> {
    if (this.plan.length) return false;
    const steps = planStepsFromText(text, this.newStepId);
    if (!steps.length) return false;
    this.plan = steps;
    await this.emitPlan("agent");
    return true;
  }

  /**
   * A revised plan from the agent (update_plan) or the user (plan edits). Steps that became done
   * get a checkpoint. Returns the plan as the agent reads it.
   */
  async updatePlan(next: { id?: string; title: string; status?: BuildEventStatus }[], by: "agent" | "user"): Promise<string> {
    const old = new Map(this.plan.map((s) => [s.id, s.status]));
    // The user edits titles and order; statuses stay the agent's (a user can't mark work done).
    const merged = mergePlan(this.plan, by === "user" ? next.map(({ id, title }) => ({ id, title })) : next, this.newStepId);
    // Only one step runs at a time: the first the agent marked running.
    let running = false;
    for (const s of merged) {
      if (s.status !== "running") continue;
      if (running) s.status = "pending";
      running = true;
    }
    this.plan = merged;
    await this.emitPlan(by);
    for (const s of merged) if (s.status === "done" && old.get(s.id) !== "done") await this.onStepDone?.(s).catch(() => undefined);
    return planForAgent(this.plan);
  }

  /** Before any plan step runs, the first change starts step 1 (an agent that forgot update_plan). */
  private async ensureRunning() {
    if (this.currentStep() || !this.plan.length) return;
    const first = this.plan.find((s) => s.status === "pending");
    if (!first || this.plan.some((s) => s.status === "done")) return;
    first.status = "running";
    await this.emitPlan("agent");
  }

  /** The loop's events, as board events. Returns nothing; stuck checks call onStuck. */
  async onLoopEvent(e: LoopEvent): Promise<void> {
    const step = this.currentStep()?.id;
    if (e.kind === "thinking" && e.text) {
      await this.emit({ id: this.id("r"), type: "thinking", step_id: step, title: "Reasoning", status: "done", details: { text: e.text.slice(0, 8_000) } });
      return;
    }
    if (e.kind === "text" && e.text) {
      const { think, say } = splitTurnText(e.text);
      for (const t of think) await this.emit({ id: this.id("r"), type: "thinking", step_id: step, title: "Reasoning", status: "done", details: { text: t.slice(0, 8_000) } });
      const clean = stripFiller(say);
      if (clean) await this.emit({ id: this.id("n"), type: "thinking", step_id: step, title: clean.slice(0, 3_000), status: "done" });
      return;
    }
    const tool = e.tool ?? "";
    const input = (e.input && typeof e.input === "object" ? e.input : {}) as Record<string, unknown>;
    if ((e.kind === "tool_start" || e.kind === "tool_end") && (HIDDEN_TOOLS.has(tool) || !e.id)) return;
    if (e.kind === "tool_start") {
      if (FILE_TOOLS.has(tool)) {
        await this.ensureRunning();
        const files = this.files();
        const paths = [input.path, input.from, input.to].filter((p): p is string => typeof p === "string");
        this.before.set(`t-${e.id}`, paths.map((p) => ({ path: p, content: files[p] })));
      }
      this.started.set(e.id!, this.currentStep()?.id ?? "");
      await this.emit({ id: `t-${e.id}`, type: eventType(tool), step_id: this.currentStep()?.id, title: toolLabel(tool, input, false), status: "running", details: { ...(typeof input.path === "string" ? { path: input.path } : {}), ...(typeof input.command === "string" ? { command: input.command.slice(0, 2_000) } : {}) } });
      return;
    }
    if (e.kind === "tool_end") {
      const stepId = this.started.get(e.id!) || undefined;
      const ok = Boolean(e.ok);
      const d = toolDetail(tool, input, e.result) ?? {};
      const r = e.result ?? {};
      const details: BuildEventDetails = { ...d };
      if (tool === "edit_file" || tool === "rename_file" || tool === "delete_file") Object.assign(details, diffStats(d.diff));
      if (tool === "write_file") {
        const prior = this.before.get(`t-${e.id}`)?.[0];
        details.created = prior?.content === undefined;
        details.added = String(input.content ?? "").split("\n").length;
        details.removed = prior?.content ? prior.content.split("\n").length : 0;
      }
      if (tool === "delete_file") details.deleted = true;
      if (tool === "http_request") {
        details.request = `${String(input.method ?? "GET")} ${String(input.path ?? "/")}`;
        if (typeof r.status === "number") details.httpStatus = r.status;
      }
      if (tool === "check_in_browser" || tool === "look_at_page") details.viewport = input.viewport === "mobile" ? "mobile" : "desktop";
      if (typeof r.screenshotUrl === "string") details.screenshot = r.screenshotUrl;
      const type = eventType(tool);
      const title = toolLabel(tool, input, true, ok);
      // Lookups that fail (a missing file) aren't build failures: show them as done.
      const status: BuildEventStatus = ok || type === "thinking" ? "done" : "failed";
      await this.emit({ id: `t-${e.id}`, type, step_id: stepId, title, status, details });
      if (type === "browser_test" || type === "api_test" || tool === "check_build" || (tool === "run_command" && TEST_COMMAND.test(String(input.command ?? "")))) {
        this.tested.set(`${tool}:${title}`, { name: title.replace(/ found problems$/, ""), ok, ...(details.problems?.[0] ? { detail: details.problems[0] } : details.exitCode ? { detail: `exit code ${details.exitCode}` } : {}) });
      }
      await this.countAttempt(tool, input, ok, stepId, title, details.problems ?? (typeof r.error === "string" ? [r.error] : []));
      return;
    }
    if (e.kind === "verify" && e.text) {
      const finished = e.ok !== undefined;
      await this.emit({ id: finished ? "verify" : "verify", type: "command", step_id: undefined, title: e.text, status: finished ? (e.ok ? "done" : "failed") : "running" });
      if (finished) this.tested.set("verify", { name: "Final checks (build, browser, features)", ok: Boolean(e.ok), ...(e.ok ? {} : { detail: e.text }) });
      return;
    }
    if (e.kind === "repair" && e.text) {
      const m = e.text.match(/(\d+)\s+of\s+(\d+)/);
      const attempt = m ? Number(m[1]) : undefined;
      await this.emit({ id: this.id("x"), type: "error", title: attempt ? `Final checks found problems. ${retryLabel(attempt)}` : e.text, status: "failed", details: { text: e.text, ...(attempt ? { attempt, maxAttempts: MAX_STEP_ATTEMPTS } : {}) } });
      return;
    }
    if (e.kind === "security" && e.text) {
      await this.emit({ id: this.id("x"), type: e.ok === false ? "error" : "command", title: e.text, status: e.ok === false ? "failed" : "done" });
      return;
    }
    if (e.kind === "steer") {
      await this.emit({ id: this.id("n"), type: "thinking", step_id: step, title: "Read your message. Adjusting the plan if needed.", status: "done" });
      return;
    }
    if (e.kind === "model" && e.text) await this.emit({ id: this.id("n"), type: "thinking", step_id: step, title: e.text, status: "done" });
  }

  private async countAttempt(tool: string, input: Record<string, unknown>, ok: boolean, stepId: string | undefined, title: string, problems: string[]) {
    const key = `${stepId ?? "-"}:${tool === "run_command" ? String(input.command ?? "").split(/\s+/).slice(0, 3).join(" ") : tool}`;
    if (ok) {
      this.failures.delete(key);
      return;
    }
    if (!isCheckFailure(tool, input, ok)) return;
    const attempt = (this.failures.get(key) ?? 0) + 1;
    this.failures.set(key, attempt);
    const first = problems[0]?.split("\n")[0]?.slice(0, 300);
    await this.emit({
      id: this.id("x"),
      type: "error",
      step_id: stepId,
      title: `${title}${first ? `: ${first}` : ""}. ${attempt >= MAX_STEP_ATTEMPTS ? `${retryLabel(attempt)}, asking you` : retryLabel(attempt)}`,
      status: "failed",
      details: { problems: problems.slice(0, 10), attempt: Math.min(attempt, MAX_STEP_ATTEMPTS), maxAttempts: MAX_STEP_ATTEMPTS },
    });
    if (attempt >= MAX_STEP_ATTEMPTS) {
      this.failures.delete(key);
      await this.onStuck?.({ step: this.plan.find((s) => s.id === stepId), title, problems });
    }
  }

  // ── Approvals ─────────────────────────────────────────────────────────────────────────────
  async approvalAsked(req: { requestId: string; kind: string; title: string; detail: string; expiresAt?: string }, auto = false): Promise<void> {
    const approval: ApprovalDetails = { requestId: req.requestId, kind: req.kind, detail: req.detail, ...(req.expiresAt ? { expiresAt: req.expiresAt } : {}), ...(auto ? { auto: true, decision: "approved" as const } : {}) };
    await this.emit({ id: `a-${req.requestId}`, type: "approval_request", step_id: this.currentStep()?.id, title: req.title, status: auto ? "done" : "awaiting_approval", details: { approval } });
  }

  async approvalResolved(requestId: string, decision: "approved" | "denied" | "timeout", modified?: string): Promise<void> {
    const prev = this.events.get(`a-${requestId}`);
    if (!prev) return;
    const approval = { ...prev.details!.approval!, decision: modified ? ("modified" as const) : decision };
    await this.emit({ ...prev, status: decision === "approved" ? "done" : "skipped", details: { ...prev.details, approval, ...(modified ? { text: `You asked for a change: ${modified}` } : {}) } });
  }

  // ── Steering results ──────────────────────────────────────────────────────────────────────
  async paused(on: boolean, n: number): Promise<void> {
    await this.emit({ id: `pause-${this.part}${n}`, type: "thinking", step_id: this.currentStep()?.id, title: on ? "Paused. Waiting for you to resume." : "Paused, then resumed", status: on ? "pending" : "done", details: { text: on ? "The build stops at the next safe point and waits." : undefined } });
  }

  async checkpoint(step: PlanStep | undefined, checkpointId: string, files: number): Promise<void> {
    await this.emit({ id: `c-${checkpointId}`, type: "checkpoint", step_id: step?.id, title: step ? `Checkpoint after: ${step.title}` : "Checkpoint", status: "done", details: { checkpointId, files } });
  }

  /** The files before an edit event, for rejecting it. */
  beforeEdit(eventId: string): { path: string; content: string | undefined }[] | undefined {
    return this.before.get(eventId);
  }

  async editRejected(eventId: string): Promise<void> {
    const prev = this.events.get(eventId);
    if (prev) await this.emit({ ...prev, status: "skipped", title: `Rejected by you: ${prev.title}` });
  }

  async note(title: string, text?: string): Promise<void> {
    await this.emit({ id: this.id("n"), type: "thinking", step_id: this.currentStep()?.id, title, status: "done", ...(text ? { details: { text } } : {}) });
  }

  /** Closes the plan when the task ends: a running step is done only if the checks pass. */
  async finishPlan(ok: boolean, stopped: boolean): Promise<void> {
    if (!this.plan.length) return;
    let changed = false;
    for (const s of this.plan) {
      if (s.status === "running" || s.status === "awaiting_approval") {
        s.status = ok && !stopped ? "done" : stopped ? "pending" : "failed";
        changed = true;
      }
    }
    if (changed) await this.emitPlan("agent");
  }

  /** The final summary card: the agent's words for what was built, the platform's record of what was tested. */
  async summary(finalText: string, extra: { limitations?: string[]; tested?: SummaryDetails["tested"]; stopped?: boolean; launch?: SummaryDetails["launch"] } = {}): Promise<void> {
    const parts = parseSummarySections(stripFiller(finalText));
    const tested = [...this.tested.values(), ...(extra.tested ?? [])];
    const notDone = this.plan.filter((s) => s.status !== "done" && s.status !== "skipped").map((s) => `Not finished: ${s.title}`);
    const summary: SummaryDetails = {
      built: parts.built.length ? parts.built : ["No summary was written."],
      tested,
      manual: parts.manual,
      limitations: [...parts.limitations, ...(extra.limitations ?? []), ...notDone],
      ...(extra.launch ? { launch: extra.launch } : {}),
    };
    const failing = tested.some((t) => !t.ok);
    await this.emit({ id: "summary", type: "summary", title: extra.stopped ? "Stopped before the end" : failing ? "Built, with checks still failing" : "Build finished", status: extra.stopped ? "skipped" : failing ? "failed" : "done", details: { summary } });
  }

  /** For tests and the saved record. */
  all(): BuildEvent[] {
    return [...this.events.values()];
  }
}

/** The update_plan tool's input. */
export interface PlanUpdate {
  steps: { id?: string; title: string; status?: BuildEventStatus }[];
}

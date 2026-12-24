/**
 * The Build Board: the structured record of an agent build, shared by the server, the web app and
 * the mobile app.
 *
 * Every thing the agent does is one BuildEvent { id, run_id, step_id, type, title, status,
 * details, timestamp }. Events travel inside the task timeline (a TimelineItem of kind "event"),
 * so they are sent live over the same WebSocket `step` messages, kept on the live task record for
 * an editor that comes back, and saved with the finished task: the board survives a refresh and
 * can be replayed later from the saved events alone.
 *
 * An event with an id that was already sent replaces the earlier one (a command that was
 * "running" becomes "done"), so a client only ever folds events in.
 */

export const BUILD_EVENT_TYPES = ["plan", "thinking", "file_edit", "command", "browser_test", "api_test", "error", "checkpoint", "approval_request", "summary"] as const;
export type BuildEventType = (typeof BUILD_EVENT_TYPES)[number];

export const BUILD_EVENT_STATUSES = ["pending", "running", "done", "failed", "skipped", "awaiting_approval"] as const;
export type BuildEventStatus = (typeof BUILD_EVENT_STATUSES)[number];

export interface PlanStep {
  id: string;
  title: string;
  status: BuildEventStatus;
}

export interface SummaryDetails {
  /** What was built, in the agent's words. */
  built: string[];
  /** Every check that ran, with its result (collected by the platform, not claimed by the model). */
  tested: { name: string; ok: boolean; detail?: string }[];
  /** What the user should check by hand. */
  manual: string[];
  /** Known limitations and anything left undone. */
  limitations: string[];
  /** The go-live checklist after this task: the Publish button is offered only when it's ready. */
  launch?: { ready: boolean; headline: string; open: string[]; owner: string[] };
}

export interface ApprovalDetails {
  requestId: string;
  /** deleting data or files, payments, schema change, paid service, production deploy… */
  kind: string;
  detail: string;
  decision?: "approved" | "denied" | "timeout" | "modified";
  /** Approved without asking (autonomous mode). */
  auto?: boolean;
  expiresAt?: string;
}

export interface BuildEventDetails {
  /** Free text: reasoning, a browser check's visible text, a question… */
  text?: string;
  path?: string;
  /** Unified diff of an edit. */
  diff?: string;
  /** The code of a new file. */
  code?: string;
  lang?: string;
  /** Lines added / removed by an edit. */
  added?: number;
  removed?: number;
  /** The file was created (file_edit) or deleted. */
  created?: boolean;
  deleted?: boolean;
  command?: string;
  output?: string;
  exitCode?: number;
  /** api_test: the method and path, and the response status. */
  request?: string;
  httpStatus?: number;
  /** browser_test: viewport and a screenshot URL when one was taken. */
  viewport?: string;
  screenshot?: string;
  problems?: string[];
  /** error: which try this was and how many are allowed ("Retrying (1/3)"). */
  attempt?: number;
  maxAttempts?: number;
  /** plan: the full plan, in order. */
  steps?: PlanStep[];
  /** plan: who changed it last. */
  editedBy?: "agent" | "user";
  /** checkpoint: what "Revert to here" restores. */
  checkpointId?: string;
  files?: number;
  approval?: ApprovalDetails;
  summary?: SummaryDetails;
  /** Part of the detail was cut to fit a message (the full file is in the project). */
  truncated?: boolean;
}

export interface BuildEvent {
  id: string;
  run_id: string;
  /** The plan step it belongs to (none for the plan itself and for work before a plan exists). */
  step_id?: string;
  type: BuildEventType;
  title: string;
  status: BuildEventStatus;
  details?: BuildEventDetails;
  /** ISO time the event started (kept when the event is updated). */
  timestamp: string;
  /** ISO time it last changed (finished, failed…). */
  updated_at?: string;
}

/** Steering a running build from the board (sent as the WebSocket "board" action). */
export type BoardControlInput =
  | { op: "pause" }
  | { op: "resume" }
  | { op: "plan"; steps: { id?: string; title: string }[] }
  | { op: "revert"; checkpointId: string }
  | { op: "reject_edit"; eventId: string };

/** Max tries for one failing check inside a step before the agent stops and asks. */
export const MAX_STEP_ATTEMPTS = 3;

export interface BoardStepGroup {
  /** undefined: work that isn't tied to a plan step (getting started, final checks). */
  step?: PlanStep;
  events: BuildEvent[];
}

export interface BuildBoard {
  runId?: string;
  plan: PlanStep[];
  planEditedBy?: "agent" | "user";
  /** Every event except the plan, oldest first. */
  events: BuildEvent[];
  groups: BoardStepGroup[];
  /** What the agent is doing right now (the newest running event), if anything. */
  now?: BuildEvent;
  /** The step that is running (or the first one not finished). */
  currentStep?: PlanStep;
  /** Approval requests still waiting for the user. */
  waiting: BuildEvent[];
  summary?: BuildEvent;
  /** The newest checkpoint, for a quick "Revert". */
  checkpoints: BuildEvent[];
  counts: { done: number; total: number };
  /** When the build started (its first event), for the elapsed time. */
  startedAt?: string;
}

const isStatus = (s: unknown): s is BuildEventStatus => typeof s === "string" && (BUILD_EVENT_STATUSES as readonly string[]).includes(s);
const isType = (s: unknown): s is BuildEventType => typeof s === "string" && (BUILD_EVENT_TYPES as readonly string[]).includes(s);

/** Validates an event from the network or the database (anything malformed is dropped). */
export function asBuildEvent(v: unknown): BuildEvent | null {
  if (!v || typeof v !== "object") return null;
  const e = v as Record<string, unknown>;
  if (typeof e.id !== "string" || typeof e.run_id !== "string" || !isType(e.type) || !isStatus(e.status) || typeof e.title !== "string" || typeof e.timestamp !== "string") return null;
  return e as unknown as BuildEvent;
}

/** Folds events into a board. The newest version of each id wins; order is first appearance. */
export function buildBoard(input: readonly (BuildEvent | null | undefined)[]): BuildBoard {
  const byId = new Map<string, BuildEvent>();
  for (const e of input) if (e) byId.set(e.id, byId.has(e.id) ? { ...e, timestamp: byId.get(e.id)!.timestamp } : e);
  const all = [...byId.values()];
  const planEvents = all.filter((e) => e.type === "plan");
  const lastPlan = planEvents.at(-1);
  const plan = lastPlan?.details?.steps ?? [];
  const events = all.filter((e) => e.type !== "plan");
  const known = new Set(plan.map((s) => s.id));
  const groups: BoardStepGroup[] = [];
  const groupOf = new Map<string | undefined, BoardStepGroup>();
  const group = (stepId: string | undefined) => {
    const key = stepId && known.has(stepId) ? stepId : undefined;
    let g = groupOf.get(key);
    if (!g) {
      g = { ...(key ? { step: plan.find((s) => s.id === key)! } : {}), events: [] };
      groupOf.set(key, g);
      groups.push(g);
    }
    return g;
  };
  for (const e of events) if (e.type !== "summary") group(e.step_id).events.push(e);
  // Steps show in plan order (a reordered plan reorders the feed); loose work keeps its place.
  const order = new Map(plan.map((s, i) => [s.id, i]));
  const stepGroups = groups.filter((g) => g.step).sort((a, b) => order.get(a.step!.id)! - order.get(b.step!.id)!);
  const loose = groups.filter((g) => !g.step);
  // Work before any step (looking at the project) leads; work after the last step (final checks) trails.
  const firstStepAt = events.findIndex((e) => e.step_id && known.has(e.step_id));
  const lead = loose.filter((g) => firstStepAt < 0 || events.indexOf(g.events[0]!) < firstStepAt);
  const trail = loose.filter((g) => !lead.includes(g));
  const running = events.filter((e) => e.status === "running" && e.type !== "summary");
  return {
    runId: all[0]?.run_id,
    plan,
    planEditedBy: lastPlan?.details?.editedBy,
    events,
    groups: [...lead, ...stepGroups, ...trail],
    now: running.at(-1),
    currentStep: plan.find((s) => s.status === "running") ?? plan.find((s) => s.status === "pending" || s.status === "awaiting_approval"),
    waiting: events.filter((e) => e.type === "approval_request" && e.status === "awaiting_approval"),
    summary: events.filter((e) => e.type === "summary").at(-1),
    checkpoints: events.filter((e) => e.type === "checkpoint" && e.status === "done"),
    counts: { done: plan.filter((s) => s.status === "done" || s.status === "skipped").length, total: plan.length },
    startedAt: all.map((e) => e.timestamp).sort()[0],
  };
}

/** The board from a task timeline (its "event" items), as saved with the task or kept live. */
export function boardFromTimeline(items: readonly { kind: string; event?: unknown }[] | undefined): BuildBoard | null {
  if (!items?.length) return null;
  const events = items.filter((i) => i.kind === "event").map((i) => asBuildEvent(i.event));
  if (!events.some(Boolean)) return null;
  return buildBoard(events);
}

/**
 * One plain line for a plan step, for the simple view (the default for non-technical builders):
 * what changed and whether its checks passed, in words, instead of every file, command and test.
 */
export interface StepDigest {
  /** "6 changes · 2 checks passed · fixed 1 problem" (empty when nothing has happened yet). */
  line: string;
  changes: number;
  checksPassed: number;
  checksFailed: number;
  /** Problems found and then fixed in this step (a failed check followed by a pass). */
  fixed: number;
  /** The agent's latest one-sentence note on this step ("Adding the photo grid now."). */
  note?: string;
  /** Still failing and not retried yet: worth showing even in the simple view. */
  openProblem?: BuildEvent;
  /** The step's checkpoint, for "Revert to here". */
  checkpoint?: BuildEvent;
  /** Approvals in this step still waiting for the user (always shown). */
  waiting: BuildEvent[];
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export function stepDigest(events: readonly BuildEvent[]): StepDigest {
  const changes = events.filter((e) => e.type === "file_edit" && e.status === "done").length;
  const checks = events.filter((e) => (e.type === "browser_test" || e.type === "api_test") && e.status !== "running");
  const checksPassed = checks.filter((e) => e.status === "done").length;
  const errors = events.filter((e) => e.type === "error");
  const lastError = errors.at(-1);
  // A later passing check means the problem was dealt with.
  const passedAfter = (e: BuildEvent) => events.some((x) => x.timestamp > e.timestamp && (x.type === "browser_test" || x.type === "api_test" || x.type === "command") && x.status === "done");
  const open = lastError && !passedAfter(lastError) ? lastError : undefined;
  const fixed = errors.filter((e) => e !== open).length;
  const checksFailed = checks.length - checksPassed;
  const parts = [changes ? plural(changes, "change") : "", checksPassed ? `${plural(checksPassed, "check")} passed` : "", fixed ? `fixed ${plural(fixed, "problem")}` : ""].filter(Boolean);
  const note = events.filter((e) => e.type === "thinking" && /^n/.test(e.id) && !e.details?.text).at(-1)?.title;
  return {
    line: parts.join(" · "),
    changes,
    checksPassed,
    checksFailed,
    fixed,
    ...(note ? { note } : {}),
    ...(open ? { openProblem: open } : {}),
    ...(events.some((e) => e.type === "checkpoint") ? { checkpoint: events.filter((e) => e.type === "checkpoint").at(-1) } : {}),
    waiting: events.filter((e) => e.type === "approval_request" && e.status === "awaiting_approval"),
  };
}

/**
 * The now-doing line in everyday words: "Writing the login page", "Testing it on a phone",
 * "Checking the app works". Technical titles (commands, file names) are kept for the details view.
 */
export function plainNow(e: BuildEvent | undefined, step?: PlanStep): string {
  if (!e) return step ? step.title : "Getting started";
  switch (e.type) {
    case "file_edit":
      return step ? `Working on: ${step.title}` : "Writing code";
    case "browser_test":
      return e.details?.viewport === "mobile" ? "Testing it on a phone screen" : "Testing it in a browser";
    case "api_test":
      return "Testing the app's server";
    case "command":
      return /build|check/i.test(e.title) ? "Checking the app builds" : /test/i.test(e.title) ? "Running the tests" : /install/i.test(e.title) ? "Installing what the app needs" : "Setting things up";
    case "thinking":
      return /^n/.test(e.id) ? e.title : "Thinking it through";
    case "error":
      return "Fixing a problem it found";
    case "approval_request":
      return "Waiting for your approval";
    default:
      return e.title;
  }
}

/** "Retrying (1/3)", or "Failed 3 times" once the tries are used up. */
export function retryLabel(attempt: number, max = MAX_STEP_ATTEMPTS): string {
  return attempt >= max ? `Failed ${max} times` : `Retrying (${attempt}/${max})`;
}

/** "12s", "3m 05s", "1h 02m". */
export function formatDuration(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${String(s % 60).padStart(2, "0")}s`;
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, "0")}m`;
}

/** Opening filler the agent must not use ("Great!", "Perfect, now…"). */
const FILLER = /(^\s*|[.!?]\s+|\n\s*)(?:great|perfect|excellent|awesome|amazing|fantastic|wonderful|nice|cool|sure thing|alright|absolutely|certainly|of course)\s*[!.,:—-]+\s*(\S?)/gi;

/**
 * Removes cheerleading filler from agent narration. "Great! The build passes." → "The build
 * passes." Words used as content stay ("a great hero image").
 */
export function stripFiller(text: string): string {
  let out = text;
  // Twice: "Great! Perfect. Done" has back-to-back filler.
  for (let i = 0; i < 2; i++) out = out.replace(FILLER, (_m, lead: string, next: string) => lead + next.toUpperCase());
  return out.trim();
}

/** Lines added and removed in a unified diff. */
export function diffStats(diff: string | undefined): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  for (const l of (diff ?? "").split("\n")) {
    if (l.startsWith("+++") || l.startsWith("---")) continue;
    if (l.startsWith("+")) added++;
    else if (l.startsWith("-")) removed++;
  }
  return { added, removed };
}

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

/**
 * Merges a revised plan (from the agent's update_plan, or the user's edits) into the current one:
 * steps keep their ids when given, or are matched by title, so events stay under their step after
 * a reorder or a rename. New steps get fresh ids. Statuses come from the revision when given.
 */
export function mergePlan(current: readonly PlanStep[], next: readonly { id?: string; title: string; status?: BuildEventStatus }[], newId: () => string): PlanStep[] {
  const used = new Set<string>();
  const out: PlanStep[] = [];
  for (const n of next) {
    const title = n.title.trim().slice(0, 200);
    if (!title) continue;
    const match = (n.id ? current.find((c) => c.id === n.id && !used.has(c.id)) : undefined) ?? current.find((c) => !used.has(c.id) && norm(c.title) === norm(title));
    const id = match?.id ?? newId();
    used.add(id);
    out.push({ id, title, status: n.status && isStatus(n.status) ? n.status : (match?.status ?? "pending") });
  }
  return out.slice(0, 20);
}

/** Plan steps from the agent's <plan> text (the "Design:" line is a note, not a step). */
export function planStepsFromText(text: string, newId: () => string): PlanStep[] {
  const body = text.match(/<plan>([\s\S]*?)(<\/plan>|$)/i)?.[1] ?? text;
  return body
    .split("\n")
    .map((l) => l.replace(/^\s*(\d+[.)]|[-*•])\s*/, "").trim())
    .filter((l) => l.length > 3 && !/^design\s*:/i.test(l))
    .slice(0, 12)
    .map((title) => ({ id: newId(), title: title.slice(0, 200), status: "pending" as const }));
}

/** The plan as the agent reads it (ids let it name steps in update_plan). */
export function planForAgent(plan: readonly PlanStep[]): string {
  return plan.map((s, i) => `${i + 1}. [${s.id}] ${s.title} (${s.status})`).join("\n");
}

/** Splits the agent's <summary> into the card's sections. Unlabelled text counts as "built". */
export function parseSummarySections(text: string): Pick<SummaryDetails, "built" | "manual" | "limitations"> {
  const out = { built: [] as string[], manual: [] as string[], limitations: [] as string[] };
  let into: keyof typeof out | "skip" = "built";
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (!line) continue;
    const head = line.replace(/^#+\s*|\*\*/g, "").replace(/:$/, "").trim().toLowerCase();
    if (/^(what (i|was) built|built|what's new|changes|what changed)$/.test(head)) {
      into = "built";
      continue;
    }
    if (/^(check (it )?(manually|yourself|by hand)|what to check( manually)?|please check|manual checks?|to check)$/.test(head)) {
      into = "manual";
      continue;
    }
    if (/^(known )?limitations?$|^(not done|left to do|what's left|known issues|still to do)$/.test(head)) {
      into = "limitations";
      continue;
    }
    const inline = line.match(/^\*{0,2}(check (manually|yourself)|what to check|limitations?|known limitations|not done)\*{0,2}\s*:\s*(.+)$/i);
    if (inline) {
      (/limit|not done/i.test(inline[1]!) ? out.limitations : out.manual).push(inline[3]!.trim());
      continue;
    }
    if (/^tested\b|^what (i|was) tested|^how i (checked|tested) it/i.test(head)) {
      into = "skip"; // the platform reports the checks itself; the model's claims aren't repeated
      continue;
    }
    if (into === "skip") continue;
    out[into].push(line.replace(/^[-*•]\s*|^\d+[.)]\s*/, "").trim());
  }
  return out;
}

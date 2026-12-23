/**
 * Phased building for large apps (capability phasedBuild). See @codaq/core/phases for the
 * SPEC.md format. This file holds the server side:
 *  - the run state per project (DynamoDB PROJECT#id / PHASED): auto-continue or ask after each
 *    phase, cost per phase and for the whole project, and where it is;
 *  - the briefs the agent gets: the planner (writes SPEC.md only) and each phase (SPEC.md plus a
 *    small file map, never the chat history);
 *  - queuing the next phase (or a retry) as a fresh worker, followed live by the editor.
 */
import { GetCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { InvokeCommand, LambdaClient } from "@aws-sdk/client-lambda";
import { PHASE_COST_MICRO, PHASED_ANNOUNCE, PHASED_SPEC, parsePhases, phaseStatus, type Phase, type RequestSize } from "@codaq/core";
import { ddb, newId, nowIso } from "../lib/db.js";
import { env } from "../lib/env.js";
import { startLive } from "../lib/live.js";
import { sendTo } from "../lib/ws.js";
import { fileMap } from "./handoff.js";

export type PhaseMode = "auto" | "ask";
export interface PhaseJob {
  run: number;
  mode: PhaseMode;
  /** Retries of this phase after a capacity/quota error or an unfinished run (0 = first try). */
  attempt?: number;
  /**
   * Waits at the spending limit before the phase could start (no work ran). Counted apart from
   * attempt, so waiting out the limit doesn't use up the phase's retries.
   */
  waits?: number;
}

export interface PhasedState {
  mode: PhaseMode;
  status: "planned" | "running" | "waiting" | "paused" | "done";
  current?: number;
  total?: number;
  /** Customer credit (µ$) per phase number, and for the whole phased project. */
  costs?: Record<string, number>;
  totalMicro?: number;
  /** A phase whose checks didn't pass keeps its work as this draft; retrying it starts from there. */
  draftId?: string;
  draftPhase?: number;
  updatedAt?: string;
}

const key = (projectId: string) => ({ PK: `PROJECT#${projectId}`, SK: "PHASED" });
/** Retries of one phase after a capacity or quota error before it pauses for the user. */
export const MAX_PHASE_RETRIES = 6;
/** Wait before retry `attempt` (1-based): 30 s, 60 s, 2 min, 4 min, then 5 min. */
export const retryDelayMs = (attempt: number) => Math.min(300_000, 30_000 * 2 ** Math.max(0, attempt - 1));

export async function getPhased(projectId: string): Promise<PhasedState | null> {
  const r = await ddb.send(new GetCommand({ TableName: env.tableName, Key: key(projectId), ConsistentRead: true }));
  return (r.Item as PhasedState | undefined) ?? null;
}

export async function setPhased(projectId: string, patch: Partial<Omit<PhasedState, "costs" | "totalMicro">>): Promise<void> {
  const entries = Object.entries({ ...patch, updatedAt: nowIso() }).filter(([, v]) => v !== undefined);
  await ddb.send(
    new UpdateCommand({
      TableName: env.tableName,
      Key: key(projectId),
      UpdateExpression: `SET ${entries.map((_, i) => `#k${i} = :v${i}`).join(", ")}`,
      ExpressionAttributeNames: Object.fromEntries(entries.map(([k], i) => [`#k${i}`, k])),
      ExpressionAttributeValues: Object.fromEntries(entries.map(([, v], i) => [`:v${i}`, v])),
    }),
  );
}

/** Adds a phase's charge to its own total and to the project's. */
export async function addPhaseCost(projectId: string, n: number, micro: number): Promise<{ phaseMicro: number; totalMicro: number }> {
  if (micro <= 0) {
    const s = await getPhased(projectId);
    return { phaseMicro: Number(s?.costs?.[String(n)] ?? 0), totalMicro: Number(s?.totalMicro ?? 0) };
  }
  // Two steps: DynamoDB can't create the map and ADD into a key of it in one update.
  await ddb.send(new UpdateCommand({ TableName: env.tableName, Key: key(projectId), UpdateExpression: "SET costs = if_not_exists(costs, :empty)", ExpressionAttributeValues: { ":empty": {} } }));
  const r = await ddb.send(
    new UpdateCommand({
      TableName: env.tableName,
      Key: key(projectId),
      UpdateExpression: "ADD costs.#n :m, totalMicro :m",
      ExpressionAttributeNames: { "#n": String(n) },
      ExpressionAttributeValues: { ":m": micro },
      ReturnValues: "ALL_NEW",
    }),
  );
  const a = r.Attributes as PhasedState;
  return { phaseMicro: Number(a.costs?.[String(n)] ?? micro), totalMicro: Number(a.totalMicro ?? micro) };
}

const usd = (m: number) => `$${(m / 1e6).toFixed(2)}`;

/** The cost warning before a large build starts. */
export function costEstimate(phases: number, balanceMicro: number): { lowMicro: number; highMicro: number; text: string } {
  const lowMicro = phases * PHASE_COST_MICRO.low;
  const highMicro = phases * PHASE_COST_MICRO.high;
  const share = balanceMicro > 0 ? Math.round((highMicro / balanceMicro) * 100) : 100;
  const text =
    share >= 100
      ? `Building all ${phases} phases will likely use ${usd(lowMicro)}-${usd(highMicro)} of credit, which is more than your balance (${usd(balanceMicro)}). Codaq stops at a finished phase if credit runs out, so you keep a working app.`
      : `Building all ${phases} phases will likely use ${usd(lowMicro)}-${usd(highMicro)} of credit (up to about ${share}% of your balance).`;
  return { lowMicro, highMicro, text };
}

/** What the planner agent is told (it may only write SPEC.md). */
const DEEP_PLAN = `
This is a deep build: design it like the lead engineer of a real product before anyone writes code.
- Plan 5-10 phases rather than 4-8.
- Add a "## Users and permissions" section: every role, and what each may see and do.
- Add a "## Security and data" section: how access is checked on the server, what is validated, which actions are logged, and for money: amounts as integers, a ledger, no double spending, safe retries.
- Include what a real product of this kind needs even if unasked (an admin area, account settings, empty and error states), and list those additions in the summary so the user can remove them.
- In "Database schema" give types, keys and indexes; in "Pages and routes" give each page's purpose and main actions.`;

export function phasePlanBrief(size: RequestSize | null, existingSpec: string | undefined, deep = false): string {
  return `(Codaq: phased build. ${existingSpec ? "The user wants to change the phase plan below. Keep phases that are already done ([x]) exactly as they are and in place; change, add, remove or reorder only the unfinished ones as they ask." : `${PHASED_ANNOUNCE} Request size: ${size?.reason ?? "large"}.`}
Write the plan to ${PHASED_SPEC} at the project root (use write_file; it is the only file you may write in this task, and nothing is built yet). Use exactly these sections:

# SPEC
## Goal
One short paragraph: what the app is and who uses it.
## Phases
A checklist, one line per phase, numbered: "- [ ] 1. Foundation — sign-in, staff roles, the database and the app layout". Phase 1 is always the foundation (auth and roles, database, layout and navigation). Then one phase per major feature, each small enough to build and test on its own (about 3-8 files). The last phase is "Polish and deploy". 4-8 phases.
## Database schema
Every table with its columns and relations (the foundation creates them; later phases may add columns).
## Pages and routes
Every page with its route, and which phase builds it.
## Key decisions
Stack, data storage, roles and permissions, anything the user asked for. Always include "Preview and
testing": the app must work in Codaq's preview, which has no server, through the in-browser demo
backend (add_module mobile-web: api() calls go to demoRoute handlers when API_URL is empty; sign-in
with auth-otp and registerAuthDemo, code 123456, or an equivalent demo sign-in). Write the exact demo
sign-in steps for each role here (e.g. "Admin: phone 0800 000 0001, code 123456"), so Codaq's visitor
tester and the owner can sign in.
## Phase log
(empty: Codaq adds a summary here as each phase passes its tests)

${deep ? `${DEEP_PLAN}\n\n` : ""}Then end with a <summary> of two or three short sentences for a non-technical reader: the phases in plain words, and that they can edit the plan or start building.)${existingSpec ? `\n\nCurrent ${PHASED_SPEC}:\n${existingSpec.slice(0, 12_000)}` : ""}`;
}

/** What a phase run is told: SPEC.md is the memory; build this phase only. */
export function phaseRunBrief(phase: Phase, phases: Phase[], spec: string, files: Record<string, string>): string {
  const done = phases.filter((p) => p.done);
  const map = fileMap(files, []);
  return `(Codaq: phased build. You are building Phase ${phase.n} of ${phases.length}: ${phase.title}${phase.detail ? ` — ${phase.detail}` : ""}.
${done.length ? `Already built and tested: ${done.map((p) => `Phase ${p.n} ${p.title}`).join(", ")}. Don't redo them; keep them working.` : "This is the first phase: the project is new."}
${PHASED_SPEC} below is the project's memory (goal, schema, routes, decisions, what earlier phases built). Follow it instead of guessing; read the files you need before changing them.
Rules:
- Build ONLY Phase ${phase.n}. Don't start later phases, even small parts of them.
- No placeholders for later phases: no "coming soon" or "available in Phase N" pages, cards or menu
  items. Each later phase adds its own pages and menu items when it's built.
- The preview has no server: every endpoint this phase adds or uses also gets an in-browser demo handler
  (demoRoute with demoTable data, using the same rules as the server), and sign-in works with the demo
  sign-in in Key decisions.${done.length ? "" : " This first phase sets that up: add_module mobile-web and auth-otp (registerAuthDemo), seed one demo user per role, and write their sign-in steps under Key decisions."} Codaq's visitor tester uses the app exactly like that, and a feature that only works against the real server counts as not working.
- When it's built, check it works: the build passes, the app loads, this phase's forms and pages work, its endpoints respond, and the earlier phases' features still work.
- Update ${PHASED_SPEC} before you finish: the database schema, pages and routes and key decisions as they now are. Don't tick the phase and don't write its Phase log entry: Codaq does both after its own tests pass.
- Finish with a <summary> of one to three plain sentences: what this phase added and what to try.)

${PHASED_SPEC}:
${spec.slice(0, 16_000)}
${map.length ? `\nProject files:\n${map.join("\n")}` : ""}`;
}

/** The visitor-style tester checks this phase and everything earlier phases built. */
export function phaseTestRequest(goal: string, phase: Phase, phases: Phase[], spec = ""): string {
  const upTo = phases.filter((p) => p.n <= phase.n);
  // The tester needs what a real user would be told: demo sign-in details and other key decisions
  // (without them it can't sign in and reports every feature behind sign-in as broken).
  const decisions = spec.match(/##\s+key decisions\s*\n([\s\S]*?)(\n##\s|$)/i)?.[1]?.trim().slice(0, 1200) ?? "";
  const later = phases.filter((p) => p.n > phase.n);
  return `${goal}\nBuilt so far (test all of these):\n${upTo.map((p) => `- ${p.title}${p.detail ? `: ${p.detail}` : ""}`).join("\n")}${later.length ? `\nNot built yet (later phases; don't test them): ${later.map((p) => p.title).join(", ")}.` : ""}${decisions ? `\n\nKey decisions (includes the demo sign-in details to use):\n${decisions}` : ""}`;
}

/**
 * What the design reviewer of a phase is told: only what's built so far. The project goal lists
 * every feature, so a reviewer given it marks down "requirements" for features of later (or
 * removed) phases.
 * Whether features work is the visitor tester's job.
 */
export function phaseDesignRequest(phase: Phase, phases: Phase[]): string {
  const upTo = phases.filter((p) => p.n <= phase.n);
  const later = phases.filter((p) => p.n > phase.n);
  return `An app built in phases; this is the design check after Phase ${phase.n} of ${phases.length}.\nBuilt so far (judge the design of these, and that they're all there):\n${upTo.map((p) => `- ${p.title}${p.detail ? `: ${p.detail}` : ""}`).join("\n")}${later.length ? `\nNot built yet, on purpose (later phases): ${later.map((p) => p.title).join(", ")}. Their absence is expected: don't mark it down or list it as a problem.` : "\nThis is the last phase: the whole app is built."}\nAnything not listed above is out of scope for this check.`;
}

/**
 * A design review of a phase judged against what that phase delivers: problems about features of
 * later phases ("no Stock Movements item in the sidebar" during Phase 3 of 7) or about only seeing
 * the sign-in page are dropped, and a phase whose remaining problems are none passes if the review
 * was close.
 */
export function scopeDesignReview(review: { overall: number; passed: boolean; problems: string[] }, phase: Phase, phases: Phase[], passScore: number): { passed: boolean; problems: string[]; dropped: string[] } {
  if (review.passed) return { passed: true, problems: [], dropped: [] };
  const words = (t: string) => t.toLowerCase().replace(/[^a-z0-9 ]+/g, " ").split(/\s+/).filter((w) => w.length > 3 && !/^(page|pages|with|from|that|this|their|item|items|view|list|management)$/.test(w));
  const stem = (w: string) => w.replace(/(ies|es|s)$/, "");
  const now = new Set(phases.filter((p) => p.n <= phase.n).flatMap((p) => words(`${p.title} ${p.detail}`).map(stem)));
  const laterTerms = [...new Set(phases.filter((p) => p.n > phase.n).flatMap((p) => words(p.title).map(stem)))].filter((w) => !now.has(w));
  const aboutLater = (problem: string) => {
    const ws = new Set(words(problem).map(stem));
    return laterTerms.some((t) => ws.has(t)) || /\b(only (shows?|see|visible).{0,40}(sign.?in|log.?in|otp)|sign.?in (page|screen) only)\b/i.test(problem);
  };
  const dropped = review.problems.filter(aboutLater);
  const problems = review.problems.filter((p) => !aboutLater(p));
  // Nothing left in scope and the review was close: the phase's own work looks right.
  const passed = problems.length === 0 && dropped.length > 0 && review.overall >= passScore - 1.5;
  return { passed, problems: passed ? [] : problems.length ? problems : review.problems, dropped };
}

export const goalOf = (spec: string) => spec.match(/##\s+goal\s*\n([\s\S]*?)(\n##\s|$)/i)?.[1]?.trim().slice(0, 600) ?? "";

const lambda = new LambdaClient({});

/**
 * Starts a phase (the next one, or a retry of this one) as a fresh worker and moves everyone
 * following the current task onto it. `delayMs` waits here first (a retry with backoff).
 */
export async function queuePhase(
  base: { sub: string; ownerSub?: string; connectionId: string; projectId: string; requestedModel?: string; autonomy?: "ask" | "auto"; prompt?: string; /** The editor draws the Build Board: every phase keeps it. */ board?: boolean },
  phase: Phase,
  job: PhaseJob,
  followers: string[],
  opts: { delayMs?: number; draftId?: string; fromGenerationId?: string; generationId?: string; /** Retry under the same task id (the editor already follows it). */ sameTask?: boolean } = {},
): Promise<string | null> {
  const generationId = opts.generationId ?? newId();
  const prompt = base.prompt ?? `Build Phase ${phase.n}: ${phase.title}`;
  const conns = [...new Set([base.connectionId, ...followers])];
  if (opts.delayMs) await new Promise((r) => setTimeout(r, opts.delayMs));
  const payload = {
    sub: base.sub,
    ownerSub: base.ownerSub,
    connectionId: base.connectionId,
    generationId,
    projectId: base.projectId,
    prompt,
    model: base.requestedModel ?? "auto",
    autonomy: base.autonomy ?? "auto",
    phase: job,
    ...(base.board ? { board: true } : {}),
    ...(opts.draftId ? { draftId: opts.draftId } : {}),
  };
  try {
    if (!opts.sameTask) await startLive({ generationId, projectId: base.projectId, sub: base.sub, prompt, connectionId: base.connectionId, alsoConnections: followers });
    await lambda.send(new InvokeCommand({ FunctionName: env.required("AWS_LAMBDA_FUNCTION_NAME"), InvocationType: "Event", Payload: Buffer.from(JSON.stringify(payload)) }));
  } catch (e) {
    console.error("phase not queued", { projectId: base.projectId, phase: phase.n, err: e });
    for (const c of conns) await sendTo(c, { type: "notice", generationId: opts.fromGenerationId ?? generationId, message: `Codaq couldn't start Phase ${phase.n} on its own. Ask it to continue and it will pick up from Phase ${phase.n}.` });
    return null;
  }
  console.log(JSON.stringify({ event: "PHASE_QUEUED", projectId: base.projectId, phase: phase.n, attempt: job.attempt ?? 0, generationId }));
  if (!opts.sameTask) {
    const resume = { type: "resume" as const, generationId, projectId: base.projectId, prompt, startedAt: new Date().toISOString(), mode: "agent" as const, stage: "routing", transcript: "", pending: [] };
    for (const c of conns) await sendTo(c, resume);
  }
  return generationId;
}

/** "Phase 3 of 6 in progress. Phases 1-2 done." for a phase that is starting. */
export const runningStatus = (phases: Phase[], n: number) => phaseStatus(phases, n);

/**
 * A capacity or quota error before a phase could run: tell the user, wait (30 s, 1 min, 2 min,
 * 4 min, then 5 min) and run the same phase again under the same task, so the editor keeps
 * following it. False when the retries are used up (the phase pauses; "continue" resumes it).
 */
/** Retries used up: the phase shows as paused (it was left "waiting" for a retry that never came). */
export async function pausePhase(projectId: string, run: number): Promise<void> {
  await setPhased(projectId, { status: "paused", current: run }).catch(() => undefined);
}

export async function retryPhaseLater(
  job: { sub: string; ownerSub?: string; connectionId: string; projectId: string; generationId: string; prompt: string; requestedModel?: string; autonomy?: "ask" | "auto"; draftId?: string; phase?: PhaseJob; board?: boolean },
  reason: string,
  specMd?: string,
): Promise<boolean> {
  const ph = job.phase;
  if (!ph) return false;
  const attempt = (ph.waits ?? 0) + 1;
  if (attempt > MAX_PHASE_RETRIES) return false;
  const delayMs = retryDelayMs(attempt);
  const status = phaseStatus(parsePhases(specMd), ph.run);
  await setPhased(job.projectId, { status: "waiting", current: ph.run }).catch(() => undefined);
  await sendTo(job.connectionId, { type: "notice", generationId: job.generationId, message: `${reason}. Nothing is lost: Codaq will retry Phase ${ph.run} in ${Math.round(delayMs / 1000)} seconds (attempt ${attempt} of ${MAX_PHASE_RETRIES}). ${status}`.trim() });
  console.log(JSON.stringify({ event: "PHASE_RETRY_SCHEDULED", projectId: job.projectId, phase: ph.run, attempt, delayMs, reason }));
  const queued = await queuePhase(
    { sub: job.sub, ownerSub: job.ownerSub, connectionId: job.connectionId, projectId: job.projectId, requestedModel: job.requestedModel, autonomy: job.autonomy, prompt: job.prompt, ...(job.board ? { board: true } : {}) },
    { n: ph.run, title: "", detail: "", done: false },
    { ...ph, waits: attempt },
    [],
    { delayMs, generationId: job.generationId, sameTask: true, ...(job.draftId ? { draftId: job.draftId } : {}) },
  );
  return Boolean(queued);
}

/** A phase's real test results in plain words, from the platform's own checks (never the model's claims). */
export function phaseTestLines(
  v: { ok: boolean; failures: string[]; report: Record<string, unknown> } | undefined,
  featureTest?: { results: { feature: string; works: boolean }[] } | null,
  stopped?: string,
): string[] {
  const why: Record<string, string> = { model_error: "the AI model was busy or unavailable", capacity: "Codaq reached its daily spending limit", time: "it ran out of time", budget: "it reached its credit budget", limit: "it reached its step limit", user: "you stopped it", loop: "it kept repeating itself" };
  if (!v) return [stopped ? `Not tested yet: the phase stopped before it finished (${why[stopped] ?? stopped}).` : "The checks didn't run (this phase made no changes to test)."];
  const r = v.report as {
    build?: string[];
    browser?: { rendered?: boolean; pageErrors?: string[]; mobileOverflowPx?: number };
    backend?: { ran?: boolean; failures?: string[] };
    skipped?: string;
  };
  const out: string[] = [];
  if (r.skipped) out.push(`Checks skipped: ${r.skipped}.`);
  if (r.build) out.push(r.build.length ? `Build: failed (${r.build[0]})` : "Build: passed");
  if (r.browser) {
    const errs = r.browser.pageErrors?.length ?? 0;
    out.push(r.browser.rendered === false ? "App loads: no, the page is blank" : `App loads in a browser: yes${errs ? `, with ${errs} runtime error${errs === 1 ? "" : "s"}` : ", no errors"}${(r.browser.mobileOverflowPx ?? 0) > 2 ? "; the phone layout is too wide" : "; phone layout fits"}`);
  }
  const results = featureTest?.results ?? [];
  if (results.length) {
    const bad = results.filter((x) => !x.works).map((x) => x.feature);
    out.push(`Tested like a visitor (this phase and earlier ones): ${results.length - bad.length} of ${results.length} features work${bad.length ? `; not yet: ${bad.slice(0, 3).join(", ")}` : ""}`);
  }
  if (r.backend?.ran) out.push(r.backend.failures?.length ? `Server: ${r.backend.failures[0]}` : "Server: starts and its endpoints respond");
  if (!v.ok && v.failures.length) out.push(`Still failing: ${v.failures.slice(0, 3).join("; ")}`);
  return out;
}

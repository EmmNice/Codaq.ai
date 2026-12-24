import { QueryCommand } from "@aws-sdk/lib-dynamodb";
import { ddb } from "../lib/db.js";
import { env } from "../lib/env.js";
/**
 * Long tasks: when a task runs out of time (the worker Lambda has 15 minutes), its work so far is
 * saved and a fresh worker carries on from a structured hand-off instead of the user having to
 * ask "continue". Built from what the platform recorded, not by another model call, so it is
 * free and can't drift. Capability "longTasks"; the Console sets how many parts a task may use.
 */
import { summaryText } from "../agent/loop.js";

export interface Continuation {
  /** This run's part number (2 = the first continuation). */
  part: number;
  /** The first part's generation id: every part of one task shares it. */
  taskId: string;
  /** "<intent> <complexity>", so the next part skips classification and keeps the same route. */
  route: string;
  /** The text the next part's agent reads after the original request. */
  handoff: string;
  /** Files the earlier parts created or changed: the next part gets their current contents up front. */
  recent?: string[];
  /** The task's part limit, fixed when it started (staff lowering it still applies). */
  maxParts?: number;
  /** The previous part's generation id (a Stop sent to it stops the task). */
  from?: string;
  /** What the earlier parts were charged and cost, and how long they took. */
  prior?: { chargedMicro: number; rawMicro: number; ms: number };
  /** safeDrafts: the previous part's work was held as a draft (checks failing); continue from it. */
  draftId?: string;
  /** Build Board: the plan as it stood, so the next part carries on with the same steps. */
  boardPlan?: { id: string; title: string; status: "pending" | "running" | "done" | "failed" | "skipped" | "awaiting_approval" }[];
}

const PRELOAD_CHARS = 60_000;
const PRELOAD_FILE_CHARS = 15_000;

/**
 * The current contents of the files a later part will most likely touch, so it doesn't spend its
 * first minutes re-reading them (the edit tools require a read first). Read from the project at
 * the start of the part, so they're current. Smallest first, within a size budget.
 */
export function preloadFiles(files: Record<string, string>, recent: string[]): { text: string; paths: string[] } {
  const wanted = [...new Set([...recent, "package.json", "src/App.jsx", "src/App.tsx", "src/main.jsx", "src/main.tsx"])].filter((p) => p in files && files[p]!.length <= PRELOAD_FILE_CHARS && !/(^|\/)package-lock\.json$/.test(p));
  wanted.sort((a, b) => files[a]!.length - files[b]!.length);
  const paths: string[] = [];
  let used = 0;
  for (const p of wanted) {
    if (used + files[p]!.length > PRELOAD_CHARS) continue;
    used += files[p]!.length;
    paths.push(p);
  }
  if (!paths.length) return { text: "", paths };
  const blocks = paths.sort().map((p) => `<file path="${p}">\n${files[p]}\n</file>`);
  return { text: `Current contents of the files you're working on (already read for you; edit them directly):\n${blocks.join("\n")}`, paths };
}

export interface HandoffInput {
  part: number;
  maxParts: number;
  plan: string[];
  finalText: string;
  changed: string[];
  deleted: string[];
  activity: string[];
  failures: string[];
  /** Messages the user sent that the previous part didn't get to. */
  unread: string[];
  /** The project's files, so the next part knows what's there without re-reading everything. */
  files?: Record<string, string>;
}

/** "path (N lines; exports A, B)" for each source file, most recently changed first. */
export function fileMap(files: Record<string, string>, changed: string[], max = 60): string[] {
  const order = [...new Set([...changed, ...Object.keys(files).sort()])].filter((p) => p in files && !/(^|\/)(package-lock\.json|node_modules\/)/.test(p));
  return order.slice(0, max).map((p) => {
    const src = files[p]!;
    const lines = src.split("\n").length;
    const names = [...src.matchAll(/export\s+(?:default\s+)?(?:async\s+)?(?:function|const|class|let)\s+([A-Za-z0-9_]+)/g)].map((m) => m[1]!);
    const routes = [...src.matchAll(/<Route\s+[^>]*path=["']([^"']+)["']/g)].map((m) => m[1]!);
    return `${p} (${lines} lines${names.length ? `; exports ${[...new Set(names)].slice(0, 6).join(", ")}` : ""}${routes.length ? `; routes ${routes.slice(0, 8).join(" ")}` : ""})`;
  });
}

const MAX_CHARS = 6_000;

export function handoffText(i: HandoffInput): string {
  const lines: string[] = [];
  lines.push(
    `(Codaq: this is part ${i.part + 1} of up to ${i.maxParts} of one task. Part ${i.part} reached its time or credit limit for one part; everything it did is saved, so the project files you see are the current state. Carry on from where it stopped. Don't redo work that's done and don't start over. Skip the plan and the design brief (they're below): go straight to the first unfinished step and write code.)`,
  );
  if (i.plan.length) lines.push("", "The plan for the whole task:", ...i.plan.map((s, n) => `${n + 1}. ${s}`));
  const said = summaryText(i.finalText).trim();
  if (said) lines.push("", `Where part ${i.part} got to, in its own words:`, said.slice(0, 1200));
  if (i.changed.length || i.deleted.length) {
    lines.push("", `Files part ${i.part} created or changed: ${i.changed.slice(0, 60).join(", ")}${i.changed.length > 60 ? ` and ${i.changed.length - 60} more` : ""}`);
    if (i.deleted.length) lines.push(`Files it deleted: ${i.deleted.slice(0, 30).join(", ")}`);
  }
  if (i.files && Object.keys(i.files).length) {
    lines.push("", "The project's files now (read a file only when you need to change it or use it; don't re-read files to re-check work that's done):", ...fileMap(i.files, i.changed).map((f) => `- ${f}`));
  }
  const recent = i.activity.filter((l) => l.trim()).slice(-15);
  if (recent.length) lines.push("", "Its last steps:", ...recent.map((l) => `- ${l}`));
  if (i.failures.length) lines.push("", "Checks that were still failing when it stopped:", ...i.failures.slice(0, 8).map((f) => `- ${f.slice(0, 300)}`));
  if (i.unread.length) lines.push("", "Messages the user sent that part " + i.part + " didn't get to (follow them):", ...i.unread.slice(0, 5).map((m) => `- ${m.slice(0, 500)}`));
  lines.push(
    "",
    i.part + 1 >= i.maxParts
      ? "This is the last part: finish the most important remaining steps, run the checks, and end with a <summary> of the whole task, saying plainly what's left if anything is."
      : "Finish the remaining steps, run the checks, then end with a <summary> of the whole task (all parts), not only this part.",
  );
  const text = lines.join("\n");
  return text.length > MAX_CHARS ? `${text.slice(0, MAX_CHARS - 200)}\n…\n${lines.at(-1)}` : text;
}

/** Whether a task that just stopped should continue in a fresh worker. */
export function shouldContinue(c: {
  enabled: boolean;
  stopped?: string;
  part: number;
  maxParts: number;
  agent: boolean;
  readOnly: boolean;
  securityOnly: boolean;
  /** Files changed: a part that did nothing won't do better next time. */
  progress: boolean;
  /** The task's parts so far are below the Console's per-task cost cap. */
  withinBudget: boolean;
}): boolean {
  // Out of time, or out of this part's credit budget: a big build carries on in a fresh part (each
  // part reserves its own budget, so the customer's balance and spending limit still apply).
  return c.enabled && (c.stopped === "time" || c.stopped === "budget" || c.stopped === "limit" || c.stopped === "model_error") && c.part < c.maxParts && c.agent && !c.readOnly && !c.securityOnly && c.progress && c.withinBudget;
}


/**
 * What a later "continue" needs from a task that stopped unfinished (Stop, out of time, credit or
 * steps, a crash): its goal, plan, where it got to, the files it touched and what still failed.
 * Saved on the task's generation record; read back by lastResume().
 */
export function resumeText(i: { prompt: string; plan: string[]; finalText: string; changed: string[]; deleted: string[]; activity: string[]; failures: string[]; files: Record<string, string>; why: string }): string {
  const reason: Record<string, string> = { user: "the user stopped it", time: "it ran out of time", budget: "it reached its credit budget", limit: "it reached its step limit", loop: "a step kept failing", model_error: "the AI model failed", error: "it ran into a problem" };
  const lines = [
    `(Codaq: the user wants you to continue the previous task, which stopped before it was finished because ${reason[i.why] ?? i.why}. Everything it did is saved, so the project files are its current state. Carry on from where it stopped: don't start over, don't redo finished work, skip a new plan and design brief, and go to the first unfinished step.)`,
    "",
    `The task: ${i.prompt.slice(0, 1500)}`,
  ];
  if (i.plan.length) lines.push("", "Its plan:", ...i.plan.map((s, n) => `${n + 1}. ${s}`));
  const said = summaryText(i.finalText).trim();
  if (said) lines.push("", "Where it got to, in its own words:", said.slice(0, 1200));
  if (i.changed.length || i.deleted.length) {
    lines.push("", `Files it created or changed: ${i.changed.slice(0, 60).join(", ")}${i.changed.length > 60 ? ` and ${i.changed.length - 60} more` : ""}`);
    if (i.deleted.length) lines.push(`Files it deleted: ${i.deleted.slice(0, 30).join(", ")}`);
  }
  if (Object.keys(i.files).length) lines.push("", "The project's files now:", ...fileMap(i.files, i.changed).map((f) => `- ${f}`));
  const recent = i.activity.filter((l) => l.trim()).slice(-15);
  if (recent.length) lines.push("", "Its last steps:", ...recent.map((l) => `- ${l}`));
  if (i.failures.length) lines.push("", "Checks still failing when it stopped:", ...i.failures.slice(0, 8).map((f) => `- ${f.slice(0, 300)}`));
  lines.push("", "Finish the remaining steps, run the checks, and end with a <summary> of the whole task.");
  const text = lines.join("\n");
  return text.length > MAX_CHARS ? `${text.slice(0, MAX_CHARS - 120)}\n…\n${lines.at(-1)}` : text;
}

/** The latest task on a project, if it stopped unfinished: its resume note and the files it changed. */
export async function lastResume(projectId: string): Promise<{ text: string; changed: string[] } | null> {
  const r = await ddb.send(new QueryCommand({ TableName: env.tableName, KeyConditionExpression: "PK = :pk AND begins_with(SK, :g)", ExpressionAttributeValues: { ":pk": `PROJECT#${projectId}`, ":g": "GEN#" }, ScanIndexForward: false, Limit: 1 }));
  const g = r.Items?.[0];
  if (!g || typeof g.resume !== "string") return null;
  return { text: g.resume, changed: Array.isArray(g.files) ? (g.files as string[]) : [] };
}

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
}

const MAX_CHARS = 6_000;

export function handoffText(i: HandoffInput): string {
  const lines: string[] = [];
  lines.push(
    `(Codaq: this is part ${i.part + 1} of up to ${i.maxParts} of one task. Part ${i.part} ran out of time; everything it did is saved, so the project files you see are the current state. Carry on from where it stopped. Don't redo work that's done and don't start over.)`,
  );
  if (i.plan.length) lines.push("", "The plan for the whole task:", ...i.plan.map((s, n) => `${n + 1}. ${s}`));
  const said = summaryText(i.finalText).trim();
  if (said) lines.push("", `Where part ${i.part} got to, in its own words:`, said.slice(0, 1200));
  if (i.changed.length || i.deleted.length) {
    lines.push("", `Files part ${i.part} created or changed: ${i.changed.slice(0, 60).join(", ")}${i.changed.length > 60 ? ` and ${i.changed.length - 60} more` : ""}`);
    if (i.deleted.length) lines.push(`Files it deleted: ${i.deleted.slice(0, 30).join(", ")}`);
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
  /** Files changed or tool calls made: a part that did nothing won't do better next time. */
  progress: boolean;
}): boolean {
  return c.enabled && c.stopped === "time" && c.part < c.maxParts && c.agent && !c.readOnly && !c.securityOnly && c.progress;
}

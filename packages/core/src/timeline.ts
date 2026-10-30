/**
 * The task timeline: what the customer sees while the agent works (and afterwards), shared by the
 * web app and the mobile app so both show the same thing:
 *
 *   Short narration from the agent ("The build passes, so I'll check it in a browser.")
 *   ┌ Thought (2) + Tools (3) ─────────────┐   ← one block per stretch of work
 *   │  italic reasoning                      │
 *   │  ✓ Wrote Layout.jsx          ›        │   ← each tool opens to show what it did
 *   │  ✓ Ran the tests             ›        │
 *   └────────────────────────────────────────┘
 *   More narration…
 *
 * The plan the agent writes for itself is never part of it.
 *
 * The server sends `step` messages; clients fold them with applyStep() and draw groupTimeline().
 */

import type { BuildEvent } from "./build-board.js";

export type ToolStatus = "running" | "ok" | "error";

/** What a tool did, for the row's detail view (each part size-capped by the server). */
export interface ToolDetail {
  path?: string;
  /** Unified diff of an edit. */
  diff?: string;
  /** The code of a new or rewritten file (start of it). */
  code?: string;
  /** Code language hint from the file name (jsx, ts, css, py…). */
  lang?: string;
  command?: string;
  output?: string;
  exitCode?: number;
  /** Problems a check found. */
  problems?: string[];
  /** Anything else worth showing (a browser check's visible text, a search's matches…). */
  text?: string;
  /** The detail was cut to fit. */
  truncated?: boolean;
}

export type TimelineItem =
  | { kind: "say"; id: string; text: string }
  | { kind: "think"; id: string; text: string }
  | { kind: "tool"; id: string; tool: string; label: string; status: ToolStatus; detail?: ToolDetail; hasDetail?: boolean }
  | { kind: "check"; id: string; text: string; ok?: boolean }
  /** A Build Board event (build-board.ts); a newer copy with the same id replaces it. */
  | { kind: "event"; id: string; event: BuildEvent };

/** One server message: a new item, or an update to an existing one (same id). */
export type TimelineStep = TimelineItem | { kind: "update"; id: string; status?: ToolStatus; label?: string; detail?: ToolDetail; hasDetail?: boolean };

const MAX_ITEMS = 600;

/** Folds one step into the timeline (immutable; unknown updates are ignored). */
export function applyStep(items: readonly TimelineItem[], step: TimelineStep): TimelineItem[] {
  if (step.kind === "update") {
    const i = items.findIndex((x) => x.id === step.id);
    if (i < 0) return items as TimelineItem[];
    const cur = items[i]!;
    if (cur.kind !== "tool") return items as TimelineItem[];
    const next = [...items];
    next[i] = { ...cur, ...(step.status ? { status: step.status } : {}), ...(step.label ? { label: step.label } : {}), ...(step.detail ? { detail: step.detail } : {}), ...(step.hasDetail !== undefined ? { hasDetail: step.hasDetail } : {}) };
    return next;
  }
  const at = items.findIndex((x) => x.id === step.id);
  if (at >= 0) {
    const next = [...items];
    next[at] = step;
    return next;
  }
  const next = [...items, step];
  return next.length > MAX_ITEMS ? next.slice(next.length - MAX_ITEMS) : next;
}

export type TimelineBlock =
  | { type: "say"; id: string; text: string }
  | { type: "work"; id: string; items: Exclude<TimelineItem, { kind: "say" } | { kind: "event" }>[]; thoughts: number; tools: number; running: boolean; current?: string; lead?: string };

/**
 * Groups the flat timeline the way Kiro shows it: a short narration that leads straight into work
 * ("Let me read the files I'll change." → the reads it then does) is folded into that work block
 * as its `lead`, so the thought and the actions it triggered read as one unit — not a floating
 * sentence sitting above a separate "Tools (N)" box. A narration with no work after it (a closing
 * remark, or two narrations in a row) stands alone as prose.
 */
export function groupTimeline(items: readonly TimelineItem[]): TimelineBlock[] {
  const out: TimelineBlock[] = [];
  let work: Extract<TimelineBlock, { type: "work" }> | null = null;
  let lead: { id: string; text: string } | null = null;
  for (const it of items) {
    if (it.kind === "event") continue; // drawn by the Build Board, not the classic timeline
    if (it.kind === "say") {
      // A narration that didn't lead any work (two in a row) becomes its own block.
      if (lead) out.push({ type: "say", id: lead.id, text: lead.text });
      work = null;
      lead = { id: it.id, text: it.text };
      continue;
    }
    if (!work) {
      work = { type: "work", id: `w-${it.id}`, items: [], thoughts: 0, tools: 0, running: false, ...(lead ? { lead: lead.text } : {}) };
      lead = null;
      out.push(work);
    }
    work.items.push(it);
    if (it.kind === "think") work.thoughts++;
    if (it.kind === "tool") {
      work.tools++;
      if (it.status === "running") {
        work.running = true;
        work.current = it.label;
      }
    }
  }
  // A trailing narration with no work after it stands alone.
  if (lead) out.push({ type: "say", id: lead.id, text: lead.text });
  return out;
}

/** "Thought (2) + Tools (3)", "Tools (1)", "Thought (1)". */
export function workTitle(b: { thoughts: number; tools: number }): string {
  const parts = [b.thoughts ? `Thought (${b.thoughts})` : "", b.tools ? `Tools (${b.tools})` : ""].filter(Boolean);
  return parts.join(" + ") || "Working";
}

/**
 * Splits a model turn's text into what the customer sees: reasoning in <thinking> tags becomes
 * "think", the rest is narration ("say"). The agent's own <plan> and the final <summary> (shown as
 * the reply itself) are left out.
 */
export function splitTurnText(text: string): { think: string[]; say: string } {
  const think: string[] = [];
  let rest = text.replace(/<thinking>([\s\S]*?)(<\/thinking>|$)/gi, (_m, t: string) => {
    if (t.trim()) think.push(t.trim());
    return "";
  });
  rest = rest
    .replace(/<plan>[\s\S]*?(<\/plan>|$)/gi, "")
    .replace(/<summary>[\s\S]*?(<\/summary>|$)/gi, "")
    .replace(/<\/?(response|answer)>/gi, "")
    .trim();
  return { think, say: rest };
}

/** The language hint for a file path's code block. */
export function codeLang(path: string): string {
  const ext = path.split(".").pop()?.toLowerCase() ?? "";
  return ({ js: "javascript", jsx: "jsx", ts: "typescript", tsx: "tsx", css: "css", html: "html", json: "json", md: "markdown", py: "python", go: "go", sql: "sql", sh: "bash", yml: "yaml", yaml: "yaml" } as Record<string, string>)[ext] ?? "text";
}

/**
 * A plain stop request typed into the chat while a task runs ("stop", "Stop!", "cancel it",
 * "please stop"): clients treat it as the Stop button instead of sending it to the agent.
 */
export function isStopRequest(text: string): boolean {
  const t = text.trim().toLowerCase().replace(/[.!?\s]+$/g, "");
  return /^(please\s+)?(stop|cancel|halt|abort|end)(\s+(it|now|this|the task|that|working|please))?$/.test(t) || /^stop\s+(it\s+)?(right\s+)?now$/.test(t);
}

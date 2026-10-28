/**
 * Specs (like Kiro's): a feature written down before it is built, as three Markdown files in the
 * project, so the owner can review and edit them like any other file:
 *
 *   .codaq/specs/<feature>/requirements.md  user stories with numbered acceptance criteria (EARS:
 *                                           "WHEN … THE app SHALL …")
 *   .codaq/specs/<feature>/design.md        how it will be built: architecture, components, data,
 *                                           errors, testing
 *   .codaq/specs/<feature>/tasks.md         a checklist of small tasks, each linked to the
 *                                           requirements it satisfies
 *
 * Spec mode writes (or revises) these files and nothing else. Each task is then run on its own
 * ("Run task 2") or in order ("Run all"), and the agent ticks it off in tasks.md when it's done.
 * Shared by the API, the web editor and the mobile app.
 */

export const SPEC_ROOT = ".codaq/specs/";
export const SPEC_FILES = ["requirements.md", "design.md", "tasks.md"] as const;

export interface SpecTask {
  /** "1", "2", "2.1"… as written in tasks.md. */
  id: string;
  title: string;
  done: boolean;
  /** Indented sub-task (e.g. 2.1 under 2). */
  sub: boolean;
  /** Requirement numbers the task cites ("_Requirements: 1.1, 2.3_"). */
  requirements: string[];
}

export interface SpecSummary {
  name: string;
  dir: string;
  hasRequirements: boolean;
  hasDesign: boolean;
  hasTasks: boolean;
  tasks: SpecTask[];
  done: number;
  total: number;
  /** The first task not done yet (sub-tasks before their parent), or null when all are done. */
  next: SpecTask | null;
}

const TASK_LINE = /^(\s*)[-*]\s+\[( |x|X)\]\s+(?:(\d+(?:\.\d+)*)[.)]?\s+)?(.+?)\s*$/;
const REQ_LINE = /_?Requirements?:\s*([\d.,\s]+)_?/i;

/** The checklist in a tasks.md file, in order. Lines that aren't checkboxes are ignored. */
export function parseTasks(markdown: string): SpecTask[] {
  const out: SpecTask[] = [];
  let auto = 0;
  for (const line of markdown.replace(/\r\n/g, "\n").split("\n")) {
    const m = line.match(TASK_LINE);
    if (m) {
      const sub = m[1]!.replace(/\t/g, "  ").length >= 2;
      const id = m[3] ?? String(++auto);
      out.push({ id, title: m[4]!.replace(/\*\*/g, "").trim(), done: m[2] !== " ", sub, requirements: [] });
      continue;
    }
    const r = line.match(REQ_LINE);
    const last = out.at(-1);
    if (r && last) last.requirements.push(...r[1]!.split(/[,\s]+/).filter(Boolean));
  }
  return out;
}

/** The first unfinished leaf task: a parent with open sub-tasks is done through them. */
export function nextTask(tasks: SpecTask[]): SpecTask | null {
  for (let i = 0; i < tasks.length; i++) {
    const t = tasks[i]!;
    if (t.done) continue;
    if (!t.sub) {
      // A parent with an open sub-task is done through it: that sub-task comes next.
      let j = i + 1;
      while (j < tasks.length && tasks[j]!.sub) {
        if (!tasks[j]!.done) return tasks[j]!;
        j++;
      }
    }
    return t;
  }
  return null;
}

/** Ticks one task in tasks.md (exported for the server's own bookkeeping and tests). */
export function markTaskDone(markdown: string, id: string): string {
  return markdown
    .split("\n")
    .map((line) => {
      const m = line.match(TASK_LINE);
      return m && m[3] === id && m[2] === " " ? line.replace("[ ]", "[x]") : line;
    })
    .join("\n");
}

/** Every spec in a project, by folder name, with its task progress. */
export function listSpecs(files: Record<string, string>): SpecSummary[] {
  const names = new Set<string>();
  for (const p of Object.keys(files)) {
    if (!p.startsWith(SPEC_ROOT)) continue;
    const name = p.slice(SPEC_ROOT.length).split("/")[0];
    if (name && p.split("/").length === 4) names.add(name);
  }
  return [...names].sort().map((name) => {
    const dir = `${SPEC_ROOT}${name}/`;
    const tasks = parseTasks(files[`${dir}tasks.md`] ?? "");
    const done = tasks.filter((t) => t.done).length;
    return {
      name,
      dir,
      hasRequirements: `${dir}requirements.md` in files,
      hasDesign: `${dir}design.md` in files,
      hasTasks: `${dir}tasks.md` in files,
      tasks,
      done,
      total: tasks.length,
      next: nextTask(tasks),
    };
  });
}

/** The spec a set of changed paths belongs to (the reply's card), or null. */
export function specOfPaths(paths: readonly string[]): string | null {
  for (const p of paths) if (p.startsWith(SPEC_ROOT)) return p.slice(SPEC_ROOT.length).split("/")[0] || null;
  return null;
}

/** A spec folder name from a feature description: lowercase words joined by dashes. */
export function specName(text: string): string {
  return (
    text
      .toLowerCase()
      .normalize("NFKD")
      .replace(/[^\w\s-]/g, "")
      .trim()
      .split(/[\s_-]+/)
      .filter(Boolean)
      .slice(0, 5)
      .join("-")
      .slice(0, 48) || "feature"
  );
}

/** What the editor sends to run one task (the agent reads the spec, builds it, ticks it off). */
export function runTaskPrompt(spec: string, task: Pick<SpecTask, "id" | "title">): string {
  return `Run task ${task.id} of the "${spec}" spec (${SPEC_ROOT}${spec}/tasks.md): ${task.title}`;
}

/** What the editor sends to run every open task of a spec, in order. */
export function runAllTasksPrompt(spec: string): string {
  return `Run all remaining tasks of the "${spec}" spec (${SPEC_ROOT}${spec}/tasks.md), in order.`;
}

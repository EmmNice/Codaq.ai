/**
 * Which agent steps need the user's permission.
 *
 * The workspace container is disposable, so most commands can't hurt the project. What can is
 * anything that changes what the user keeps or ships:
 *   - deleting a file the user already had,
 *   - replacing most of a substantial existing file in one go,
 *   - adding a dependency that is obscure, brand new or doesn't exist (supply-chain risk) — judged
 *     by real weekly downloads, so ordinary tooling (vite plugins, postcss…) never prompts,
 *   - writing migrations/SQL that destroy data (DROP TABLE, DROP COLUMN, TRUNCATE…),
 *   - commands that destroy data or rewrite history wherever they point (prisma migrate reset,
 *     DROP DATABASE, git push --force…).
 * The model can also ask on its own (request_permission) for judgement calls such as removing a
 * feature or a full redesign. In autonomous mode every request is approved without asking.
 */
import { POPULAR_NPM, POPULAR_PYPI } from "./packages.js";
import { applyEdit } from "./edit.js";

export type PermissionKind = "delete" | "rewrite" | "dependency" | "destructive-data" | "destructive-command" | "agent" | "git-push" | "paid-media";

export interface PermissionRequest {
  /** Stable for the same action, so an approval isn't asked for twice in one task. */
  key: string;
  kind: PermissionKind;
  title: string;
  detail: string;
}

export interface PermissionContext {
  /** Files as they were when the task started (the user's work). */
  startFiles: Record<string, string>;
  /** Files right now. */
  files: Record<string, string>;
  /** Weekly downloads (0 = doesn't exist, null = unknown). Without it, dependencies never prompt. */
  popularity?: (name: string, ecosystem: "npm" | "pypi") => Promise<number | null>;
}

/** Below this many weekly downloads a new dependency needs the user's OK. */
export const MIN_WEEKLY_DOWNLOADS = 5_000;

const REWRITE_MIN_LINES = 80;
const REWRITE_CHANGED_FRACTION = 0.6;
const DESTRUCTIVE_SQL = /\b(drop\s+(table|column|database|schema|index)|truncate\s+(table\s+)?\w|delete\s+from\s+\w+\s*(;|$))/im;
const DESTRUCTIVE_COMMAND: [RegExp, string][] = [
  [/\bprisma\s+(migrate\s+reset|db\s+push\s+[^\n]*--force-reset|db\s+push\s+[^\n]*--accept-data-loss)/, "reset the database"],
  [/\b(drop\s+database|dropdb)\b/i, "drop a database"],
  [/\b(db:drop|db:reset|migrate:fresh|migrate:reset)\b/, "reset the database"],
  [/\bgit\s+push\b[^\n]*(--force|\s-f\b)/, "force-push git history"],
  [/\bgit\s+(reset\s+--hard|clean\s+-[a-z]*f)/, "discard git changes"],
];

const manifestDeps = (path: string, content: string | undefined): Set<string> => {
  if (content === undefined) return new Set();
  if (/(^|\/)package\.json$/.test(path)) {
    try {
      const pkg = JSON.parse(content) as { dependencies?: Record<string, string>; devDependencies?: Record<string, string> };
      return new Set([...Object.keys(pkg.dependencies ?? {}), ...Object.keys(pkg.devDependencies ?? {})]);
    } catch {
      return new Set();
    }
  }
  if (/(^|\/)requirements(-\w+)?\.txt$/.test(path)) {
    return new Set(
      content
        .split("\n")
        .map((l) => l.replace(/#.*/, "").trim().split(/[<>=!~\[;\s]/)[0]!.toLowerCase())
        .filter(Boolean),
    );
  }
  return new Set();
};

const known = (name: string, python: boolean) =>
  python ? POPULAR_PYPI.includes(name.toLowerCase()) : POPULAR_NPM.includes(name) || name.startsWith("@types/") || name.startsWith("@radix-ui/") || name.startsWith("@tanstack/");

function newDependencies(path: string, before: string | undefined, after: string): { names: string[]; python: boolean } {
  const python = /requirements/.test(path);
  const old = manifestDeps(path, before);
  return { names: [...manifestDeps(path, after)].filter((d) => !old.has(d) && !known(d, python)), python };
}

/** Packages that are rare or missing on their registry. Unknown popularity (registry down) doesn't prompt. */
async function riskyPackages(names: string[], python: boolean, ctx: PermissionContext): Promise<{ name: string; downloads: number }[]> {
  if (!ctx.popularity || !names.length) return [];
  const checked = await Promise.all(names.slice(0, 10).map(async (name) => ({ name, downloads: await ctx.popularity!(name, python ? "pypi" : "npm") })));
  return checked.filter((c): c is { name: string; downloads: number } => c.downloads !== null && c.downloads < MIN_WEEKLY_DOWNLOADS);
}

function dependencyRequest(risky: { name: string; downloads: number }[], where: string): PermissionRequest {
  const names = risky.map((r) => r.name);
  const describe = risky.map((r) => (r.downloads === 0 ? `${r.name} (not found on the registry)` : `${r.name} (~${r.downloads.toLocaleString("en-US")} downloads/week)`)).join(", ");
  return {
    key: `dependency:${names.sort().join(",")}`,
    kind: "dependency",
    title: `Add ${names.length === 1 ? "an uncommon package" : `${names.length} uncommon packages`}: ${names.join(", ")}`,
    detail: `${where}: ${describe}. Rarely used or missing packages are a common way malicious code gets into projects, so check before allowing.`,
  };
}

function changedLineFraction(before: string, after: string): number {
  const a = before.split("\n");
  const b = new Set(after.split("\n"));
  const kept = a.filter((l) => b.has(l)).length;
  return 1 - kept / Math.max(1, a.length);
}

/** Packages named on an install command line (`npm install x y`, `pip install x`, `go get x`). */
function installedPackages(command: string): { names: string[]; python: boolean } {
  const m = command.match(/\b(?:npm\s+(?:install|i|add)|yarn\s+add|pnpm\s+add|pip3?\s+install|python3?\s+-m\s+pip\s+install)\s+([^;&|]+)/);
  if (!m) return { names: [], python: false };
  const python = /pip/.test(m[0]);
  const names = m[1]!
    .split(/\s+/)
    .filter((t) => t && !t.startsWith("-") && !/^(\.|\/|requirements)/.test(t))
    .map((t) => (python ? t.split(/[<>=!~\[]/)[0]! : t.replace(/(?<=.)@[^/]*$/, "")))
    .filter(Boolean);
  return { names, python };
}

/** The permission a tool call needs, or null when it can run without asking. */
export async function assessRisk(tool: string, input: Record<string, unknown>, ctx: PermissionContext): Promise<PermissionRequest | null> {
  if (tool === "delete_file") {
    const path = String(input.path ?? "");
    if (!(path in ctx.startFiles)) return null; // created in this task
    return { key: `delete:${path}`, kind: "delete", title: `Delete ${path}`, detail: `Codaq wants to delete ${path}, a file you already had. Earlier versions stay restorable from history.` };
  }

  if (tool === "write_file" || tool === "edit_file") {
    const path = String(input.path ?? "");
    const before = ctx.files[path];
    // The file as the tool would leave it (every edit of a multi-edit, with the same matching rules).
    let after = tool === "write_file" ? String(input.content ?? "") : before ?? "";
    if (tool === "edit_file" && before !== undefined) {
      const list = Array.isArray(input.edits) && input.edits.length ? (input.edits as { oldText?: unknown; newText?: unknown }[]) : [{ oldText: input.oldText, newText: input.newText }];
      for (const e of list) {
        const r = applyEdit(after, String(e.oldText ?? ""), String(e.newText ?? ""));
        if (r.ok) after = r.after;
      }
    }

    const deps = newDependencies(path, before, after);
    const risky = await riskyPackages(deps.names, deps.python, ctx);
    if (risky.length) return dependencyRequest(risky, `Codaq wants to add to ${path}`);
    if (DESTRUCTIVE_SQL.test(after) && !DESTRUCTIVE_SQL.test(before ?? "") && /\.(sql|prisma|py|js|ts|mjs|cjs|go)$/.test(path)) {
      return { key: `sql:${path}`, kind: "destructive-data", title: `Write a data-destroying migration in ${path}`, detail: `${path} would contain a statement that deletes data (DROP / TRUNCATE / DELETE FROM). If it runs against a real database, that data is gone.` };
    }
    const original = ctx.startFiles[path];
    if (tool === "write_file" && original !== undefined && before === original) {
      const lines = original.split("\n").length;
      if (lines >= REWRITE_MIN_LINES && changedLineFraction(original, after) >= REWRITE_CHANGED_FRACTION) {
        return { key: `rewrite:${path}`, kind: "rewrite", title: `Rewrite most of ${path}`, detail: `Codaq wants to replace most of ${path} (${lines} lines) in one go instead of editing it. Your current version stays restorable from history.` };
      }
    }
    return null;
  }

  if (tool === "run_command" || tool === "start_server") {
    const command = String(input.command ?? "");
    for (const [re, what] of DESTRUCTIVE_COMMAND) {
      if (re.test(command)) return { key: `command:${command.slice(0, 120)}`, kind: "destructive-command", title: `Run a command that may ${what}`, detail: `$ ${command.slice(0, 300)}` };
    }
    const { names, python } = installedPackages(command);
    const risky = await riskyPackages(names.filter((n) => !known(n, python)), python, ctx);
    if (risky.length) return dependencyRequest(risky, `$ ${command.slice(0, 200)}`);
  }
  return null;
}

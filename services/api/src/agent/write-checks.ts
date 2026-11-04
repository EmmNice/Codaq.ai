/**
 * Checks the platform runs on every file the agent writes (capability strictWrites), instead of
 * trusting the model to check its own work:
 *
 *  - placeholders: a write that leaves "// rest of the code here", "...existing code..." or a bare
 *    "// ..." in place of real code is refused, so the model has to write the complete code;
 *  - build: after each write to a web app, the preview build runs in-process (milliseconds) and
 *    the exact errors come back in the tool result;
 *  - ceiling: after MAX_FILE_ATTEMPTS failed builds caused by the same file, the agent is told to
 *    stop changing it and report it, so a broken file can't eat the whole task.
 */
import { buildApp, findEntry, type FileMap } from "@codaq/core/preview";

export const MAX_FILE_ATTEMPTS = 4;
const CODE_FILE = /\.(jsx?|tsx?|mjs|cjs|py|go|css|html|vue|svelte)$/;

/** Lines that stand in for code the model didn't write. */
const PLACEHOLDER_LINES: { re: RegExp; what: string }[] = [
  { re: /^\s*(\/\/|#|\/\*|\{\/\*|<!--)\s*\.{3}\s*((rest|remainder|remaining)\s+of\s+(the\s+)?(code|file|component|implementation|function|logic|styles?)\b|existing\s+(code|content|logic|styles?)\b|(same|unchanged)\s+as\s+(before|above)|other\s+(code|functions|components|methods))/i, what: "a placeholder for code that wasn't written" },
  { re: /^\s*(\/\/|#|\/\*|\{\/\*|<!--)\s*((the\s+)?rest\s+of\s+(the\s+|your\s+)?(code|file|component|implementation|logic|page|section|markup|template|styles?)|existing\s+code(\s+here)?|keep\s+(the\s+)?(rest|existing)|previous\s+code|code\s+(goes\s+)?here|implementation\s+(goes\s+)?here|add\s+(your|the|more)\s+(code|logic|implementation)\s+here)\b/i, what: "a placeholder for code that wasn't written" },
  { re: /^\s*(\/\/|#)\s*\.{3}\s*$/, what: 'a bare "// ..." where code was left out' },
  { re: /^\s*(\{\/\*|\/\*)\s*\.{3}\s*\*\/\}?\s*$/, what: 'a bare "/* ... */" where code was left out' },
  { re: /^\s*\.{3}\s*$/, what: 'a bare "..." line where code was left out' },
  { re: /^\s*(\/\/|#)\s*TODO:?\s*(implement|add|write|finish|complete)\b(?!.*\b(later|by the user|optional)\b)/i, what: "a TODO where the implementation should be" },
];

export interface PlaceholderIssue {
  line: number;
  text: string;
  what: string;
}

/** Placeholder lines in `after` that weren't already in `before` (pre-existing ones are the user's). */
export function placeholderIssues(path: string, after: string, before = ""): PlaceholderIssue[] {
  if (!CODE_FILE.test(path)) return [];
  const existing = new Set(before.split("\n").map((l) => l.trim()));
  const out: PlaceholderIssue[] = [];
  after.split("\n").forEach((line, i) => {
    if (out.length >= 5 || existing.has(line.trim())) return;
    const hit = PLACEHOLDER_LINES.find((p) => p.re.test(line));
    if (hit) out.push({ line: i + 1, text: line.trim().slice(0, 120), what: hit.what });
  });
  return out;
}

export function placeholderError(path: string, issues: PlaceholderIssue[]): string {
  return `Not written: ${path} contains ${issues.map((i) => `${i.what} at line ${i.line} ("${i.text}")`).join("; ")}. Codaq only accepts complete code. Write the full code for those parts (to change part of an existing file, use edit_file with the exact snippet). For a file too long for one call, write the first part ending with "// codaq:more" and add the rest with edit_file.`;
}

export interface BuildCheck {
  ok: boolean;
  /** Errors caused by this file (or ones the file broke), most relevant first. */
  errors: string[];
  attempt: number;
  stop: boolean;
}

/** Failed build attempts per file in one task. */
export type AttemptCounter = Map<string, number>;

/**
 * The preview build after a write. Imports of files not written yet are tolerated (the agent
 * writes file by file); syntax errors, bad imports/exports and router mistakes are not.
 */
export function checkAfterWrite(files: FileMap, path: string, attempts: AttemptCounter): BuildCheck | null {
  if (!/\.(jsx?|tsx?|mjs|css|json)$/.test(path) || /^(server|api|backend)\//.test(path)) return null;
  const { entry, autoMount } = findEntry(files);
  if (!entry && !autoMount) return null;
  const build = buildApp(files, "preview", { streaming: true });
  const mine = build.errors.filter((e) => e.file === path || e.message.includes(`"${path}"`));
  if (!mine.length) {
    attempts.delete(path);
    return { ok: true, errors: [], attempt: 0, stop: false };
  }
  const attempt = (attempts.get(path) ?? 0) + 1;
  attempts.set(path, attempt);
  return { ok: false, errors: mine.slice(0, 5).map((e) => `${e.file}: ${e.message}`), attempt, stop: attempt >= MAX_FILE_ATTEMPTS };
}

/** What the model reads in the tool result. */
export function buildCheckNote(path: string, c: BuildCheck): string {
  if (c.ok) return "Build check after this write: passed.";
  if (c.stop) return `Build check after this write FAILED again (attempt ${c.attempt} of ${MAX_FILE_ATTEMPTS}). Stop changing ${path}: leave it as it is, finish the rest of the task, and say plainly in your summary that ${path} still fails with: ${c.errors[0]}`;
  return `Build check after this write FAILED (attempt ${c.attempt} of ${MAX_FILE_ATTEMPTS} for ${path}). Fix exactly these errors next, with edit_file, before writing other files:\n${c.errors.map((e) => `- ${e}`).join("\n")}`;
}

/** Top-level symbols of a JS/TS file (for repo_map): exports, components, functions. */
export function outline(source: string): string[] {
  const out = new Set<string>();
  for (const m of source.matchAll(/^\s*export\s+(?:default\s+)?(?:async\s+)?(?:function\*?|class|const|let|var|interface|type|enum)\s+([A-Za-z_$][\w$]*)/gm)) out.add(m[1]!);
  for (const m of source.matchAll(/^\s*export\s+default\s+([A-Za-z_$][\w$]*)\s*;?\s*$/gm)) out.add(`default ${m[1]}`);
  for (const m of source.matchAll(/^\s*(?:async\s+)?function\s+([A-Z][\w$]*)\s*\(/gm)) out.add(m[1]!);
  for (const m of source.matchAll(/^\s*const\s+([A-Z][\w$]*)\s*=\s*(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>/gm)) out.add(m[1]!);
  for (const m of source.matchAll(/^\s*(?:app|router)\.(get|post|put|patch|delete)\(\s*["'`]([^"'`]+)/gm)) out.add(`${m[1]!.toUpperCase()} ${m[2]}`);
  for (const m of source.matchAll(/^\s*def\s+([A-Za-z_]\w*)\s*\(/gm)) out.add(`${m[1]}()`);
  return [...out].slice(0, 20);
}

/** A compact map of the repository: every file with its size, line count and top-level symbols. */
export function repoMap(files: FileMap, prefix = ""): string {
  const paths = Object.keys(files).filter((p) => p.startsWith(prefix)).sort();
  const lines = paths.slice(0, 300).map((p) => {
    const src = files[p]!;
    const syms = /\.(jsx?|tsx?|mjs|py)$/.test(p) ? outline(src) : [];
    return `${p} (${src.split("\n").length} lines)${syms.length ? `: ${syms.join(", ")}` : ""}`;
  });
  return `${lines.join("\n")}${paths.length > 300 ? `\n… ${paths.length - 300} more files (use a prefix)` : ""}`;
}

/** Files still ending a write in progress (the chunking marker was never resolved). */
export function unfinishedFiles(files: FileMap, changed: Iterable<string>): string[] {
  return [...changed].filter((p) => /\/\/\s*codaq:more\b/.test(files[p] ?? ""));
}

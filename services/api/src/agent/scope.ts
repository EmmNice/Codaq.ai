/**
 * What a task may touch. When the user says plainly that the project must not change ("don't
 * change the app's files", "read-only", "just answer"), the task runs read-only: tools that write
 * project files are refused, workspace changes aren't saved, and the app checks don't push
 * repair rounds onto an app the task never touched.
 *
 * Measured before this existed (26 Oct 2026, 4 media tasks on dev/prod, each saying "Don't change
 * the app's files"): 4 of 4 edited src/App.jsx anyway, driven by verification repair rounds on the
 * unchanged app, adding about $1 of task cost each.
 */
const NO_CHANGES = [
  /\b(don'?t|do not|never|without)\s+(change|changing|modify|modifying|edit|editing|touch|touching|alter|altering)\b[^.!?\n]{0,40}\b(app|apps|files?|code|project|site|website|anything)\b/i,
  /\bno\s+(code|file|app)\s+changes\b/i,
  /\bread[- ]only\b/i,
  /\b(leave|keep)\s+(the|my)\s+(app|code|files|project|site)\s+(as it is|as is|unchanged|alone)\b/i,
];

/**
 * "Add a Setup section to README.md. Don't change the app's code": the user protects the app but
 * names a file to write, so the task isn't read-only (the README must be writable). Only notes,
 * docs and config files count; code files named this way stay protected by the rest of the prompt.
 */
const EXPLICIT_DOC_WRITE = /\b(add|write|update|create|put|append|edit|save)\b[^.!?\n]{0,80}?(\breadme(\.md)?\b|\.gitignore\b|\b[\w/-]+\.(md|mdx|txt)\b|\bdocs?\b|\bchangelog\b)/i;

export function wantsNoFileChanges(prompt: string): boolean {
  return NO_CHANGES.some((re) => re.test(prompt)) && !EXPLICIT_DOC_WRITE.test(prompt);
}

/** "Add a section to README.md. Don't change the app's code": only notes and docs may be written. */
export function wantsDocsOnly(prompt: string): boolean {
  return NO_CHANGES.some((re) => re.test(prompt)) && EXPLICIT_DOC_WRITE.test(prompt);
}

/** Files a docs-only task may write: Markdown/text notes, docs/, .gitignore. */
export const isDocsPath = (p: string) => /\.(md|mdx|txt)$/i.test(p) || /(^|\/)\.gitignore$/.test(p) || /^docs\//.test(p);

/** Tools that create, change or delete project files (or push them). */
export const FILE_WRITE_TOOLS = new Set(["write_file", "edit_file", "delete_file", "rename_file", "add_module", "use_template", "create_logo", "push_to_repo"]);

export const READ_ONLY_REFUSAL =
  "The user asked for no changes to the project in this request, so project files are read-only. Don't change files; do what they asked (answer, make the video or image, check their cloud) and give them the result.";

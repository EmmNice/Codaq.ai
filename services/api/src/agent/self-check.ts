/**
 * "Verified finish": before the platform's own checks, the building agent must have checked its
 * last change itself and, for larger changes, reviewed its whole diff. When it finishes without
 * that, it gets one turn to do it (agent/loop.ts beforeFinish). What the customer reads is then
 * based on checks the agent actually ran, and what still fails is said plainly (stillFailingNote).
 */
import type { ToolContext } from "./tools.js";

type Facts = Pick<ToolContext, "changed" | "deleted" | "evidence" | "files">;

const isWebApp = (files: Record<string, string>) => Boolean(files["src/main.jsx"] || files["src/main.tsx"] || files["src/App.jsx"] || files["src/App.tsx"]);
const BACKEND = /^(server|api|backend)\/|(^|\/)(server|app|main)\.(js|ts|py|go)$|(^|\/)(requirements\.txt|go\.mod|pyproject\.toml)$/;
const TESTS = /(^|\/)(tests?|__tests__)\/|\.(test|spec)\.[jt]sx?$|_test\.(go|py)$|(^|\/)test_[^/]+\.py$/;

/** Files changed this task that this check concerns (web front end, backend, tests). */
function kinds(f: Facts) {
  const changed = [...f.changed, ...f.deleted];
  return {
    web: isWebApp(f.files) && changed.some((p) => p.startsWith("src/") || p === "index.html" || p.endsWith(".css")),
    backend: changed.some((p) => BACKEND.test(p)),
    tests: Object.keys(f.files).some((p) => TESTS.test(p)),
  };
}

/** The message that sends the agent back to check its work, or null when it already did. */
export function selfCheckPrompt(f: Facts): string | null {
  const changes = f.changed.size + f.deleted.size;
  if (!changes) return null;
  const e = f.evidence;
  const lastCheck = Math.max(e.lastExec, e.lastBrowserOk, e.lastBuildOk ?? -1);
  const unchecked = e.lastChange > lastCheck;
  const unreviewed = changes >= 3 && (e.lastReview ?? -1) < e.lastChange;
  if (!unchecked && !unreviewed) return null;
  const k = kinds(f);
  const steps: string[] = [];
  if (unchecked) {
    if (k.web) steps.push("run check_build, then check_in_browser at desktop and mobile with actions that use what you changed (click the buttons, fill the forms, open the screens), and read the results");
    if (k.backend) steps.push("start the server (start_server), call the endpoints you changed with http_request, and read server_logs if anything fails");
    if (k.tests) steps.push("run the project's tests and type check (e.g. npm test, npx tsc --noEmit, pytest -q, go test ./...)");
    if (!steps.length) steps.push("run the check that proves this change works (build, tests or the app itself) and read the result");
  }
  if (unreviewed) steps.push("call git_status and read your whole diff for mistakes, leftovers (debug logs, placeholder text, unused code) and anything you didn't mean to change");
  return [
    unchecked
      ? "Before you finish: you changed files after your last successful check, so nothing in your summary is verified yet."
      : "Before you finish: review the whole change once.",
    `Now ${steps.join("; then ")}.`,
    "Fix what fails (root cause, smallest change) and rerun the same check. Then finish with your <summary> of the WHOLE task, not just this check: lead with what you built or changed for the request, then any fixes this check led to; say which checks you ran and what they showed, and plainly list anything that still fails or that you couldn't check.",
  ].join(" ");
}

/**
 * When the platform's checks still find problems after the repair rounds, the customer is told in
 * plain words (the agent's own summary may not mention them).
 */
export function stillFailingNote(failures: string[] | undefined, summary: string): string | null {
  const open = (failures ?? []).filter(Boolean);
  if (!open.length) return null;
  // Already said in the summary? (Its first few words appear there.)
  const lower = summary.toLowerCase();
  const unmentioned = open.filter((f) => !lower.includes(f.toLowerCase().split(/[:(]/)[0]!.trim().slice(0, 40)));
  if (!unmentioned.length) return null;
  const plain = unmentioned.slice(0, 4).map((f) => `- ${f.replace(/\s+/g, " ").slice(0, 220)}`);
  return [`Codaq's final check still found ${unmentioned.length === 1 ? "a problem" : `${unmentioned.length} problems`} I couldn't fix in this task:`, ...plain, "Ask me to fix it, or describe what you see and I'll look into it."].join("\n");
}

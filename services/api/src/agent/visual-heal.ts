/**
 * Visual self-healing policy (pure, unit-tested). The agent gets a heal round only for concrete,
 * confident defects, and the platform keeps the result only when it verifiably helped:
 *
 *   - no new mechanical failure (build, runtime error, overflow, overlap …) appeared,
 *   - fewer defects than before,
 *   - the page changed only a little (a targeted fix, not a redesign).
 *
 * Otherwise the files are put back exactly as they were before the heal round.
 */
import type { VisualDefect } from "./visual-defects.js";

export const HEAL_MIN_CONFIDENCE = 0.6;
/** Detector runs per task (initial + after one heal round). */
export const MAX_HEAL_DETECTIONS = 2;
/** A heal changing more of the screenshot than this is a redesign, not a fix. */
export const HEAL_MAX_DIFF_RATIO = 0.35;
const MAX_HEAL_ITEMS = 5;

export type TextIssue = { kind: "clipped" | "wrapped"; text: string };

/** The defects worth a heal round: medium/high severity, confident; high first. */
export function actionableDefects(defects: VisualDefect[]): VisualDefect[] {
  const rank = { high: 0, medium: 1, low: 2 } as const;
  return defects.filter((d) => d.severity !== "low" && d.confidence >= HEAL_MIN_CONFIDENCE).sort((a, b) => rank[a.severity] - rank[b.severity] || b.confidence - a.confidence);
}

const KIND_TEXT: Record<VisualDefect["kind"], string> = {
  misalignment: "misaligned",
  text_wrap: "text wraps where it shouldn't",
  text_clipped: "text is cut off",
  overlap: "elements overlap",
  cut_off: "content is cut off",
  contrast: "text is hard to read",
  overflow: "the page is wider than the screen",
};

/** Repair instructions for the agent (at most 5): DOM findings first (exact), then the vision model's. */
export function healFailures(defects: VisualDefect[], textIssues: { desktop: TextIssue[]; mobile: TextIssue[] }): string[] {
  const out: string[] = [];
  for (const [where, list] of [["desktop", textIssues.desktop], ["mobile (390px)", textIssues.mobile]] as const) {
    for (const t of list) {
      if (out.length >= MAX_HEAL_ITEMS) break;
      out.push(t.kind === "clipped" ? `visual check (${where}): the text "${t.text}" is cut off by its container. Let it wrap or give the container room; don't hide it.` : `visual check (${where}): the label "${t.text}" breaks onto several lines. Keep it on one line (e.g. whitespace-nowrap, a shorter label or more width).`);
    }
  }
  for (const d of actionableDefects(defects)) {
    if (out.length >= MAX_HEAL_ITEMS) break;
    out.push(`visual check (${d.viewport}): ${KIND_TEXT[d.kind]} — ${d.where}. Smallest fix: ${d.fix}`);
  }
  return [...new Set(out)];
}

export interface HealSnapshot {
  /** Mechanical failures before the heal round (normally none: heal runs only on a clean page). */
  failures: string[];
  /** How many heal items (DOM text issues + actionable defects) there were. */
  defectCount: number;
}

export type HealVerdict = { verdict: "accept"; reason: string } | { verdict: "revert"; reason: string };

/**
 * After a heal round: keep it only if it fixed something without breaking anything or
 * redesigning the page. `diffRatio` is null when the screenshots couldn't be compared.
 */
export function judgeHeal(before: HealSnapshot, after: { failures: string[]; defectCount: number; diffRatio: number | null }): HealVerdict {
  const known = new Set(before.failures);
  const fresh = after.failures.filter((f) => !known.has(f));
  if (fresh.length) return { verdict: "revert", reason: `the fix introduced new problems (${fresh.slice(0, 2).join("; ")})` };
  if (after.diffRatio !== null && after.diffRatio > HEAL_MAX_DIFF_RATIO) return { verdict: "revert", reason: `the fix changed ${Math.round(after.diffRatio * 100)}% of the page instead of the defects only` };
  if (after.defectCount >= before.defectCount) return { verdict: "revert", reason: after.defectCount ? "the visual defects were still there afterwards" : "it couldn't be confirmed that the fix helped" };
  return { verdict: "accept", reason: after.defectCount ? `fixed ${before.defectCount - after.defectCount} of ${before.defectCount} visual defects` : "all visual defects fixed" };
}

/**
 * Line diffs for the "Details → Changes" view: what a task changed in each file, as hunks with a
 * few lines of context. Plain LCS (files are small; very large ones get counts only).
 */
export interface FileChange {
  path: string;
  status: "created" | "edited" | "deleted";
  added: number;
  removed: number;
  /** Unified-style hunks: lines starting with "+", "-" or " ", and "@@" separators. Capped. */
  diff: string;
  truncated?: boolean;
}

const MAX_LINES = 3000;
const CONTEXT = 3;

/** Edit script between two line lists: [op, line] with op "=", "+" or "-". */
function script(a: string[], b: string[]): ["=" | "+" | "-", string][] {
  const n = a.length;
  const m = b.length;
  // Trim the common start and end first (most edits are local).
  let start = 0;
  while (start < n && start < m && a[start] === b[start]) start++;
  let endA = n;
  let endB = m;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  const A = a.slice(start, endA);
  const B = b.slice(start, endB);
  const lcs: Uint32Array[] = Array.from({ length: A.length + 1 }, () => new Uint32Array(B.length + 1));
  for (let i = A.length - 1; i >= 0; i--) for (let j = B.length - 1; j >= 0; j--) lcs[i]![j] = A[i] === B[j] ? lcs[i + 1]![j + 1]! + 1 : Math.max(lcs[i + 1]![j]!, lcs[i]![j + 1]!);
  const out: ["=" | "+" | "-", string][] = a.slice(0, start).map((l) => ["=", l]);
  let i = 0;
  let j = 0;
  while (i < A.length && j < B.length) {
    if (A[i] === B[j]) {
      out.push(["=", A[i]!]);
      i++;
      j++;
    } else if (lcs[i + 1]![j]! >= lcs[i]![j + 1]!) out.push(["-", A[i++]!]);
    else out.push(["+", B[j++]!]);
  }
  while (i < A.length) out.push(["-", A[i++]!]);
  while (j < B.length) out.push(["+", B[j++]!]);
  for (const l of a.slice(endA)) out.push(["=", l]);
  return out;
}

export function fileChange(path: string, before: string | undefined, after: string | undefined, maxChars = 24_000): FileChange {
  const status = before === undefined ? "created" : after === undefined ? "deleted" : "edited";
  const a = before === undefined ? [] : before.split("\n");
  const b = after === undefined ? [] : after.split("\n");
  if (a.length > MAX_LINES || b.length > MAX_LINES) {
    return { path, status, added: b.length, removed: a.length, diff: "", truncated: true };
  }
  const ops = script(a, b);
  const added = ops.filter((o) => o[0] === "+").length;
  const removed = ops.filter((o) => o[0] === "-").length;
  // Keep changed lines plus CONTEXT lines around them; "@@" between distant hunks.
  const keep = new Array(ops.length).fill(false);
  ops.forEach((o, k) => {
    if (o[0] !== "=") for (let x = Math.max(0, k - CONTEXT); x <= Math.min(ops.length - 1, k + CONTEXT); x++) keep[x] = true;
  });
  const lines: string[] = [];
  let gap = false;
  ops.forEach((o, k) => {
    if (!keep[k]) {
      gap = true;
      return;
    }
    if (gap && lines.length) lines.push("@@");
    gap = false;
    lines.push(`${o[0] === "=" ? " " : o[0]}${o[1]}`);
  });
  let diff = lines.join("\n");
  let truncated = false;
  if (diff.length > maxChars) {
    diff = diff.slice(0, maxChars);
    truncated = true;
  }
  return { path, status, added, removed, diff, ...(truncated ? { truncated } : {}) };
}

/** Every file a task changed, created or deleted, within a total size budget. */
export function taskChanges(before: Record<string, string>, after: Record<string, string>, paths: string[], deleted: string[] = [], budget = 300_000): FileChange[] {
  const out: FileChange[] = [];
  let used = 0;
  for (const path of [...new Set([...paths, ...deleted])].sort()) {
    const c = fileChange(path, before[path], deleted.includes(path) ? undefined : after[path], Math.max(2_000, Math.min(24_000, budget - used)));
    used += c.diff.length;
    if (used > budget) {
      out.push({ ...c, diff: "", truncated: true });
      continue;
    }
    out.push(c);
  }
  return out;
}

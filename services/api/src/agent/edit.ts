/** File edits shared by the edit_file tool and the permission check (agent/permissions.ts). */

/**
 * One find-and-replace. Exact first; if the exact text isn't there, a unique match that differs
 * only in indentation or trailing spaces (models often re-indent a snippet when copying it). On
 * failure, the closest places in the file are returned so the next try can copy them.
 */
export function applyEdit(content: string, oldText: string, newText: string): { ok: true; after: string; how: "exact" | "whitespace" } | { ok: false; error: string; near?: string } {
  const count = content.split(oldText).length - 1;
  if (count === 1) return { ok: true, after: content.replace(oldText, () => newText), how: "exact" };
  if (count > 1) return { ok: false, error: `oldText appears ${count} times. Include more surrounding lines so it is unique.` };
  const lines = content.split("\n");
  const want = oldText.replace(/\n+$/, "").split("\n");
  while (want.length && !want[0]!.trim()) want.shift();
  const norm = (l: string) => l.trim().replace(/\s+/g, " ");
  const target = want.map(norm);
  const hits: number[] = [];
  if (target.length && target.some(Boolean)) {
    for (let i = 0; i + target.length <= lines.length; i++) {
      let same = true;
      for (let j = 0; j < target.length && same; j++) same = norm(lines[i + j]!) === target[j];
      if (same) hits.push(i);
    }
  }
  if (hits.length === 1) {
    const at = hits[0]!;
    const fileIndent = lines[at]!.match(/^\s*/)![0];
    const oldIndent = want[0]!.match(/^\s*/)![0];
    let repl = newText.replace(/\n+$/, "").split("\n");
    // The snippet was copied with different indentation: shift the replacement by the same amount.
    if (fileIndent !== oldIndent) repl = repl.map((l) => (l.startsWith(oldIndent) ? fileIndent + l.slice(oldIndent.length) : l));
    const out = [...lines.slice(0, at), ...(newText === "" ? [] : repl), ...lines.slice(at + target.length)];
    return { ok: true, after: out.join("\n"), how: "whitespace" };
  }
  if (hits.length > 1) return { ok: false, error: `oldText matches ${hits.length} places (ignoring indentation). Include more surrounding lines so it is unique.` };
  // The lines most like the snippet's first distinctive line (shared words), with line numbers, to copy from.
  const key = target.find((l) => l.length >= 6) ?? target.find(Boolean) ?? "";
  const words = (l: string) => l.split(/\W+/).filter((w) => w.length > 1);
  const keyWords = words(key);
  const near: string[] = [];
  if (keyWords.length) {
    const scored = lines
      .map((l, i) => {
        const lw = new Set(words(l));
        return { i, score: keyWords.filter((w) => lw.has(w)).length / keyWords.length };
      })
      .filter((x) => x.score >= 0.5)
      .sort((a, b) => b.score - a.score || a.i - b.i)
      .slice(0, 2);
    for (const { i } of scored) {
      const from = Math.max(0, i - 2);
      const to = Math.min(lines.length, i + Math.max(3, target.length + 2));
      near.push(lines.slice(from, to).map((l, k) => `${String(from + k + 1).padStart(4)}| ${l}`).join("\n"));
    }
  }
  return { ok: false, error: "oldText not found. Copy the exact current text (see `near`, or read the file again).", ...(near.length ? { near: near.join("\n----\n") } : {}) };
}


import type { FileMap } from "./avt.js";

/**
 * Undo/redo for visual edits. Each entry keeps only the files it changed, before and after.
 * Undo applies only if those files still hold exactly the "after" content: if the agent, a code
 * edit or another tab changed them since, undo reports a conflict instead of overwriting.
 */

export interface HistoryEntry {
  label: string;
  before: FileMap;
  after: FileMap;
}

export type HistoryStep = { ok: true; files: FileMap; entry: HistoryEntry } | { ok: false; conflict: string[] } | { ok: false; empty: true };

export class VisualHistory {
  private past: HistoryEntry[] = [];
  private future: HistoryEntry[] = [];

  constructor(private readonly capacity = 50) {}

  get canUndo() {
    return this.past.length > 0;
  }
  get canRedo() {
    return this.future.length > 0;
  }
  get size() {
    return this.past.length;
  }

  /** Records a change from `prev` to `next` (only the files that differ). */
  push(label: string, prev: FileMap, next: FileMap): void {
    const before: FileMap = {};
    const after: FileMap = {};
    for (const f of new Set([...Object.keys(prev), ...Object.keys(next)])) {
      if (prev[f] !== next[f]) {
        if (f in prev) before[f] = prev[f]!;
        if (f in next) after[f] = next[f]!;
      }
    }
    if (!Object.keys(before).length && !Object.keys(after).length) return;
    this.past.push({ label, before, after });
    if (this.past.length > this.capacity) this.past.shift();
    this.future = [];
  }

  undo(current: FileMap): HistoryStep {
    const entry = this.past[this.past.length - 1];
    if (!entry) return { ok: false, empty: true };
    const r = swap(current, entry.after, entry.before);
    if (!r.ok) return r;
    this.past.pop();
    this.future.push(entry);
    return { ok: true, files: r.files, entry };
  }

  redo(current: FileMap): HistoryStep {
    const entry = this.future[this.future.length - 1];
    if (!entry) return { ok: false, empty: true };
    const r = swap(current, entry.before, entry.after);
    if (!r.ok) return r;
    this.future.pop();
    this.past.push(entry);
    return { ok: true, files: r.files, entry };
  }

  clear(): void {
    this.past = [];
    this.future = [];
  }
}

/** Replaces `from` with `to` in `current`, if every touched file still equals `from`. */
function swap(current: FileMap, from: FileMap, to: FileMap): { ok: true; files: FileMap } | { ok: false; conflict: string[] } {
  const touched = new Set([...Object.keys(from), ...Object.keys(to)]);
  const conflict = [...touched].filter((f) => current[f] !== from[f]);
  if (conflict.length) return { ok: false, conflict };
  const files = { ...current };
  for (const f of touched) {
    if (f in to) files[f] = to[f]!;
    else delete files[f];
  }
  return { ok: true, files };
}

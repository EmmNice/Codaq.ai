/**
 * Three-way merge of an agent task's changes onto the project's current files (E5).
 *
 * An agent task loads the project at version N, works for minutes, and saves. If the user saved
 * edits meanwhile (another tab, the editor's autosave, a restore), saving the task's whole file
 * map would silently erase them. Instead the task's own changes (base → ours) are replayed onto
 * the latest files (theirs). A file both sides changed differently is a conflict: the user's
 * version is kept and the conflict is reported, so nothing the user wrote is ever lost.
 */
export type FileMap = Record<string, string>;

export interface MergeResult {
  files: FileMap;
  /** Files changed by both the task and the user; the user's version was kept. */
  conflicts: string[];
  /** Task changes applied onto the latest files. */
  applied: string[];
}

export function mergeTaskChanges(base: FileMap, ours: FileMap, theirs: FileMap): MergeResult {
  const files: FileMap = { ...theirs };
  const conflicts: string[] = [];
  const applied: string[] = [];
  const paths = new Set([...Object.keys(base), ...Object.keys(ours)]);
  for (const p of paths) {
    const b = base[p];
    const o = ours[p];
    if (o === b) continue; // the task didn't touch it: keep whatever is current
    const t = theirs[p];
    if (t === o) continue; // both ended up identical
    if (t !== b) {
      conflicts.push(p); // the user changed it too: keep theirs
      continue;
    }
    if (o === undefined) delete files[p];
    else files[p] = o;
    applied.push(p);
  }
  return { files, conflicts: conflicts.sort(), applied: applied.sort() };
}

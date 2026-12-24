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

export interface AbsorbResult {
  /** The new merge base: the user's latest files where they changed something. */
  base: FileMap;
  /** The task's working files with the user's edits taken in. */
  ours: FileMap;
  /** Files the user changed that the task hadn't touched: taken as they are. */
  taken: string[];
  /** Files both changed differently: the user's version wins; the task's version is set aside. */
  conflicts: string[];
  setAside: Record<string, string | null>;
}

/**
 * Live edits while an agent works (applied at a safe checkpoint: between model turns, never in
 * the middle of a tool call). `base` is what the task started from, `ours` its working files,
 * `theirs` the project as the user saved it since. Nothing the user wrote is lost: their version
 * of every file they changed goes into the task's files. The task's own version of a file both
 * changed is returned in `setAside` so the agent can re-apply what's still needed on top.
 */
export function absorbUserEdits(base: FileMap, ours: FileMap, theirs: FileMap): AbsorbResult {
  const nextBase: FileMap = { ...base };
  const nextOurs: FileMap = { ...ours };
  const taken: string[] = [];
  const conflicts: string[] = [];
  const setAside: Record<string, string | null> = {};
  for (const p of new Set([...Object.keys(base), ...Object.keys(theirs)])) {
    const b = base[p];
    const t = theirs[p];
    if (t === b) continue; // the user didn't change it
    const o = ours[p];
    if (o !== b && o !== t) {
      conflicts.push(p);
      setAside[p] = o ?? null;
    } else if (o === b) taken.push(p);
    if (t === undefined) {
      delete nextOurs[p];
      delete nextBase[p];
    } else {
      nextOurs[p] = t;
      nextBase[p] = t;
    }
  }
  return { base: nextBase, ours: nextOurs, taken: taken.sort(), conflicts: conflicts.sort(), setAside };
}

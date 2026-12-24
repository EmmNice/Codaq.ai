import { hashSource, parseAvt, type AvtNode, type FileMap } from "./avt.js";
import { classify, covers, isSafeClassName, setVisualProps, splitVariant, VisualValueError, type VisualChanges, type VisualProp } from "./tailwind.js";

/**
 * Visual changes as targeted JSON patches on the source. A patch names one element by its
 * position in a specific version of a file (`hash`); if the file changed since, the patch is
 * refused (STALE) instead of guessing. Only the element's className string or its text child is
 * rewritten: every other byte of the file stays the same.
 */

export interface NodeRef {
  file: string;
  /** Offset of the element's "<" in the file version identified by `hash`. */
  start: number;
  hash: string;
}

export type VisualPatch =
  | { op: "style"; target: NodeRef; set: VisualChanges; variant?: string }
  | { op: "classes"; target: NodeRef; className: string }
  | { op: "text"; target: NodeRef; text: string };

export type PatchErrorCode = "STALE" | "NOT_FOUND" | "DYNAMIC_CLASSNAME" | "NO_STATIC_TEXT" | "UNSAFE_VALUE" | "PARSE_ERROR";

export type PatchResult = { ok: true; patch: VisualPatch } | { ok: false; patch: VisualPatch; code: PatchErrorCode; message: string };

export interface ApplyResult {
  files: FileMap;
  results: PatchResult[];
  /** Files whose content changed. */
  changed: string[];
}

class PatchError extends Error {
  constructor(readonly code: PatchErrorCode, message: string) {
    super(message);
  }
}

export const MAX_TEXT_LENGTH = 5000;

/** Text for a JSX child position: raw when that's safe, otherwise a string expression. */
export function jsxText(text: string): string {
  return /[{}<>&]/.test(text) || /^\s|\s$/.test(text) ? `{${JSON.stringify(text)}}` : text;
}

function editOne(source: string, node: AvtNode, patch: VisualPatch): string {
  if (patch.op === "text") {
    if (!node.text) throw new PatchError("NO_STATIC_TEXT", "This element's content is built in code (other elements or expressions), so its text can't be edited here.");
    if (patch.text.length > MAX_TEXT_LENGTH) throw new PatchError("UNSAFE_VALUE", "The text is too long.");
    const raw = node.text.value;
    // Keep the source's own indentation/newlines around the text.
    const lead = raw.match(/^\s*/)![0];
    const trail = raw.slice(lead.length).match(/\s*$/)![0];
    const body = jsxText(patch.text);
    const replacement = raw.trim() === "" ? body : `${lead}${body}${trail}`;
    return source.slice(0, node.text.start) + replacement + source.slice(node.text.end);
  }

  const cls = node.className;
  if (cls.kind === "dynamic") {
    throw new PatchError("DYNAMIC_CLASSNAME", "This element's classes are computed in code, so they can't be rewritten safely here. Ask Codaq to make this change.");
  }
  if (cls.kind === "call-literal" && patch.op === "style") {
    // Another argument of cn()/clsx() sets the same property: the edit would be overridden
    // (or only apply sometimes), so it needs a code change instead.
    const changing = new Set(Object.keys(patch.set).flatMap((p) => covers(p as VisualProp)));
    const variant = patch.variant ?? "";
    const clash = cls.others.flatMap((o) => o.split(/\s+/)).find((t) => {
      const v = splitVariant(t);
      const prop = v.variant === variant ? classify(v.utility) : null;
      return prop !== null && changing.has(prop);
    });
    if (clash) throw new PatchError("DYNAMIC_CLASSNAME", `"${clash}" is also set in code for this element (inside ${cls.callee}(…)), so this change has to be made in code. Ask Codaq to make it.`);
  }
  const current = cls.kind === "none" ? "" : cls.value;
  let next: string;
  try {
    if (patch.op === "classes") {
      if (!isSafeClassName(patch.className)) throw new VisualValueError("className", patch.className);
      next = patch.className.trim().replace(/\s+/g, " ");
    } else next = setVisualProps(current, patch.set, patch.variant ?? "");
  } catch (e) {
    if (e instanceof VisualValueError) throw new PatchError("UNSAFE_VALUE", e.message);
    throw e;
  }
  if (cls.kind === "none") {
    if (!next) return source;
    const lead = /\s/.test(source[node.attrAt - 1] ?? "") ? "" : " ";
    return source.slice(0, node.attrAt) + `${lead}className="${next}"` + (node.attrAt === node.nameEnd ? "" : " ") + source.slice(node.attrAt);
  }
  return source.slice(0, cls.start) + next + source.slice(cls.end);
}

export function applyVisualPatches(files: FileMap, patches: VisualPatch[]): ApplyResult {
  const out: FileMap = { ...files };
  const results: PatchResult[] = [];
  const changed: string[] = [];
  const byFile = new Map<string, VisualPatch[]>();
  for (const p of patches) byFile.set(p.target.file, [...(byFile.get(p.target.file) ?? []), p]);

  for (const [file, list] of byFile) {
    const original = files[file];
    const fail = (code: PatchErrorCode, message: string) => list.forEach((patch) => results.push({ ok: false, patch, code, message }));
    if (original === undefined) {
      fail("NOT_FOUND", `${file} no longer exists.`);
      continue;
    }
    const hash = hashSource(original);
    if (list.some((p) => p.target.hash !== hash)) {
      fail("STALE", `${file} changed since the preview was built.`);
      continue;
    }
    // Later elements first, so earlier offsets stay valid. Same element: in the order given,
    // re-reading it after each edit (its start doesn't move).
    const ordered = list.map((p, i) => ({ p, i })).sort((a, b) => b.p.target.start - a.p.target.start || a.i - b.i);
    let source = original;
    const fileResults: PatchResult[] = [];
    let failed: PatchResult | null = null;
    for (const { p } of ordered) {
      try {
        const node = parseAvt(file, source).byStart.get(p.target.start);
        if (!node) throw new PatchError("NOT_FOUND", "That element is no longer at this place in the file.");
        source = editOne(source, node, p);
        fileResults.push({ ok: true, patch: p });
      } catch (e) {
        const code = e instanceof PatchError ? e.code : "PARSE_ERROR";
        failed = { ok: false, patch: p, code, message: (e as Error).message };
        break;
      }
    }
    if (failed) {
      // All or nothing per file: a half-applied set of edits is never saved.
      const f = failed;
      list.forEach((patch) => results.push(patch === f.patch ? f : { ok: false, patch, code: f.code, message: `Not applied: another change to ${file} failed (${f.message})` }));
      continue;
    }
    results.push(...fileResults);
    if (source !== original) {
      out[file] = source;
      changed.push(file);
    }
  }
  return { files: out, results, changed };
}

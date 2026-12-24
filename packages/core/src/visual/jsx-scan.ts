import { parse } from "sucrase/dist/parser/index.js";
import { TokenType as TT } from "sucrase/dist/parser/tokenizer/types.js";

/**
 * Finds every JSX element in a source file with the exact source ranges the visual editor needs.
 *
 * It runs Sucrase's own tokenizer (the one `transform` uses for the preview build), so strings,
 * regular expressions, template literals, comments and TypeScript generics are told apart from
 * JSX exactly as the build does. No AST is built: elements are read from the token stream.
 */

/** How an element's className is written, which decides whether the editor can rewrite it. */
export type ClassNameSource =
  /** No className attribute: one can be inserted after the tag name. */
  | { kind: "none" }
  /** className="a b" | className={"a b"} | className={`a b`}: `start..end` is the text between the quotes. */
  | { kind: "literal"; start: number; end: number; value: string }
  /** className={cn("a b", cond && "c")}: the first string argument can be rewritten. */
  | { kind: "call-literal"; start: number; end: number; value: string; callee: string; others: string[] }
  /** Anything else (a variable, an expression): only the agent can change it safely. */
  | { kind: "dynamic"; start: number; end: number };

export interface ScannedElement {
  /** Offset of "<". Stable identity of the element while the file doesn't change before it. */
  start: number;
  /** Offset just after the tag name ("<div" → where attributes begin). */
  nameEnd: number;
  /** Offset just after the opening tag's ">". */
  openEnd: number;
  /**
   * Where a new attribute can be written: right after the tag name, or (for a tag with type
   * arguments, `<List<Item> …>`) just before the closing "/>" or ">".
   */
  attrAt: number;
  tag: string;
  selfClosing: boolean;
  className: ClassNameSource;
  /**
   * The element's only child is plain text (or it has no children): `start..end` is the
   * replaceable range, `value` the raw source text. Null when children include elements or {…}.
   */
  text: { start: number; end: number; value: string } | null;
  hasSpread: boolean;
  /** Index of the parent element in the returned list (-1 at the top level). */
  parent: number;
}

const CLASS_CALLEES = new Set(["cn", "clsx", "classNames", "classnames", "cx", "twMerge", "twJoin"]);
const t = (name: string) => TT[name]!;

export function canScan(path: string): boolean {
  return /\.(jsx|tsx|js|mjs)$/.test(path);
}

/** Throws on syntax errors (same as the build would); callers decide whether that matters. */
export function scanJsx(path: string, source: string): ScannedElement[] {
  if (!source.includes("<")) return [];
  const ts = /\.tsx$/.test(path);
  const { tokens } = parse(source, true, ts, false);
  const T = {
    tagStart: t("jsxTagStart"),
    tagEnd: t("jsxTagEnd"),
    name: t("jsxName"),
    text: t("jsxText"),
    emptyText: t("jsxEmptyText"),
    slash: t("slash"),
    braceL: t("braceL"),
    braceR: t("braceR"),
    dollarBraceL: t("dollarBraceL"),
    backQuote: t("backQuote"),
    template: t("template"),
    string: t("string"),
    eq: t("eq"),
    dot: t("dot"),
    colon: t("colon"),
    parenL: t("parenL"),
    jsName: t("name"),
    ellipsis: t("ellipsis"),
    typeArgs: t("typeParameterStart"),
  };

  /** Index of the token closing the brace opened at `i`. */
  const matchBrace = (i: number): number => {
    let depth = 0;
    for (let j = i; j < tokens.length; j++) {
      const ty = tokens[j]!.type;
      if (ty === T.braceL || ty === T.dollarBraceL) depth++;
      else if (ty === T.braceR && --depth === 0) return j;
    }
    return tokens.length - 1;
  };

  /** A literal string between tokens [from, to] (inclusive), or null. */
  const literalAt = (from: number, to: number): { start: number; end: number; value: string } | null => {
    const a = tokens[from];
    if (!a) return null;
    if (a.type === T.string && to === from) return { start: a.start + 1, end: a.end - 1, value: source.slice(a.start + 1, a.end - 1) };
    if (a.type === T.backQuote) {
      // `…` without ${}: backQuote [template] backQuote
      const close = tokens[to];
      if (close?.type !== T.backQuote || to <= from) return null;
      for (let k = from + 1; k < to; k++) if (tokens[k]!.type !== T.template) return null;
      return { start: a.end, end: close.start, value: source.slice(a.end, close.start) };
    }
    return null;
  };

  const out: ScannedElement[] = [];
  const stack: number[] = []; // element indexes; -2 marks a fragment
  const pushAt = new Map<number, number>(); // token index of an opening tag's ">" → element (or -2)

  for (let i = 0; i < tokens.length; i++) {
    const pending = pushAt.get(i);
    if (pending !== undefined) {
      stack.push(pending);
      pushAt.delete(i);
    }
    if (tokens[i]!.type !== T.tagStart) continue;
    const next = tokens[i + 1];
    if (!next) break;
    if (next.type === T.slash) {
      stack.pop(); // closing tag (element or fragment)
      continue;
    }
    if (next.type === T.tagEnd) {
      pushAt.set(i + 1, -2); // <> fragment
      continue;
    }
    if (next.type !== T.name) continue;

    // Tag name: a, a.b.c or a:b
    let j = i + 1;
    let nameEnd = tokens[j]!.end;
    while ((tokens[j + 1]?.type === T.dot || tokens[j + 1]?.type === T.colon) && tokens[j + 2]?.type === T.name) {
      j += 2;
      nameEnd = tokens[j]!.end;
    }
    const tag = source.slice(tokens[i + 1]!.start, nameEnd);
    const hasTypeArgs = tokens[j + 1]?.type === T.typeArgs;

    // Attributes up to this tag's ">" (nested braces skipped).
    let className: ClassNameSource = { kind: "none" };
    let hasSpread = false;
    let k = j + 1;
    let selfClosing = false;
    let endIdx = -1;
    for (; k < tokens.length; k++) {
      const tok = tokens[k]!;
      if (tok.type === T.tagEnd) {
        endIdx = k;
        selfClosing = tokens[k - 1]?.type === T.slash;
        break;
      }
      if (tok.type === T.braceL) {
        if (tokens[k + 1]?.type === T.ellipsis) hasSpread = true;
        k = matchBrace(k);
        continue;
      }
      if (tok.type === T.name && source.slice(tok.start, tok.end) === "className" && tokens[k + 1]?.type === T.eq) {
        const v = tokens[k + 2];
        if (!v) break;
        if (v.type === T.string) {
          className = { kind: "literal", start: v.start + 1, end: v.end - 1, value: source.slice(v.start + 1, v.end - 1) };
          k += 2;
        } else if (v.type === T.braceL) {
          const close = matchBrace(k + 2);
          const lit = literalAt(k + 3, close - 1);
          if (lit) className = { kind: "literal", ...lit };
          else {
            const callee = tokens[k + 3];
            const calleeName = callee && callee.type === T.jsName ? source.slice(callee.start, callee.end) : "";
            const firstArg = tokens[k + 5];
            let callLit: { start: number; end: number; value: string } | null = null;
            if (CLASS_CALLEES.has(calleeName) && tokens[k + 4]?.type === T.parenL && firstArg) {
              if (firstArg.type === T.string) callLit = literalAt(k + 5, k + 5);
              else if (firstArg.type === T.backQuote) {
                let m = k + 6;
                while (tokens[m] && tokens[m]!.type === T.template) m++;
                callLit = literalAt(k + 5, m);
              }
            }
            // The call's other string pieces (cond && "bg-red-500"): an edit to the first literal
            // must not be silently overridden by them.
            const others: string[] = [];
            if (callLit) {
              for (let q = k + 6; q < close; q++) {
                const tq = tokens[q]!;
                if ((tq.type === T.string || tq.type === T.template) && tq.start >= callLit.end) others.push(source.slice(tq.type === T.string ? tq.start + 1 : tq.start, tq.type === T.string ? tq.end - 1 : tq.end));
              }
            }
            className = callLit
              ? { kind: "call-literal", ...callLit, callee: calleeName, others }
              : { kind: "dynamic", start: tokens[k + 2]!.start, end: tokens[close]!.end };
          }
          k = close;
        }
      }
    }
    if (endIdx === -1) continue; // unterminated (the build reports it)
    const openEnd = tokens[endIdx]!.end;
    const attrAt = hasTypeArgs ? tokens[selfClosing ? endIdx - 1 : endIdx]!.start : nameEnd;

    // Static text child: only jsxText between this tag and its closing tag.
    let text: ScannedElement["text"] = null;
    if (!selfClosing) {
      let m = endIdx + 1;
      const texts: number[] = [];
      while (tokens[m] && (tokens[m]!.type === T.text || tokens[m]!.type === T.emptyText)) texts.push(m++);
      if (tokens[m]?.type === T.tagStart && tokens[m + 1]?.type === T.slash) {
        const nonBlank = texts.filter((x) => source.slice(tokens[x]!.start, tokens[x]!.end).trim() !== "");
        if (nonBlank.length === 1) {
          const tok = tokens[nonBlank[0]!]!;
          text = { start: tok.start, end: tok.end, value: source.slice(tok.start, tok.end) };
        } else if (nonBlank.length === 0) {
          text = { start: openEnd, end: tokens[m]!.start, value: source.slice(openEnd, tokens[m]!.start) };
        }
      }
    }

    const parent = [...stack].reverse().find((s) => s >= 0) ?? -1;
    const index = out.length;
    out.push({ start: tokens[i]!.start, nameEnd, openEnd, attrAt, tag, selfClosing, className, text, hasSpread, parent });
    if (!selfClosing) pushAt.set(endIdx, index);
  }
  return out;
}

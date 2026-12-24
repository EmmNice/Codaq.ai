import { canScan, scanJsx, type ClassNameSource } from "./jsx-scan.js";

/**
 * Abstract Visual Tree: the JSX elements of a project, each mapped to its exact source range.
 *
 * Node identity is `file:start` (the offset of "<"), valid for the file content whose hash the
 * node carries. A visual edit only rewrites text inside the edited element's opening tag or its
 * text child, so the edited node keeps its id and elements before it keep theirs.
 */

export type FileMap = Record<string, string>;

export interface AvtNode {
  id: string;
  file: string;
  start: number;
  nameEnd: number;
  openEnd: number;
  /** Where a new attribute (className) can be inserted. */
  attrAt: number;
  tag: string;
  /** A DOM element (div, button…), as opposed to a component (Button, Card…). */
  isHost: boolean;
  selfClosing: boolean;
  className: ClassNameSource;
  text: { start: number; end: number; value: string } | null;
  hasSpread: boolean;
  parent: string | null;
  children: string[];
  /** 1-based line and column of "<" (for messages to the agent). */
  line: number;
  column: number;
}

export interface FileAvt {
  file: string;
  hash: string;
  nodes: AvtNode[];
  byStart: Map<number, AvtNode>;
}

/** FNV-1a (32-bit) + length. Detects that a file changed; not a security control. */
export function hashSource(source: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < source.length; i++) {
    h ^= source.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return `${(h >>> 0).toString(16).padStart(8, "0")}-${source.length.toString(36)}`;
}

export const nodeId = (file: string, start: number) => `${file}:${start}`;

/** "src/App.jsx:120" → { file, start }. Paths never contain ":" followed only by digits at the end. */
export function parseNodeId(id: string): { file: string; start: number } | null {
  const m = /^(.+):(\d+)$/.exec(id);
  return m ? { file: m[1]!, start: Number(m[2]) } : null;
}

function lineColumn(source: string, offset: number): { line: number; column: number } {
  let line = 1;
  let last = -1;
  for (let i = 0; i < offset && i < source.length; i++) {
    if (source.charCodeAt(i) === 10) {
      line++;
      last = i;
    }
  }
  return { line, column: offset - last };
}

export function parseAvt(file: string, source: string): FileAvt {
  const hash = hashSource(source);
  const scanned = canScan(file) ? scanJsx(file, source) : [];
  const nodes: AvtNode[] = scanned.map((s) => ({
    id: nodeId(file, s.start),
    file,
    start: s.start,
    nameEnd: s.nameEnd,
    openEnd: s.openEnd,
    attrAt: s.attrAt,
    tag: s.tag,
    isHost: /^[a-z]/.test(s.tag) && !s.tag.includes("."),
    selfClosing: s.selfClosing,
    className: s.className,
    text: s.text,
    hasSpread: s.hasSpread,
    parent: null,
    children: [],
    ...lineColumn(source, s.start),
  }));
  scanned.forEach((s, i) => {
    if (s.parent >= 0) {
      nodes[i]!.parent = nodes[s.parent]!.id;
      nodes[s.parent]!.children.push(nodes[i]!.id);
    }
  });
  return { file, hash, nodes, byStart: new Map(nodes.map((n) => [n.start, n])) };
}

/** The node at `file:start` in the given files, with the hash of that file. */
export function findNode(files: FileMap, id: string): { node: AvtNode; hash: string } | null {
  const ref = parseNodeId(id);
  if (!ref || !(ref.file in files)) return null;
  try {
    const avt = parseAvt(ref.file, files[ref.file]!);
    const node = avt.byStart.get(ref.start);
    return node ? { node, hash: avt.hash } : null;
  } catch {
    return null;
  }
}

const FRAGMENT = /^(React\.)?Fragment$/;

/**
 * Adds data-codaq-loc="file:start" to every JSX element (offsets of the ORIGINAL source), so a
 * click in the preview resolves to a source location. Preview builds with visual editing only.
 * Returns the source unchanged when it can't be scanned; the build then reports any real error.
 */
export function injectSourceLocations(file: string, source: string): string {
  if (!canScan(file) || !source.includes("<")) return source;
  let scanned;
  try {
    scanned = scanJsx(file, source);
  } catch {
    return source;
  }
  if (!scanned.length) return source;
  // Right after the name, before any {...props}: a component that spreads its props onto a DOM
  // element passes the usage site's location down, so a click selects <Button> where it's used.
  const inserts = scanned
    .filter((el) => !FRAGMENT.test(el.tag))
    .map((el) => {
      const lead = /\s/.test(source[el.attrAt - 1] ?? "") ? "" : " ";
      return { at: el.attrAt, text: `${lead}data-codaq-loc=${JSON.stringify(`${file}:${el.start}`)}${el.attrAt === el.nameEnd ? "" : " "}` };
    })
    .sort((a, b) => a.at - b.at);
  let out = "";
  let at = 0;
  for (const ins of inserts) {
    out += source.slice(at, ins.at) + ins.text;
    at = ins.at;
  }
  return out + source.slice(at);
}

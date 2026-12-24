import type { AvtNode } from "./avt.js";

/**
 * The preview iframe's "select" message (posted by the visual runtime in preview/html.ts).
 * It comes from untrusted app code's window, so the editor validates its shape strictly.
 */
export interface PreviewSelection {
  loc: string;
  /** Ancestor locations, nearest first (for "select parent"). */
  chain: string[];
  tag: string;
  text: string;
  rect: { x: number; y: number; width: number; height: number };
}

const LOC = /^[\w@.\-/]{1,300}:\d{1,9}$/;

export function parseSelectionMessage(data: unknown): PreviewSelection | null {
  if (!data || typeof data !== "object") return null;
  const d = data as Record<string, unknown>;
  if (d.source !== "codaq-preview" || d.type !== "select") return null;
  const p = d.payload as Record<string, unknown> | undefined;
  if (!p || typeof p !== "object") return null;
  const { loc, chain, tag, text, rect } = p as { loc?: unknown; chain?: unknown; tag?: unknown; text?: unknown; rect?: Record<string, unknown> };
  if (typeof loc !== "string" || !LOC.test(loc)) return null;
  const chainOk = Array.isArray(chain) ? chain.filter((c): c is string => typeof c === "string" && LOC.test(c)).slice(0, 8) : [];
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
  return {
    loc,
    chain: chainOk,
    tag: typeof tag === "string" ? tag.slice(0, 40) : "",
    text: typeof text === "string" ? text.slice(0, 200) : "",
    rect: { x: num(rect?.x), y: num(rect?.y), width: num(rect?.width), height: num(rect?.height) },
  };
}

/** A precise instruction for the agent when an edit can't be made visually (dynamic classes). */
export function agentRequestFor(node: AvtNode, change: string): string {
  return `In ${node.file} line ${node.line}, the <${node.tag}> element: ${change}. Change only this element's styling, keep its behaviour and the rest of the file unchanged.`;
}

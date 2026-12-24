import { jsxText } from "../visual/patch.js";
import { fontSizeFromPx, fontWeightFrom, isSafeUtility, radiusFromPx, spacingFromPx } from "../visual/tailwind.js";
import type { FigmaColor, FigmaNode, FigmaPaint, FigmaRect } from "./types.js";

/**
 * Figma frames → a semantic React (TSX) component styled with Tailwind.
 *
 * Layout is constraint-driven: auto layout becomes Flexbox or CSS Grid with Figma's spacing,
 * padding, alignment and fill/hug/fixed sizing; frames without auto layout get a flex stack
 * inferred from where their children sit, and only fall back to absolute positioning (with a
 * warning) when children overlap. Everything taken from the file (names, text, path data) is
 * treated as untrusted: text is JSX-escaped, class tokens are allowlisted, SVG path data is
 * character-checked, and identifiers are rebuilt from letters and digits only.
 */

export const FIGMA_LIMITS = { maxNodes: 3000, maxDepth: 40, maxTextLength: 5000, maxPathLength: 50_000 } as const;

export interface FigmaConversion {
  /** PascalCase component name (unique-safe identifier). */
  component: string;
  code: string;
  warnings: string[];
  fonts: string[];
  stats: { nodes: number; textNodes: number; vectors: number; absolute: number; inferredStacks: number };
}

type Axis = "row" | "col" | null;

interface Ctx {
  /** imageRef → permanent URL (Codaq's asset CDN); unresolved images stay grey placeholders. */
  images: Record<string, string>;
  warnings: Set<string>;
  fonts: Set<string>;
  stats: FigmaConversion["stats"];
  truncated: boolean;
}

const HEX = (n: number) => Math.round(Math.max(0, Math.min(1, n)) * 255).toString(16).padStart(2, "0");

/** Figma colour (0–1 floats) × paint/node opacity → "#rrggbb" or "#rrggbbaa". */
export function figmaHex(c: FigmaColor, opacity = 1): string {
  const a = (c.a ?? 1) * opacity;
  return `#${HEX(c.r)}${HEX(c.g)}${HEX(c.b)}${a < 0.999 ? HEX(a) : ""}`;
}

function colorToken(prefix: "bg" | "text" | "border" | "from" | "to", hex: string): string {
  if (prefix !== "from" && prefix !== "to") {
    if (hex === "#ffffff") return `${prefix}-white`;
    if (hex === "#000000") return `${prefix}-black`;
  }
  return `${prefix}-[${hex}]`;
}

const visiblePaints = (paints?: FigmaPaint[]) => (paints ?? []).filter((p) => p.visible !== false && (p.opacity ?? 1) > 0);

/** PascalCase identifier from a layer name (letters and digits only). */
export function componentName(name: string, fallback = "FigmaDesign"): string {
  const words = name.normalize("NFKD").replace(/[^A-Za-z0-9]+/g, " ").trim().split(/\s+/).filter(Boolean);
  let out = words.map((w) => w[0]!.toUpperCase() + w.slice(1)).join("").slice(0, 60);
  if (!out || !/^[A-Za-z]/.test(out)) out = fallback + out;
  return out;
}

/** Only image URLs Codaq stored itself end up in code (https, plain path, no quotes). */
const SAFE_IMAGE_URL = /^https:\/\/[A-Za-z0-9.-]+(?::\d+)?\/[A-Za-z0-9/._~-]+$/;
function imageUrl(p: FigmaPaint | undefined, ctx: Ctx): string | null {
  const u = p?.type === "IMAGE" && p.imageRef ? ctx.images[p.imageRef] : undefined;
  return u && SAFE_IMAGE_URL.test(u) ? u : null;
}
/** The top visible image fill of a node, if it has a stored URL. */
function topImage(node: FigmaNode, ctx: Ctx): { url: string; fit: "cover" | "contain" } | null {
  const paints = visiblePaints(node.fills);
  const top = paints[paints.length - 1];
  const url = imageUrl(top, ctx);
  return url ? { url, fit: top?.scaleMode === "FIT" ? "contain" : "cover" } : null;
}

/** Path data may only contain SVG path commands and numbers. */
const SAFE_PATH = /^[MmLlHhVvCcSsQqTtAaZz0-9\s.,eE+-]+$/;
const px = (n: number) => Math.round(n * 100) / 100;

function semanticTag(node: FigmaNode, isText: boolean): string {
  const n = node.name.toLowerCase();
  if (isText) return "";
  if (/\b(button|btn|cta)\b/.test(n)) return "button";
  if (/\b(input|text ?field|search ?bar|textbox)\b/.test(n)) return "input";
  if (/^(nav|navbar|navigation)\b/.test(n)) return "nav";
  if (/^header\b/.test(n)) return "header";
  if (/^footer\b/.test(n)) return "footer";
  if (/^main\b/.test(n)) return "main";
  if (/^(section|hero)\b/.test(n)) return "section";
  if (/^link\b/.test(n)) return "a";
  return "div";
}

function textTag(fontSize: number): string {
  return fontSize >= 32 ? "h1" : fontSize >= 24 ? "h2" : fontSize >= 20 ? "h3" : "p";
}

function box(node: FigmaNode): FigmaRect | null {
  const b = node.absoluteBoundingBox;
  return b && [b.x, b.y, b.width, b.height].every(Number.isFinite) ? b : null;
}

/** For a frame without auto layout: a column/row if its children don't overlap on that axis. */
export function inferStack(parent: FigmaNode, kids: FigmaNode[]): { axis: "row" | "col"; gap: number; pad: { t: number; r: number; b: number; l: number }; center: boolean; pushAfter: number[] } | null {
  const pb = box(parent);
  const boxes = kids.map(box);
  if (!pb || kids.length < 2 || boxes.some((b) => !b)) return null;
  const bs = boxes as FigmaRect[];
  for (const axis of ["col", "row"] as const) {
    const start = (b: FigmaRect) => (axis === "col" ? b.y : b.x);
    const end = (b: FigmaRect) => (axis === "col" ? b.y + b.height : b.x + b.width);
    const order = bs.map((b, i) => ({ b, i })).sort((a, z) => start(a.b) - start(z.b));
    const gaps: number[] = [];
    let ok = true;
    for (let k = 1; k < order.length; k++) {
      const g = start(order[k]!.b) - end(order[k - 1]!.b);
      if (g < -1) {
        ok = false;
        break;
      }
      gaps.push(Math.max(0, g));
    }
    if (!ok) continue;
    const sorted = [...gaps].sort((a, z) => a - z);
    const gap = sorted[Math.floor(sorted.length / 2)] ?? 0;
    const first = order[0]!.b;
    const last = order[order.length - 1]!.b;
    const minCross = Math.min(...bs.map((b) => (axis === "col" ? b.x : b.y)));
    const maxCross = Math.max(...bs.map((b) => (axis === "col" ? b.x + b.width : b.y + b.height)));
    const pad =
      axis === "col"
        ? { t: first.y - pb.y, b: pb.y + pb.height - (last.y + last.height), l: minCross - pb.x, r: pb.x + pb.width - maxCross }
        : { l: first.x - pb.x, r: pb.x + pb.width - (last.x + last.width), t: minCross - pb.y, b: pb.y + pb.height - maxCross };
    const mid = axis === "col" ? pb.x + pb.width / 2 : pb.y + pb.height / 2;
    const center = bs.every((b) => Math.abs((axis === "col" ? b.x + b.width / 2 : b.y + b.height / 2) - mid) < 2) && bs.some((b) => (axis === "col" ? b.width : b.height) < (axis === "col" ? pb.width : pb.height) - 4);
    // A gap far larger than the usual one (logo … nav links) is a push, not spacing: the child after
    // it gets margin-auto, so the group sits at the far end as in the design.
    const smallest = gaps.length > 1 ? Math.min(...gaps) : gap;
    const pushAfter = gaps.length > 1 ? gaps.map((g, k) => (g > Math.max(48, smallest * 3) ? k : -1)).filter((k) => k >= 0) : [];
    const usual = gaps.filter((_, k) => !pushAfter.includes(k)).sort((a, z) => a - z);
    const gapUsed = pushAfter.length ? (usual[Math.floor(usual.length / 2)] ?? 0) : gap;
    // Reorder children to reading order on the main axis.
    kids.splice(0, kids.length, ...order.map((o) => kids[o.i]!));
    return { axis, gap: gapUsed, pad: { t: Math.max(0, pad.t), r: Math.max(0, pad.r), b: Math.max(0, pad.b), l: Math.max(0, pad.l) }, center, pushAfter };
  }
  return null;
}

function paddingClasses(t: number, r: number, b: number, l: number): string[] {
  const s = (v: number) => spacingFromPx(px(v));
  if (t === b && l === r && t === l) return t ? [`p-${s(t)}`] : [];
  const out: string[] = [];
  if (t === b) {
    if (t) out.push(`py-${s(t)}`);
  } else {
    if (t) out.push(`pt-${s(t)}`);
    if (b) out.push(`pb-${s(b)}`);
  }
  if (l === r) {
    if (l) out.push(`px-${s(l)}`);
  } else {
    if (l) out.push(`pl-${s(l)}`);
    if (r) out.push(`pr-${s(r)}`);
  }
  return out;
}

function gradientClasses(p: FigmaPaint, opacity: number): string[] | null {
  const stops = p.gradientStops ?? [];
  if (p.type !== "GRADIENT_LINEAR" || stops.length < 2) return null;
  const [h0, h1] = p.gradientHandlePositions ?? [];
  let dir = "b";
  if (h0 && h1) {
    const dx = h1.x - h0.x;
    const dy = h1.y - h0.y;
    dir = Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? "r" : "l") : dy > 0 ? "b" : "t";
  }
  return [`bg-gradient-to-${dir}`, colorToken("from", figmaHex(stops[0]!.color, opacity)), colorToken("to", figmaHex(stops[stops.length - 1]!.color, opacity))];
}

function fillClasses(node: FigmaNode, ctx: Ctx, isText: boolean): string[] {
  const paints = visiblePaints(node.fills);
  const top = paints[paints.length - 1];
  if (!top) return [];
  const op = top.opacity ?? 1;
  if (top.type === "SOLID" && top.color) return [colorToken(isText ? "text" : "bg", figmaHex(top.color, op))];
  if (!isText) {
    const g = gradientClasses(top, op);
    if (g) return g;
    if (top.type === "IMAGE") {
      if (imageUrl(top, ctx)) return []; // drawn as <img> or a background image by renderNode
      ctx.warnings.add("Some images couldn't be copied from Figma and were imported as grey placeholders. Replace them with your own images.");
      return ["bg-gray-200"];
    }
    if (top.type.startsWith("GRADIENT")) ctx.warnings.add("Radial and angular gradients were simplified to their first colour.");
    const c = top.gradientStops?.[0]?.color;
    if (c) return [colorToken("bg", figmaHex(c, op))];
  }
  return [];
}

function decorationClasses(node: FigmaNode, isText: boolean): string[] {
  const out: string[] = [];
  const stroke = visiblePaints(node.strokes).find((s) => s.type === "SOLID" && s.color);
  if (stroke && !isText && (node.strokeWeight ?? 1) > 0) {
    const w = node.strokeWeight ?? 1;
    out.push(w === 1 ? "border" : `border-[${px(w)}px]`, colorToken("border", figmaHex(stroke.color!, stroke.opacity ?? 1)));
  }
  const radii = node.rectangleCornerRadii;
  if (radii && radii.some((r) => r !== radii[0])) out.push(`rounded-[${radii.map((r) => `${px(r)}px`).join("_")}]`);
  else {
    const r = radii?.[0] ?? node.cornerRadius ?? 0;
    if (r > 0) out.push(node.type === "ELLIPSE" ? "rounded-full" : radiusFromPx(r));
  }
  const shadow = (node.effects ?? []).find((e) => e.type === "DROP_SHADOW" && e.visible !== false);
  if (shadow) {
    const r = shadow.radius ?? 4;
    out.push(r <= 3 ? "shadow-sm" : r <= 8 ? "shadow" : r <= 16 ? "shadow-md" : r <= 28 ? "shadow-lg" : "shadow-xl");
  }
  if (node.opacity !== undefined && node.opacity < 0.999) out.push(`opacity-[${px(node.opacity)}]`);
  if (node.clipsContent && !isText) out.push("overflow-hidden");
  return out;
}

/** Sizing of a child inside its parent's flex/grid layout. */
function sizingClasses(node: FigmaNode, parentAxis: Axis, isText: boolean): string[] {
  const out: string[] = [];
  const b = box(node);
  const h = node.layoutSizingHorizontal ?? (node.layoutGrow === 1 && parentAxis === "row" ? "FILL" : node.layoutAlign === "STRETCH" && parentAxis === "col" ? "FILL" : undefined);
  const v = node.layoutSizingVertical ?? (node.layoutGrow === 1 && parentAxis === "col" ? "FILL" : node.layoutAlign === "STRETCH" && parentAxis === "row" ? "FILL" : undefined);
  if (h === "FILL") out.push(parentAxis === "row" ? "flex-1 min-w-0" : "w-full");
  else if (h === "FIXED" && b) out.push(`w-[${px(b.width)}px]`, ...(parentAxis === "row" ? ["shrink-0"] : []));
  else if (h === undefined && b && !isText && !node.children?.length) out.push(`w-[${px(b.width)}px]`);
  if (v === "FILL") out.push(parentAxis === "col" ? "flex-1" : "self-stretch");
  else if ((v === "FIXED" || (v === undefined && !node.children?.length)) && b && !isText) out.push(`h-[${px(b.height)}px]`);
  return out.flatMap((c) => c.split(" "));
}

function textClasses(node: FigmaNode, ctx: Ctx): string[] {
  const s = node.style ?? {};
  const out: string[] = [];
  if (s.fontSize) out.push(fontSizeFromPx(s.fontSize));
  if (s.fontWeight && s.fontWeight !== 400) out.push(fontWeightFrom(s.fontWeight));
  if (s.italic) out.push("italic");
  if (s.lineHeightPx && s.fontSize && Math.abs(s.lineHeightPx - s.fontSize * 1.5) > 1) out.push(`leading-[${px(s.lineHeightPx)}px]`);
  if (s.letterSpacing && Math.abs(s.letterSpacing) >= 0.1) out.push(`tracking-[${px(s.letterSpacing)}px]`);
  if (s.textAlignHorizontal === "CENTER") out.push("text-center");
  else if (s.textAlignHorizontal === "RIGHT") out.push("text-right");
  else if (s.textAlignHorizontal === "JUSTIFIED") out.push("text-justify");
  if (s.textCase === "UPPER") out.push("uppercase");
  else if (s.textCase === "LOWER") out.push("lowercase");
  else if (s.textCase === "TITLE") out.push("capitalize");
  if (s.textDecoration === "UNDERLINE") out.push("underline");
  else if (s.textDecoration === "STRIKETHROUGH") out.push("line-through");
  if (s.fontFamily && /^[A-Za-z0-9 ]{1,40}$/.test(s.fontFamily)) {
    ctx.fonts.add(s.fontFamily);
    out.push(`font-[${s.fontFamily.trim().replace(/\s+/g, "_")}]`);
  }
  return out;
}

const cls = (list: string[]) => {
  const safe = [...new Set(list.filter((c) => c && isSafeUtility(c)))];
  return safe.length ? ` className="${safe.join(" ")}"` : "";
};
const attr = (s: string) => s.replace(/[^A-Za-z0-9 .,:;!?'()&/-]/g, "").slice(0, 120);

function renderNode(node: FigmaNode, depth: number, parentAxis: Axis, ctx: Ctx, extra: string[] = []): string {
  if (node.visible === false) return "";
  if (++ctx.stats.nodes > FIGMA_LIMITS.maxNodes || depth > FIGMA_LIMITS.maxDepth) {
    ctx.truncated = true;
    return "";
  }
  const pad = "  ".repeat(depth + 2);
  const isText = node.type === "TEXT";

  if (isText) {
    ctx.stats.textNodes++;
    const text = (node.characters ?? "").slice(0, FIGMA_LIMITS.maxTextLength);
    const tag = node.name.toLowerCase().startsWith("link") ? "a" : textTag(node.style?.fontSize ?? 16);
    // Single-line text in the design stays on one line: browser fonts are often a little wider than
    // Figma's, which otherwise breaks short labels ("1 lb") onto two lines.
    const tb = box(node);
    const lineH = node.style?.lineHeightPx ?? (node.style?.fontSize ?? 16) * 1.3;
    const oneLine = !text.includes("\n") && tb !== null && tb.height < lineH * 1.6;
    const classes = [...extra, ...sizingClasses(node, parentAxis, true), ...textClasses(node, ctx), ...fillClasses(node, ctx, true), ...decorationClasses(node, true), ...(oneLine ? ["whitespace-nowrap"] : [])];
    const lines = text.split(/\r?\n/);
    const body = lines.map((l) => (l ? jsxText(l) : "")).join("<br />");
    return `${pad}<${tag}${tag === "a" ? ' href="#"' : ""}${cls(classes)}>${body}</${tag}>`;
  }

  // A line (divider): a bar as thick as its stroke, centred on the line like Figma draws it.
  const lb = box(node);
  if (node.type === "LINE" && lb) {
    const stroke = visiblePaints(node.strokes).find((x) => x.type === "SOLID" && x.color);
    const w = Math.max(1, node.strokeWeight ?? 1);
    const vertical = lb.width < 1 && lb.height > 0;
    const size = vertical ? [`w-[${px(w)}px]`, `h-[${px(lb.height)}px]`, `-ml-[${px(w / 2)}px]`] : [`h-[${px(w)}px]`, lb.width ? `w-[${px(lb.width)}px]` : "w-full", `-mt-[${px(w / 2)}px]`];
    return `${pad}<div role="separator"${cls([...extra, ...size, ...(stroke ? [colorToken("bg", figmaHex(stroke.color!, stroke.opacity ?? 1))] : ["bg-gray-200"])])} />`;
  }
  const isVector = ["VECTOR", "BOOLEAN_OPERATION", "STAR", "LINE", "REGULAR_POLYGON"].includes(node.type) || (node.type === "ELLIPSE" && node.fillGeometry?.length);
  const b = box(node);
  const vectorShapes = (n: FigmaNode) => (visiblePaints(n.fills).length ? (n.fillGeometry ?? []) : []).length + (visiblePaints(n.strokes).length ? (n.strokeGeometry ?? []) : []).length;
  if ((isVector || node.type === "VECTOR") && b && vectorShapes(node)) {
    ctx.stats.vectors++;
    const paint = (list?: FigmaPaint[]) => {
      const p = visiblePaints(list).find((x) => x.type === "SOLID" && x.color);
      return p ? figmaHex(p.color!, p.opacity ?? 1) : "currentColor";
    };
    const shape = (g: { path: string; windingRule?: string }, color: string) => `<path d="${g.path}" fill="${color}"${g.windingRule === "EVENODD" ? ' fillRule="evenodd" clipRule="evenodd"' : ""} />`;
    const safe = (list?: { path: string; windingRule?: string }[]) => (list ?? []).filter((g) => g.path.length <= FIGMA_LIMITS.maxPathLength && SAFE_PATH.test(g.path));
    // Paths are relative to the node's own box. Stroke outlines are filled with the stroke colour.
    const paths = [
      ...(visiblePaints(node.fills).length ? safe(node.fillGeometry).map((g) => shape(g, paint(node.fills))) : []),
      ...(visiblePaints(node.strokes).length ? safe(node.strokeGeometry).map((g) => shape(g, paint(node.strokes))) : []),
    ];
    if (paths.length) {
      return `${pad}<svg${cls([...extra, ...sizingClasses(node, parentAxis, false).filter((c) => !/^[wh]-/.test(c)), "shrink-0"])} width="${px(b.width)}" height="${px(b.height)}" viewBox="0 0 ${px(b.width)} ${px(b.height)}" fill="none" aria-hidden="true">${paths.join("")}</svg>`;
    }
  }

  const tag = semanticTag(node, false);
  const classes: string[] = [...extra];
  const kids = (node.children ?? []).filter((c) => c.visible !== false);
  const flowKids = kids.filter((c) => c.layoutPositioning !== "ABSOLUTE");
  const absKids = kids.filter((c) => c.layoutPositioning === "ABSOLUTE");
  let axis: Axis = null;
  let childExtra: (c: FigmaNode) => string[] = () => [];

  if (node.layoutMode === "HORIZONTAL" || node.layoutMode === "VERTICAL") {
    axis = node.layoutMode === "HORIZONTAL" ? "row" : "col";
    classes.push("flex", axis === "row" ? "flex-row" : "flex-col");
    if (node.layoutWrap === "WRAP") classes.push("flex-wrap");
    const gap = node.primaryAxisAlignItems === "SPACE_BETWEEN" ? 0 : (node.itemSpacing ?? 0);
    if (node.layoutWrap === "WRAP" && node.counterAxisSpacing !== undefined && node.counterAxisSpacing !== gap) {
      if (gap) classes.push(`${axis === "row" ? "gap-x" : "gap-y"}-${spacingFromPx(px(gap))}`);
      if (node.counterAxisSpacing) classes.push(`${axis === "row" ? "gap-y" : "gap-x"}-${spacingFromPx(px(node.counterAxisSpacing))}`);
    } else if (gap) classes.push(`gap-${spacingFromPx(px(gap))}`);
    classes.push(...paddingClasses(node.paddingTop ?? 0, node.paddingRight ?? 0, node.paddingBottom ?? 0, node.paddingLeft ?? 0));
    const justify = { MIN: "justify-start", CENTER: "justify-center", MAX: "justify-end", SPACE_BETWEEN: "justify-between" }[node.primaryAxisAlignItems ?? "MIN"];
    const items = { MIN: "items-start", CENTER: "items-center", MAX: "items-end", BASELINE: "items-baseline" }[node.counterAxisAlignItems ?? "MIN"];
    if (justify && justify !== "justify-start") classes.push(justify);
    if (items) classes.push(items);
  } else if (node.layoutMode === "GRID") {
    axis = "row";
    classes.push("grid", `grid-cols-${Math.max(1, Math.min(12, node.gridColumnCount ?? 2))}`);
    const rg = node.gridRowGap ?? node.itemSpacing ?? 0;
    const cg = node.gridColumnGap ?? node.counterAxisSpacing ?? rg;
    if (rg === cg) {
      if (rg) classes.push(`gap-${spacingFromPx(px(rg))}`);
    } else {
      if (cg) classes.push(`gap-x-${spacingFromPx(px(cg))}`);
      if (rg) classes.push(`gap-y-${spacingFromPx(px(rg))}`);
    }
    classes.push(...paddingClasses(node.paddingTop ?? 0, node.paddingRight ?? 0, node.paddingBottom ?? 0, node.paddingLeft ?? 0));
  } else if (flowKids.length) {
    const stack = flowKids.length >= 2 ? inferStack(node, flowKids) : null;
    const pb = box(node);
    if (stack) {
      ctx.stats.inferredStacks++;
      axis = stack.axis;
      classes.push("flex", axis === "row" ? "flex-row" : "flex-col");
      if (stack.gap) classes.push(`gap-${spacingFromPx(px(stack.gap))}`);
      classes.push(...paddingClasses(stack.pad.t, stack.pad.r, stack.pad.b, stack.pad.l));
      classes.push(stack.center ? "items-center" : axis === "row" ? "items-center" : "items-start");
      const pushed = new Set(stack.pushAfter.map((k) => flowKids[k + 1]).filter(Boolean));
      if (pushed.size) childExtra = (c) => (pushed.has(c) ? [axis === "row" ? "ml-auto" : "mt-auto"] : []);
    } else if (flowKids.length === 1 && pb && box(flowKids[0]!)) {
      // One child: padding around it.
      const cb = box(flowKids[0]!)!;
      axis = "col";
      classes.push("flex", "flex-col", ...paddingClasses(Math.max(0, cb.y - pb.y), Math.max(0, pb.x + pb.width - cb.x - cb.width), Math.max(0, pb.y + pb.height - cb.y - cb.height), Math.max(0, cb.x - pb.x)), "items-start");
    } else if (pb) {
      // Overlapping children: positioned relative to this frame.
      ctx.stats.absolute++;
      ctx.warnings.add("Some frames have overlapping layers without auto layout; they were positioned absolutely. Add auto layout in Figma for a responsive result.");
      classes.push("relative", `w-[${px(pb.width)}px]`, `h-[${px(pb.height)}px]`);
      childExtra = (c) => {
        const cb = box(c);
        return cb ? ["absolute", `left-[${px(cb.x - pb.x)}px]`, `top-[${px(cb.y - pb.y)}px]`, ...(c.type === "TEXT" ? [] : [`w-[${px(cb.width)}px]`, `h-[${px(cb.height)}px]`])] : [];
      };
    }
  }
  // An absolutely placed frame is already a positioning context; adding "relative" would override
  // "absolute" (Tailwind orders relative after absolute) and drop it into the normal flow.
  const placed = classes.includes("absolute");
  if (placed) {
    for (let i = classes.length - 1; i >= 0; i--) if (classes[i] === "relative") classes.splice(i, 1);
  } else if (absKids.length && !classes.includes("relative")) classes.push("relative");

  if (depth === 0) {
    // The root frame fills the page up to its designed width, then centres.
    if (b) {
      // Fixed-size canvas (absolute layout): keep its size, centred. Flow layout: fill up to the designed width.
      const fixed = classes.some((c) => /^w-\[/.test(c));
      // A fixed canvas never widens the page on small screens: it scrolls inside itself instead.
      classes.push(...(fixed ? ["mx-auto", "max-w-full", "overflow-x-auto", "overflow-y-hidden"] : ["w-full", `max-w-[${px(b.width)}px]`, "mx-auto"]));
    }
  } else classes.push(...sizingClasses(node, parentAxis, false));
  classes.push(...fillClasses(node, ctx, false), ...decorationClasses(node, false));

  // A field frame holding only text becomes an <input>: the text is its value (Figma shows what's
  // typed). A field with an icon or other parts stays a box, so nothing in the design is lost.
  if (tag === "input" && kids.length > 0 && kids.every((k) => k.type === "TEXT")) {
    const t = kids[0]!;
    const value = attr(t.characters ?? "");
    const label = attr(node.name) || "Input";
    const tb = box(t);
    // Its own box: the field's size, the text's inset as padding, the field's fill and border.
    const own = [
      ...extra,
      ...(depth === 0 ? [] : sizingClasses(node, parentAxis, false)),
      ...(b && !node.layoutSizingHorizontal ? [`w-[${px(b.width)}px]`] : []),
      ...(b ? [`h-[${px(b.height)}px]`] : []),
      ...(b && tb ? [`pl-${spacingFromPx(px(Math.max(0, tb.x - b.x)))}`] : []),
      ...fillClasses(node, ctx, false),
      ...decorationClasses(node, false),
      ...textClasses(t, ctx),
      ...fillClasses(t, ctx, true),
    ];
    return `${pad}<input type="text" defaultValue="${value}" aria-label="${label}"${cls(own)} />`;
  }
  const finalTag = tag === "input" ? "div" : tag;
  const img = topImage(node, ctx);
  const pb = box(node);
  const rendered = [
    ...flowKids.map((c) => renderNode(c, depth + 1, axis, ctx, childExtra(c))),
    ...absKids.map((c) => {
      const cb = box(c);
      return renderNode(c, depth + 1, null, ctx, pb && cb ? ["absolute", `left-[${px(cb.x - pb.x)}px]`, `top-[${px(cb.y - pb.y)}px]`] : []);
    }),
  ].filter(Boolean);
  const open = `<${finalTag}${finalTag === "button" ? ' type="button"' : finalTag === "a" ? ' href="#"' : ""}${finalTag === "div" && tag === "input" ? ` role="group" aria-label="${attr(node.name) || "Field"}"` : ""}${cls(classes)}`;
  if (!rendered.length && img) {
    // A picture: the stored image, cropped like Figma's "Fill" (or fitted for "Fit").
    return `${pad}<img src="${img.url}" alt="${attr(node.name) || "Image"}" loading="lazy"${cls([...classes, img.fit === "contain" ? "object-contain" : "object-cover"])} />`;
  }
  const bgStyle = img ? ` style={{ backgroundImage: "url(${img.url})", backgroundSize: "${img.fit}", backgroundPosition: "center" }}` : "";
  if (!rendered.length) {
    const isImage = visiblePaints(node.fills).some((p) => p.type === "IMAGE");
    return `${pad}${open}${isImage ? ` role="img" aria-label="${attr(node.name) || "Image"}"` : ""} />`;
  }
  return `${pad}${open}${bgStyle}>\n${rendered.join("\n")}\n${pad}</${finalTag}>`;
}

/** Every image id used by visible image fills in a frame (to copy them before converting). */
export function imageRefs(root: FigmaNode, limit = 50): string[] {
  const out = new Set<string>();
  const walk = (n: FigmaNode, depth: number) => {
    if (n.visible === false || depth > FIGMA_LIMITS.maxDepth || out.size >= limit) return;
    for (const p of visiblePaints(n.fills)) if (p.type === "IMAGE" && p.imageRef && /^[a-f0-9]{20,64}$/i.test(p.imageRef)) out.add(p.imageRef);
    for (const c of n.children ?? []) walk(c, depth + 1);
  };
  walk(root, 0);
  return [...out].slice(0, limit);
}

/** Picture layers (no children) per image id: Figma can render these at their displayed size. */
export function imageLeafNodes(root: FigmaNode, refs: string[]): Record<string, string> {
  const want = new Set(refs);
  const out: Record<string, string> = {};
  const walk = (n: FigmaNode, depth: number) => {
    if (n.visible === false || depth > FIGMA_LIMITS.maxDepth) return;
    const top = visiblePaints(n.fills).at(-1);
    if (top?.type === "IMAGE" && top.imageRef && want.has(top.imageRef) && !n.children?.length && !(top.imageRef in out) && /^\d{1,10}:\d{1,10}$/.test(n.id)) out[top.imageRef] = n.id;
    for (const c of n.children ?? []) walk(c, depth + 1);
  };
  walk(root, 0);
  return out;
}

export function figmaToReact(root: FigmaNode, opts: { name?: string; images?: Record<string, string> } = {}): FigmaConversion {
  const ctx: Ctx = { images: opts.images ?? {}, warnings: new Set(), fonts: new Set(), stats: { nodes: 0, textNodes: 0, vectors: 0, absolute: 0, inferredStacks: 0 }, truncated: false };
  const component = componentName(opts.name ?? root.name);
  const body = renderNode(root, 0, null, ctx) || "    <div />";
  if (ctx.truncated) ctx.warnings.add(`The design is larger than ${FIGMA_LIMITS.maxNodes} layers or ${FIGMA_LIMITS.maxDepth} levels deep; the rest was left out. Import a smaller frame.`);
  const code = `/** Imported from Figma ("${attr(root.name)}"). Layout uses Flexbox/Grid from the design's auto layout. */\nexport default function ${component}() {\n  return (\n${body}\n  );\n}\n`;
  return { component, code, warnings: [...ctx.warnings], fonts: [...ctx.fonts], stats: ctx.stats };
}

/** Google Fonts stylesheet for the fonts a design uses (names already allowlisted). */
export function fontsLink(fonts: string[]): string | null {
  const list = fonts.filter((f) => /^[A-Za-z0-9 ]{1,40}$/.test(f)).slice(0, 6);
  if (!list.length) return null;
  return `https://fonts.googleapis.com/css2?${list.map((f) => `family=${f.trim().replace(/\s+/g, "+")}:wght@300;400;500;600;700`).join("&")}&display=swap`;
}

/** A complete, runnable React app around an imported design (for empty or new projects). */
export function figmaAppFiles(conv: FigmaConversion, title: string): Record<string, string> {
  const link = fontsLink(conv.fonts);
  const safeTitle = attr(title) || "Imported design";
  return {
    "index.html": `<!doctype html>\n<html lang="en">\n  <head>\n    <meta charset="UTF-8" />\n    <meta name="viewport" content="width=device-width, initial-scale=1.0" />\n    <title>${safeTitle}</title>\n${link ? `    <link rel="preconnect" href="https://fonts.googleapis.com" />\n    <link rel="stylesheet" href="${link}" />\n` : ""}  </head>\n  <body>\n    <div id="root"></div>\n    <script type="module" src="/src/main.tsx"></script>\n  </body>\n</html>\n`,
    "src/main.tsx": `import { StrictMode } from "react";\nimport { createRoot } from "react-dom/client";\nimport App from "./App";\n\ncreateRoot(document.getElementById("root")!).render(\n  <StrictMode>\n    <App />\n  </StrictMode>,\n);\n`,
    "src/App.tsx": `import ${conv.component} from "./figma/${conv.component}";\n\nexport default function App() {\n  return (\n    <div className="min-h-screen bg-white">\n      <${conv.component} />\n    </div>\n  );\n}\n`,
    [`src/figma/${conv.component}.tsx`]: conv.code,
    "package.json": `${JSON.stringify({ name: componentName(title, "app").toLowerCase(), private: true, type: "module", dependencies: { react: "18.3.1", "react-dom": "18.3.1" } }, null, 2)}\n`,
  };
}

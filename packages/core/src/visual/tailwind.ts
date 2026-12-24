/**
 * Tailwind utilities as design variables. The visual editor reads and writes these, never raw
 * CSS: each property maps to one Tailwind utility family, setting a property removes the
 * utilities it overrides (p-4 replaces px-2 and pt-1), and everything the editor doesn't manage
 * (other variants, custom classes, unknown utilities) is left exactly where it was.
 */

export const VISUAL_PROPS = [
  "p", "px", "py", "pt", "pr", "pb", "pl",
  "m", "mx", "my", "mt", "mr", "mb", "ml",
  "gap", "gapX", "gapY",
  "display", "direction", "wrap", "justify", "items", "gridCols",
  "bg", "textColor", "fontSize", "fontWeight", "textAlign",
  "rounded", "width", "maxWidth",
] as const;
export type VisualProp = (typeof VISUAL_PROPS)[number];
export type VisualProps = Partial<Record<VisualProp, string>>;
export type VisualChanges = Partial<Record<VisualProp, string | null>>;

/** Tailwind's default spacing scale (p-*, m-*, gap-*). 1 unit = 4px. */
export const SPACING_SCALE = ["0", "px", "0.5", "1", "1.5", "2", "2.5", "3", "3.5", "4", "5", "6", "7", "8", "9", "10", "11", "12", "14", "16", "20", "24", "28", "32", "36", "40", "44", "48", "52", "56", "60", "64", "72", "80", "96"] as const;
export const PALETTE = ["slate", "gray", "zinc", "neutral", "stone", "red", "orange", "amber", "yellow", "lime", "green", "emerald", "teal", "cyan", "sky", "blue", "indigo", "violet", "purple", "fuchsia", "pink", "rose"] as const;
export const SHADES = ["50", "100", "200", "300", "400", "500", "600", "700", "800", "900", "950"] as const;
/** shadcn/ui semantic colour tokens (CSS variables). */
export const SEMANTIC_COLORS = ["background", "foreground", "primary", "primary-foreground", "secondary", "secondary-foreground", "muted", "muted-foreground", "accent", "accent-foreground", "destructive", "destructive-foreground", "card", "card-foreground", "border", "input", "ring"] as const;
export const FONT_SIZES = ["xs", "sm", "base", "lg", "xl", "2xl", "3xl", "4xl", "5xl", "6xl", "7xl", "8xl", "9xl"] as const;
export const FONT_WEIGHTS = ["thin", "extralight", "light", "normal", "medium", "semibold", "bold", "extrabold", "black"] as const;
export const RADII = ["none", "sm", "", "md", "lg", "xl", "2xl", "3xl", "full"] as const;
/** px per font size, for converting designs (Tailwind defaults). */
export const FONT_SIZE_PX: Record<string, number> = { xs: 12, sm: 14, base: 16, lg: 18, xl: 20, "2xl": 24, "3xl": 30, "4xl": 36, "5xl": 48, "6xl": 60, "7xl": 72, "8xl": 96, "9xl": 128 };
export const RADIUS_PX: Record<string, number> = { none: 0, sm: 2, "": 4, md: 6, lg: 8, xl: 12, "2xl": 16, "3xl": 24 };

const SPACING_PROPS: Record<string, VisualProp> = { p: "p", px: "px", py: "py", pt: "pt", pr: "pr", pb: "pb", pl: "pl", m: "m", mx: "mx", my: "my", mt: "mt", mr: "mr", mb: "mb", ml: "ml" };
const DISPLAY = new Set(["block", "inline-block", "inline", "flex", "inline-flex", "grid", "inline-grid", "hidden", "contents", "table", "flow-root"]);
const NON_COLOR_BG = /^bg-(fixed|local|scroll|clip-.+|origin-.+|repeat.*|no-repeat|auto|cover|contain|center|top|bottom|left|right|left-top|left-bottom|right-top|right-bottom|gradient-.+|linear-.+|radial.*|conic.*|none|blend-.+|opacity-.+|\[url\(.+)$/;
const NON_COLOR_TEXT = /^text-(ellipsis|clip|wrap|nowrap|balance|pretty|opacity-.+)$/;
const SCALE_VALUE = /^(\d+(\.5)?|px|auto|full|\[-?[\d.]+(px|rem|em|%|vh|vw)\])$/;

/** Splits "md:hover:!-mt-4" into variant "md:hover" and utility "!-mt-4" (colons in [] kept). */
export function splitVariant(token: string): { variant: string; utility: string } {
  let depth = 0;
  let cut = -1;
  for (let i = 0; i < token.length; i++) {
    const c = token[i];
    if (c === "[") depth++;
    else if (c === "]") depth--;
    else if (c === ":" && depth === 0) cut = i;
  }
  return cut === -1 ? { variant: "", utility: token } : { variant: token.slice(0, cut), utility: token.slice(cut + 1) };
}

/** Which visual property a utility (without variant) sets, or null if the editor doesn't manage it. */
export function classify(utility: string): VisualProp | null {
  const u = utility.replace(/^!/, "");
  const spacing = /^-?(p|px|py|pt|pr|pb|pl|m|mx|my|mt|mr|mb|ml)-(.+)$/.exec(u);
  if (spacing && SCALE_VALUE.test(spacing[2]!)) {
    if (u.startsWith("-") && spacing[1]!.startsWith("p")) return null; // negative padding doesn't exist
    if (spacing[2] === "auto" && spacing[1]!.startsWith("p")) return null;
    return SPACING_PROPS[spacing[1]!]!;
  }
  const gap = /^gap-(x-|y-)?(.+)$/.exec(u);
  if (gap && SCALE_VALUE.test(gap[2]!)) return gap[1] === "x-" ? "gapX" : gap[1] === "y-" ? "gapY" : "gap";
  if (DISPLAY.has(u)) return "display";
  if (/^flex-(row|col)(-reverse)?$/.test(u)) return "direction";
  if (/^flex-(wrap|nowrap|wrap-reverse)$/.test(u)) return "wrap";
  if (/^justify-(start|end|center|between|around|evenly|stretch|normal)$/.test(u)) return "justify";
  if (/^items-(start|end|center|baseline|stretch)$/.test(u)) return "items";
  if (/^grid-cols-(\d+|none|subgrid|\[[^\]]+\])$/.test(u)) return "gridCols";
  if (/^text-(xs|sm|base|lg|xl|[2-9]xl|\[\d[\d.]*(px|rem|em)\])$/.test(u)) return "fontSize";
  if (/^text-(left|center|right|justify|start|end)$/.test(u)) return "textAlign";
  if (/^font-(thin|extralight|light|normal|medium|semibold|bold|extrabold|black|\[\d{3}\])$/.test(u)) return "fontWeight";
  if (/^text-.+/.test(u) && !NON_COLOR_TEXT.test(u)) return "textColor";
  if (/^bg-.+/.test(u) && !NON_COLOR_BG.test(u)) return "bg";
  if (/^rounded(-(none|sm|md|lg|xl|2xl|3xl|full|\[[^\]]+\]))?$/.test(u)) return "rounded";
  if (/^w-.+/.test(u)) return "width";
  if (/^max-w-.+/.test(u)) return "maxWidth";
  return null;
}

/** Properties a property overrides when it's set (p-4 replaces px-*, pt-* …). */
export function covers(prop: VisualProp): VisualProp[] {
  switch (prop) {
    case "p": return ["p", "px", "py", "pt", "pr", "pb", "pl"];
    case "px": return ["px", "pl", "pr"];
    case "py": return ["py", "pt", "pb"];
    case "m": return ["m", "mx", "my", "mt", "mr", "mb", "ml"];
    case "mx": return ["mx", "ml", "mr"];
    case "my": return ["my", "mt", "mb"];
    case "gap": return ["gap", "gapX", "gapY"];
    default: return [prop];
  }
}

/**
 * A class token safe to write into a string literal or template literal in generated code: no
 * quotes, backticks, braces, "$" or angle brackets, and nothing that ends the literal.
 */
export function isSafeUtility(token: string): boolean {
  return token.length > 0 && token.length <= 120 && /^[A-Za-z0-9:_\-./%#[\]!(),]+$/.test(token);
}

/** Every class in a className string must be safe (used for raw className edits). */
export function isSafeClassName(className: string): boolean {
  return className.length <= 4000 && className.split(/\s+/).filter(Boolean).every(isSafeUtility);
}

export class VisualValueError extends Error {
  constructor(readonly prop: string, readonly value: string) {
    super(`"${value}" is not a valid value for ${prop}`);
  }
}

/** The managed properties set by a className for one variant ("" = base styles). */
export function readVisualProps(className: string, variant = ""): VisualProps {
  const out: VisualProps = {};
  for (const token of className.split(/\s+/).filter(Boolean)) {
    const v = splitVariant(token);
    if (v.variant !== variant) continue;
    const prop = classify(v.utility);
    if (prop) out[prop] = v.utility;
  }
  return out;
}

/**
 * Applies changes for one variant: each changed property's overridden utilities are removed in
 * place and the new utility is appended. Unmanaged classes keep their position and spacing.
 * Throws VisualValueError when a value isn't a safe utility of the property it's set on.
 */
export function setVisualProps(className: string, changes: VisualChanges, variant = ""): string {
  if (variant && !/^[a-z0-9-]+(:[a-z0-9-]+)*$/.test(variant)) throw new VisualValueError("variant", variant);
  const prefix = variant ? `${variant}:` : "";
  // Tokens and the whitespace between them, so untouched classes keep their exact spacing.
  const parts = className.split(/(\s+)/).filter((p) => p !== "");
  const propOf = (part: string): VisualProp | null => {
    if (/^\s+$/.test(part)) return null;
    const v = splitVariant(part);
    return v.variant === variant ? classify(v.utility) : null;
  };
  for (const [prop, value] of Object.entries(changes) as [VisualProp, string | null | undefined][]) {
    if (value === undefined) continue;
    if (!VISUAL_PROPS.includes(prop)) throw new VisualValueError(prop, String(value));
    if (value !== null && (!isSafeUtility(value) || classify(value) !== prop)) throw new VisualValueError(prop, value);
    const covered = new Set(covers(prop));
    // The same property already set: replace it where it is. Otherwise append.
    const same = value === null ? -1 : parts.findIndex((p) => propOf(p) === prop);
    if (same !== -1) parts[same] = prefix + value!;
    for (let i = parts.length - 1; i >= 0; i--) {
      if (i === same || i >= parts.length) continue;
      const p = propOf(parts[i]!);
      if (p && covered.has(p)) {
        // Remove the token with the whitespace before it (or after it, at the start).
        if (i > 0 && /^\s+$/.test(parts[i - 1]!)) parts.splice(i - 1, 2);
        else parts.splice(i, /^\s+$/.test(parts[i + 1] ?? "") ? 2 : 1);
      }
    }
    if (value !== null && same === -1) {
      const trailing = parts.length && /^\s+$/.test(parts[parts.length - 1]!) ? parts.pop()! : "";
      if (parts.length) parts.push(" ");
      parts.push(prefix + value, ...(trailing ? [trailing] : []));
    }
  }
  return parts.join("");
}

/** Pixels → spacing utility suffix: "4" for 16px, "[13px]" off the scale. */
export function spacingFromPx(px: number): string {
  const v = Math.round(px * 100) / 100;
  if (v === 1) return "px";
  const units = v / 4;
  const s = String(units);
  return (SPACING_SCALE as readonly string[]).includes(s) ? s : `[${v}px]`;
}

export function fontSizeFromPx(px: number): string {
  const hit = Object.entries(FONT_SIZE_PX).find(([, v]) => v === Math.round(px));
  return hit ? `text-${hit[0]}` : `text-[${Math.round(px * 100) / 100}px]`;
}

export function radiusFromPx(px: number): string {
  if (px >= 9999) return "rounded-full";
  const hit = Object.entries(RADIUS_PX).find(([, v]) => v === Math.round(px));
  return hit ? (hit[0] ? `rounded-${hit[0]}` : "rounded") : `rounded-[${Math.round(px * 100) / 100}px]`;
}

/** Figma/CSS numeric font weight → Tailwind font-*. */
export function fontWeightFrom(weight: number): string {
  const names = ["thin", "extralight", "light", "normal", "medium", "semibold", "bold", "extrabold", "black"];
  const i = Math.min(8, Math.max(0, Math.round(weight / 100) - 1));
  return `font-${names[i]}`;
}

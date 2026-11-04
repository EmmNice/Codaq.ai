/**
 * The project's brand kit: one small file (src/brand/brand.json) with the name, voice, colours,
 * fonts and logo files the first build chose. Every later task gets it up front, so a website, a
 * pitch deck, launch graphics and a video made in the same project tell the same story without
 * the agent having to rediscover the look from the code each time.
 */
import type { FileMap } from "./tools.js";

export const BRAND_FILE = "src/brand/brand.json";
const LOGO_FILES = { logo: "src/brand/logo.svg", "logo-dark": "src/brand/logo-dark.svg", icon: "src/brand/icon.svg" } as const;
const MAX_BRAND_BYTES = 6_000;
const MAX_LOGO_BYTES = 60_000;

export interface BrandKit {
  name: string;
  tagline?: string;
  /** Who it's for and how it sounds, e.g. "warm, unhurried, a little playful". */
  voice?: string;
  audience?: string;
  /** Named colours, e.g. { primary: "#3B2416", accent: "#E8A33D", background: "#FBF6EF", text: "#1F140C" }. */
  colors: Record<string, string>;
  fonts?: { display?: string; body?: string; /** A fonts.googleapis.com stylesheet URL for both. */ import?: string };
  /** Photo and illustration style, e.g. "warm daylight, close-up textures, film grain". */
  imagery?: string;
  /** Anything else that must stay consistent (corner radius, motifs, the one-line story). */
  notes?: string;
}

const HEX = /^#[0-9a-f]{3,8}$/i;
const GOOGLE_FONTS = /^https:\/\/fonts\.googleapis\.com\/css2?\?[\w=&:;@,.%+-]+$/;
const str = (v: unknown, max: number) => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : undefined);

/** The project's brand kit, or null when there is none (or it isn't valid JSON). */
export function readBrand(files: Readonly<FileMap>): BrandKit | null {
  const raw = files[BRAND_FILE];
  if (!raw || raw.length > MAX_BRAND_BYTES) return null;
  try {
    const j = JSON.parse(raw) as Record<string, unknown>;
    const name = str(j.name, 80);
    if (!name) return null;
    const colors = Object.fromEntries(
      Object.entries((j.colors as Record<string, unknown>) ?? {})
        .filter(([k, v]) => /^[\w-]{1,30}$/.test(k) && typeof v === "string" && HEX.test(v))
        .slice(0, 10),
    ) as Record<string, string>;
    const f = (j.fonts as Record<string, unknown>) ?? {};
    const fontImport = str(f.import, 400);
    return {
      name,
      tagline: str(j.tagline, 160),
      voice: str(j.voice, 300),
      audience: str(j.audience, 300),
      colors,
      fonts: { display: str(f.display, 60), body: str(f.body, 60), import: fontImport && GOOGLE_FONTS.test(fontImport) ? fontImport : undefined },
      imagery: str(j.imagery, 300),
      notes: str(j.notes, 600),
    };
  } catch {
    return null;
  }
}

/** The brand kit as a short block for the agent's task message. */
export function brandBlock(kit: BrandKit, files: Readonly<FileMap>): string {
  const lines = [
    `Name: ${kit.name}${kit.tagline ? ` (${kit.tagline})` : ""}`,
    kit.voice && `Voice: ${kit.voice}`,
    kit.audience && `Audience: ${kit.audience}`,
    Object.keys(kit.colors).length && `Colours: ${Object.entries(kit.colors).map(([k, v]) => `${k} ${v}`).join(", ")}`,
    (kit.fonts?.display || kit.fonts?.body) && `Fonts: ${[kit.fonts?.display && `display ${kit.fonts.display}`, kit.fonts?.body && `body ${kit.fonts.body}`].filter(Boolean).join(", ")}`,
    kit.imagery && `Imagery: ${kit.imagery}`,
    kit.notes && `Notes: ${kit.notes}`,
    Object.values(LOGO_FILES).some((p) => files[p]) && `Logo files: ${Object.values(LOGO_FILES).filter((p) => files[p]).join(", ")}`,
  ].filter(Boolean);
  return `[Brand kit (${BRAND_FILE}): everything you make in this project (the website, a deck, graphics, a video) uses this brand, unless the latest message changes it. Then update the file too.]\n${lines.join("\n")}\n[End of brand kit]`;
}

/** Adds create_logo's palette and font to the brand kit (creating it if needed). Returns the new file. */
export function brandWithLogo(files: Readonly<FileMap>, brand: string, palette: { name: string; hex: string }[] | undefined, fontSuggestion: string | undefined): string {
  let base: Record<string, unknown> = {};
  try {
    base = files[BRAND_FILE] ? (JSON.parse(files[BRAND_FILE]!) as Record<string, unknown>) : {};
  } catch {
    base = {};
  }
  const colors = { ...((base.colors as Record<string, string>) ?? {}) };
  for (const p of palette ?? []) {
    const key = p.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 30) || "colour";
    if (HEX.test(p.hex) && !colors[key]) colors[key] = p.hex;
  }
  const fonts = { ...((base.fonts as Record<string, string>) ?? {}) };
  // The logo designer answers in prose ("Cormorant Garamond - its high-contrast serifs…"): keep the name.
  const fontName = fontSuggestion?.split(/\s[—–-]\s|[,;:(]|\s(?:or|and|with|for|paired)\s/i)[0]?.trim().replace(/["'.]+$/g, "");
  if (fontName && fontName.length <= 40 && !fonts.display) fonts.display = fontName;
  return `${JSON.stringify({ ...base, name: base.name ?? brand, colors, fonts, logo: LOGO_FILES }, null, 2)}\n`;
}

/**
 * For create_graphic: the brand's fonts and colours as CSS (custom properties --brand-<name>,
 * --font-display, --font-body), so a design matches the site without retyping them.
 */
export function brandCss(kit: BrandKit | null): string {
  if (!kit) return "";
  const vars = [
    ...Object.entries(kit.colors).map(([k, v]) => `--brand-${k}:${v}`),
    kit.fonts?.display && `--font-display:${JSON.stringify(kit.fonts.display)},Georgia,serif`,
    kit.fonts?.body && `--font-body:${JSON.stringify(kit.fonts.body)},system-ui,sans-serif`,
  ].filter(Boolean);
  return `${kit.fonts?.import ? `@import url("${kit.fonts.import}");\n` : ""}${vars.length ? `.codaq-graphic{${vars.join(";")}}\n` : ""}`;
}

/**
 * Designs render on their own (not inside the app), so they can't load src/brand/*.svg by path.
 * `src="brand:logo"`, `brand:logo-dark` and `brand:icon` (in HTML or CSS url()) become the
 * project's own logo files, inlined.
 */
export function inlineBrandAssets(text: string, files: Readonly<FileMap>): string {
  return text.replace(/brand:(logo-dark|logo|icon)\b/g, (m, key: keyof typeof LOGO_FILES) => {
    const svg = files[LOGO_FILES[key]];
    if (!svg || svg.length > MAX_LOGO_BYTES || /<script\b|\son\w+\s*=|javascript:/i.test(svg)) return m;
    return `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`;
  });
}

/**
 * A brand kit read from the site itself, for projects without one (older projects, or a build where
 * the agent didn't write it): the page title's brand name, the Tailwind theme's colours and fonts,
 * and the Google Fonts link. Null when the site has too little to go on.
 */
export function deriveBrand(files: Readonly<FileMap>): BrandKit | null {
  const html = files["index.html"] ?? "";
  const title = /<title>([^<]{2,120})<\/title>/i.exec(html)?.[1]?.trim() ?? "";
  const name = title.split(/\s+[—–|·:-]\s+/)[0]?.trim().slice(0, 60) ?? "";
  if (!name) return null;
  const tw = files["tailwind.config.js"] ?? files["tailwind.config.ts"] ?? files["tailwind.config.cjs"] ?? "";
  const colors: Record<string, string> = {};
  // Top-level named colours ("cream: '#fdf6ec'") and, for scales, the shades a brand usually uses.
  const block = /colors\s*:\s*\{([\s\S]*?)\n\s{6}\}/.exec(tw)?.[1] ?? /colors\s*:\s*\{([\s\S]*)\}\s*,?\s*\n\s*\w+\s*:/.exec(tw)?.[1] ?? "";
  for (const m of block.matchAll(/["']?([a-z][\w-]{0,29})["']?\s*:\s*["'](#[0-9a-f]{3,8})["']/gi)) if (!/^\d/.test(m[1]!) && Object.keys(colors).length < 8) colors[m[1]!.toLowerCase()] = m[2]!;
  for (const m of block.matchAll(/["']?([a-z][\w-]{0,29})["']?\s*:\s*\{([^}]*)\}/gi)) {
    for (const shade of ["500", "700", "900"]) {
      const hex = new RegExp(`["']?${shade}["']?\\s*:\\s*["'](#[0-9a-f]{3,8})["']`, "i").exec(m[2]!)?.[1];
      if (hex && Object.keys(colors).length < 8) colors[`${m[1]!.toLowerCase()}-${shade}`] = hex;
    }
  }
  const font = (key: string) => new RegExp(`${key}\\s*:\\s*\\[\\s*["']([^"']{2,40})["']`, "i").exec(tw)?.[1];
  const link = /href="(https:\/\/fonts\.googleapis\.com\/css2?\?[^"]+)"/i.exec(html)?.[1]?.replace(/&amp;/g, "&");
  const families = link ? [...link.matchAll(/family=([^:&]+)/g)].map((m) => decodeURIComponent(m[1]!.replace(/\+/g, " "))) : [];
  const display = font("display") ?? font("serif") ?? font("heading") ?? families[0];
  const body = font("body") ?? font("sans") ?? families[1];
  if (Object.keys(colors).length < 2 && !display) return null;
  return { name, tagline: title.includes(name) ? title.slice(name.length).replace(/^\s*[—–|·:-]\s*/, "").slice(0, 160) || undefined : undefined, colors, fonts: { display, body, import: link && GOOGLE_FONTS.test(link) ? link : undefined } };
}

/** The brand kit as the file the agent would write. */
export function brandFile(kit: BrandKit): string {
  return `${JSON.stringify({ ...kit, notes: kit.notes ?? "Read from the website's theme. Edit to change the brand everywhere." }, null, 2)}\n`;
}

/**
 * Logo / brand kit (capability "logoKit"). Image models garble lettering ("GKNACE"), so logos are
 * vector: Claude writes the SVG, the platform renders it in a real browser (light + dark, favicon
 * sizes), a vision model inspects the render for the failures we saw in testing (gaps inside the
 * wordmark, stray shapes, illegible small sizes, invisible dark variant), and one repair round
 * fixes what it finds. The best-scoring round is kept.
 */
import { ConverseCommand, type ContentBlock, type ConverseCommandOutput } from "@aws-sdk/client-bedrock-runtime";
import { computeCharge, getModel, type MarkupRate } from "@codaq/core";
import { converse as callModel } from "../llm/converse.js";

export const LOGO_MODEL = "claude-sonnet-4-6" as const;
/** A kit passes at or above this score with no listed problems. */
export const LOGO_PASS_SCORE = 8;
const MAX_ROUNDS = 2;

export interface LogoBrief {
  brand: string;
  description: string;
  style?: string;
  colors?: string;
  tagline?: string;
}

export interface LogoKit {
  /** Horizontal logo (mark + wordmark) for light backgrounds. */
  logo: string;
  /** Same logo for dark backgrounds. */
  logoDark: string;
  /** Square mark alone (app icon / favicon), viewBox 0 0 64 64. */
  icon: string;
  palette: { name: string; hex: string }[];
  fontSuggestion: string;
  rationale: string;
  review: { score: number; problems: string[]; rounds: number };
  /** PNG (base64) of the final render sheet, for the user and for audits. */
  sheetPng?: string;
  usage: { calls: number; inputTokens: number; outputTokens: number; rawMicro: number; chargeMicro: number };
}

export interface LogoDeps {
  /** Renders a React App.jsx and returns a base64 PNG screenshot (the browser-check Lambda). */
  render: (appJsx: string) => Promise<string | undefined>;
  converse?: (input: ConstructorParameters<typeof ConverseCommand>[0]) => Promise<ConverseCommandOutput>;
  rate?: MarkupRate;
}

const DESIGN_PROMPT = `You are a senior brand identity designer. Design a professional logo as hand-written SVG.
Rules:
- Three SVGs: "logo" (horizontal lockup: mark + wordmark, for LIGHT backgrounds), "logoDark" (same lockup recoloured for DARK backgrounds), "icon" (the mark alone, square, viewBox="0 0 64 64", must read clearly at 16px).
- Wordmark: ONE <text> element per line containing the whole brand name exactly as given (never split letters into separate elements, never add spaces). Use font-family with a robust stack, e.g. "Inter, 'Helvetica Neue', Arial, sans-serif" or "Georgia, 'Times New Roman', serif", and font-weight/letter-spacing for character. Leave enough width in the viewBox so no glyph is clipped.
- The mark: simple, geometric, memorable, meaningful for this business (an abstract symbol or a monogram). 2–3 colours max. No gradients unless subtle; no tiny details; no filters, no images, no <foreignObject>, no scripts, no external references.
- Every shape must be intentional: no stray boxes, unused rects or background rectangles (backgrounds must be transparent).
- Set width/height and a tight viewBox on each SVG.
- Never put a tagline or any second line of small text inside the lockup: it becomes illegible in a navigation bar. Mark + brand name only.
Reply with ONLY this JSON:
{"logo":"<svg…>","logoDark":"<svg…>","icon":"<svg…>","palette":[{"name":"Primary","hex":"#……"}],"fontSuggestion":"web font that pairs with the wordmark","rationale":"one or two sentences"}`;

const REVIEW_PROMPT = `You are a strict brand designer checking a logo render sheet. The sheet shows: the logo on white, the dark variant on near-black, and the icon at 128, 64, 32 and 16 px on white and dark.
Check: the brand name is spelled exactly as given with no gaps or overlaps between letters and nothing clipped; no stray or unintended shapes/boxes; the dark variant is clearly visible on dark; the icon is recognisable at 32px and still a clean shape at 16px; mark and wordmark are balanced and aligned; it looks professional and fits the business (not clip-art).
Score 1-10 and list concrete fixable problems (max 5, each one sentence naming WHAT and WHERE). If it is genuinely good, return no problems.
Reply with ONLY JSON: {"score":n,"problems":["..."]}`;

/** Removes anything executable or external from model-written SVG. Returns null if it isn't an SVG. */
export function sanitizeSvg(svg: string): string | null {
  let s = String(svg ?? "").trim();
  const start = s.indexOf("<svg");
  const end = s.lastIndexOf("</svg>");
  if (start < 0 || end < start) return null;
  s = s.slice(start, end + 6);
  s = s
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<foreignObject[\s\S]*?<\/foreignObject>/gi, "")
    .replace(/<(image|use|iframe|object|embed)\b[^>]*\/?>/gi, "")
    .replace(/\son[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, "")
    .replace(/\s(xlink:)?href\s*=\s*("(?!#)[^"]*"|'(?!#)[^']*')/gi, "")
    .replace(/url\(\s*['"]?(?!#)[^)]*\)/gi, "none")
    .replace(/@import[^;]*;/gi, "");
  if (!/xmlns=/.test(s)) s = s.replace("<svg", '<svg xmlns="http://www.w3.org/2000/svg"');
  return s.length > 60_000 ? null : s;
}

/** The render sheet the reviewer and the user see. */
export function sheetApp(kit: { logo: string; logoDark: string; icon: string }): string {
  const j = JSON.stringify;
  return `const LOGO = ${j(kit.logo)};
const DARK = ${j(kit.logoDark)};
const ICON = ${j(kit.icon)};
const Svg = ({ svg, w }) => <div style={{ width: w, lineHeight: 0 }} dangerouslySetInnerHTML={{ __html: svg.replace(/<svg([^>]*?)\\swidth="[^"]*"/, "<svg$1").replace(/<svg([^>]*?)\\sheight="[^"]*"/, "<svg$1").replace("<svg", '<svg width="100%" height="auto" preserveAspectRatio="xMinYMid meet"') }} />;
const Icons = ({ bg }) => (
  <div style={{ display: "flex", gap: 28, alignItems: "flex-end", background: bg, padding: 24 }}>
    {[128, 64, 32, 16].map((s) => <div key={s} style={{ width: s, height: s, lineHeight: 0 }} dangerouslySetInnerHTML={{ __html: ICON.replace("<svg", '<svg width="' + s + '" height="' + s + '"') }} />)}
  </div>
);
export default function App() {
  return (
    <div style={{ fontFamily: "sans-serif", background: "#e9e9ee", padding: 20, display: "grid", gap: 16 }}>
      <div style={{ background: "#ffffff", padding: 32 }}><Svg svg={LOGO} w={520} /></div>
      <div style={{ background: "#0b0b0e", padding: 32 }}><Svg svg={DARK} w={520} /></div>
      <div style={{ display: "flex", gap: 16 }}><Icons bg="#ffffff" /><Icons bg="#0b0b0e" /></div>
    </div>
  );
}
`;
}

function json<T>(text: string): T | null {
  const m = text.match(/\{[\s\S]*\}/);
  if (!m) return null;
  try {
    return JSON.parse(m[0]) as T;
  } catch {
    return null;
  }
}

export async function createLogoKit(brief: LogoBrief, deps: LogoDeps): Promise<LogoKit> {
  const model = getModel(LOGO_MODEL);
  const call = deps.converse ?? ((input) => callModel(input!, { purpose: "logo" }));
  const usage = { calls: 0, inputTokens: 0, outputTokens: 0, rawMicro: 0, chargeMicro: 0 };
  const meter = (res: ConverseCommandOutput) => {
    const u = { inputTokens: res.usage?.inputTokens ?? 0, outputTokens: res.usage?.outputTokens ?? 0 };
    const c = computeCharge(u, model.pricing, deps.rate);
    usage.calls++;
    usage.inputTokens += u.inputTokens;
    usage.outputTokens += u.outputTokens;
    usage.rawMicro += c.rawCostMicro;
    usage.chargeMicro += c.userChargeMicro;
  };
  const text = (res: ConverseCommandOutput) => (res.output?.message?.content ?? []).map((b) => ("text" in b ? b.text : "")).join("");

  const briefText = [
    `Brand name (exact spelling): ${brief.brand}`,
    `Business: ${brief.description}`,
    brief.tagline ? `Tagline (context only — do NOT draw it in the logo): ${brief.tagline}` : "",
    brief.style ? `Style: ${brief.style}` : "",
    brief.colors ? `Colours: ${brief.colors}` : "",
  ].filter(Boolean).join("\n");

  type Draft = { logo: string; logoDark: string; icon: string; palette?: { name: string; hex: string }[]; fontSuggestion?: string; rationale?: string };
  let best: (Draft & { score: number; problems: string[]; sheet?: string }) | null = null;
  let feedback = "";
  let rounds = 0;
  for (let round = 0; round < MAX_ROUNDS; round++) {
    rounds++;
    const res = await call({
      modelId: model.bedrockModelId,
      system: [{ text: DESIGN_PROMPT }],
      messages: [{ role: "user", content: [{ text: briefText + feedback }] }],
      inferenceConfig: { maxTokens: 6000, temperature: round === 0 ? 0.7 : 0.4 },
    });
    meter(res);
    const raw = json<Draft>(text(res));
    const draft = raw && { ...raw, logo: sanitizeSvg(raw.logo), logoDark: sanitizeSvg(raw.logoDark), icon: sanitizeSvg(raw.icon) };
    if (!draft?.logo || !draft.logoDark || !draft.icon) {
      feedback = "\n\nYour previous reply was not valid JSON with three complete <svg> documents. Reply with ONLY the JSON.";
      continue;
    }
    const kit = draft as Draft;
    const sheet = await deps.render(sheetApp(kit)).catch(() => undefined);
    let score = 6;
    let problems: string[] = [];
    if (sheet) {
      const rv = await call({
        modelId: model.bedrockModelId,
        system: [{ text: REVIEW_PROMPT }],
        messages: [{ role: "user", content: [{ text: `Brand name: ${brief.brand}\nBusiness: ${brief.description}` }, { image: { format: "png", source: { bytes: Buffer.from(sheet, "base64") } } } as ContentBlock, { text: "Return the JSON." }] }],
        inferenceConfig: { maxTokens: 500, temperature: 0 },
      });
      meter(rv);
      const r = json<{ score: number; problems: string[] }>(text(rv));
      score = Math.max(1, Math.min(10, Number(r?.score) || 6));
      problems = (r?.problems ?? []).map(String).filter(Boolean).slice(0, 5);
    }
    if (!best || score > best.score) best = { ...kit, score, problems, sheet };
    if (score >= LOGO_PASS_SCORE && problems.length === 0) break;
    feedback = `\n\nA reviewer inspected the render of your previous version (score ${score}/10) and found:\n${problems.map((p) => `- ${p}`).join("\n") || "- not good enough yet"}\nPrevious "logo" SVG:\n${kit.logo}\nPrevious "icon" SVG:\n${kit.icon}\nFix every problem; keep what works.`;
  }
  if (!best) throw new Error("The logo designer didn't return a usable SVG. Try again with a shorter brief.");
  return {
    logo: best.logo,
    logoDark: best.logoDark,
    icon: best.icon,
    palette: (best.palette ?? []).filter((p) => /^#[0-9a-f]{3,8}$/i.test(String(p.hex))).slice(0, 6),
    fontSuggestion: String(best.fontSuggestion ?? "").slice(0, 120),
    rationale: String(best.rationale ?? "").slice(0, 400),
    review: { score: best.score, problems: best.problems, rounds },
    sheetPng: best.sheet,
    usage,
  };
}

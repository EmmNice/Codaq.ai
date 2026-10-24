/**
 * Visual design review: a vision model looks at real screenshots of the built app (desktop + mobile)
 * and judges it against the user's request — the check that "it renders" can't make.
 *
 * Runs only after the automated checks (build, runtime errors, broken images, overflow) pass, on a
 * cheap vision-capable model, so it adds roughly a cent per build. Its findings feed the agent's
 * bounded repair loop like any other failed check. The review is advisory-strict: it fails a build
 * only for meaningful problems (generic/template look, missing requested content, broken layout,
 * unreadable contrast, placeholder content), never for taste.
 */
import { ConverseCommand, type ContentBlock } from "@aws-sdk/client-bedrock-runtime";
import { computeCharge, getModel, type MarkupRate } from "@codaq/core";
import { bedrock } from "../lib/bedrock.js";

/**
 * Sonnet, not Haiku: in the quality eval Haiku scored builds 8.6–9.0 that an independent judge scored
 * 7.0–7.8, so it never triggered a repair. Sonnet costs ~1.5¢ per review (a few % of a build).
 */
export const REVIEW_MODEL = "claude-sonnet-4-6" as const;
/** A build passes the design review at or above this overall score (1-10). */
export const REVIEW_PASS_SCORE = 7.5;

export interface DesignReview {
  scores: { visualQuality: number; requirements: number; responsive: number; consistency: number; content: number };
  overall: number;
  passed: boolean;
  /** Concrete, fixable problems (empty when passed). */
  problems: string[];
  summary: string;
  usage: { inputTokens: number; outputTokens: number; chargeMicro: number; rawMicro: number };
}

const PROMPT = `You are a demanding senior product designer reviewing a web app an AI just built.
You get the user's request, the text of the page, and screenshots of the running app: DESKTOP (1280px, top, and on long pages the middle and the bottom) and MOBILE (390px).
Judge what you SEE, not what the code might do. Score each 1-10:
- visualQuality: looks like a professional, funded product (hierarchy, spacing, typography, polish) — not a generic template or tutorial
- requirements: shows what the user asked for (business, sections, features, content)
- responsive: the mobile screenshot is a deliberate mobile layout (no clipped/overlapping/tiny content)
- consistency: one coherent visual identity (palette, type, radii, components) suited to this business
- content: real, specific content and imagery; no lorem ipsum, empty grey boxes, broken images or placeholder text
Check especially (these are the common failures):
- Does each photo match what it's labelled as? (a product called "Silk Midi Dress" must show a dress, not a hoodie)
- Do photos fit the brand's positioning (luxury vs streetwear vs corporate)?
- Is another company's logo visible on a product/photo (Nike swoosh, Gucci, Ray-Ban…)? That breaks the customer's brand.
- Is the page generic (centered hero + 3 cards + footer) where the business needs something specific?
- Is the logo / brand name in the header and footer clearly legible against what is behind it (e.g. a dark logo over a dark hero photo is a failure)?
- Requested features: go through every feature, section and page the user asked for. Each must be visible in a screenshot, present in the page text, or reachable from a visible button or menu item. Name any that are missing (e.g. "the transaction filters the user asked for are not on the page").
- Shop and listing pages: products must show their price on the card.
- Primary calls to action (Book, Reserve, Request a demo, Add to cart) must be clearly visible near the top, not hidden behind other elements.
Only list problems that a developer can fix and that matter to a real customer (max 6, each one sentence,
concrete: say WHERE and WHAT). Do not nitpick taste. If it is genuinely good, return no problems.
Reply with ONLY this JSON:
{"visualQuality":n,"requirements":n,"responsive":n,"consistency":n,"content":n,"problems":["..."],"summary":"one sentence"}`;

function parse(text: string): Omit<DesignReview, "overall" | "passed" | "usage"> | null {
  const json = text.match(/\{[\s\S]*\}/)?.[0];
  if (!json) return null;
  try {
    const j = JSON.parse(json) as Record<string, unknown>;
    const n = (k: string) => Math.max(1, Math.min(10, Math.round(Number(j[k]) || 1)));
    return {
      scores: { visualQuality: n("visualQuality"), requirements: n("requirements"), responsive: n("responsive"), consistency: n("consistency"), content: n("content") },
      problems: (Array.isArray(j.problems) ? j.problems : []).map(String).filter(Boolean).slice(0, 6),
      summary: String(j.summary ?? "").slice(0, 300),
    };
  } catch {
    return null;
  }
}

/** Weighted overall score: how it looks and whether it's what was asked for matter most. */
export function overallScore(s: DesignReview["scores"]): number {
  return Math.round(((s.visualQuality * 3 + s.requirements * 3 + s.responsive * 2 + s.consistency * 1 + s.content * 1) / 10) * 10) / 10;
}

export async function reviewDesign(input: { request: string; desktopPng: string; mobilePng: string; midPng?: string; endPng?: string; pageText?: string; rate?: MarkupRate }): Promise<DesignReview | null> {
  const model = getModel(REVIEW_MODEL);
  const img = (b64: string): ContentBlock => ({ image: { format: "png", source: { bytes: Buffer.from(b64, "base64") } } }) as ContentBlock;
  const res = await bedrock.send(
    new ConverseCommand({
      modelId: model.bedrockModelId,
      system: [{ text: PROMPT }],
      messages: [
        {
          role: "user",
          content: [
            { text: `User's request:\n${input.request.slice(0, 3000)}\n\nDESKTOP screenshot (top of page):` },
            img(input.desktopPng),
            ...(input.midPng ? [{ text: "DESKTOP screenshot (scrolled to the middle of the page):" } as ContentBlock, img(input.midPng)] : []),
            ...(input.endPng ? [{ text: "DESKTOP screenshot (bottom of the page):" } as ContentBlock, img(input.endPng)] : []),
            ...(input.pageText ? [{ text: `Text on the page (home route, including parts not in the screenshots):\n${input.pageText.slice(0, 3000)}` } as ContentBlock] : []),
            { text: "MOBILE screenshot:" },
            img(input.mobilePng),
            { text: "Return the JSON review." },
          ],
        },
      ],
      inferenceConfig: { maxTokens: 700, temperature: 0 },
    }),
  );
  const text = (res.output?.message?.content ?? []).map((b) => ("text" in b ? b.text : "")).join("");
  const parsed = parse(text);
  if (!parsed) return null;
  const usage = { inputTokens: res.usage?.inputTokens ?? 0, outputTokens: res.usage?.outputTokens ?? 0 };
  const charge = computeCharge(usage, model.pricing, input.rate);
  const overall = overallScore(parsed.scores);
  const passed = overall >= REVIEW_PASS_SCORE && parsed.scores.requirements >= 7 && parsed.scores.responsive >= 6 && parsed.scores.content >= 6;
  return { ...parsed, overall, passed, problems: passed ? [] : parsed.problems, usage: { ...usage, chargeMicro: charge.userChargeMicro, rawMicro: charge.rawCostMicro } };
}

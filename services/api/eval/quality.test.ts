/**
 * Codaq build-QUALITY evaluation across genuinely different project categories.
 *
 *   STACK=CodaqDev QUALITY_ONLY=saas,fashion npx vitest --run eval/quality.test.ts --config eval/vitest.config.ts
 *
 * For each brief, in a NEW project (independent chat): build with the real pipeline, then
 *  - capture screenshots (desktop top, desktop mid-page, mobile) in the same headless browser as the preview,
 *  - measure image loading, overflow, rendered text vs required content, page length,
 *  - grade the screenshots with an INDEPENDENT vision judge (Sonnet — not the builder's own Haiku review),
 *  - for full-stack briefs, run the backend in a real container and call it,
 *  - record the build's model usage and cost per model/task from its generation record.
 * Results: eval/results/quality/<case>.json + screenshots in .kiro/artifacts/screenshots/quality/.
 * `quality-report.test.ts` aggregates them (scores, originality matrix, cost by model).
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { BedrockRuntimeClient, ConverseCommand, type ContentBlock } from "@aws-sdk/client-bedrock-runtime";
import { InvokeCommand, LambdaClient } from "@aws-sdk/client-lambda";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, QueryCommand } from "@aws-sdk/lib-dynamodb";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Harness } from "./harness.js";

const STACK = process.env.STACK ?? "CodaqDev";
const ONLY = process.env.QUALITY_ONLY?.split(",").map((s) => s.trim());
/** "before" = baseline pipeline, "after" = current pipeline. Kept apart so they can be compared. */
const TAG = process.env.QUALITY_TAG ?? "after";
const RESULTS = new URL(`./results/quality/${TAG}/`, import.meta.url).pathname;
const SHOTS = `/projects/sandbox/.kiro/artifacts/screenshots/quality/${TAG}`;
const BROWSER_FN = STACK === "CodaqProd" ? "codaq-prod-browser-check" : "codaq-dev-browser-check";
const JUDGE_MODEL = "us.anthropic.claude-sonnet-4-6";

export interface QualityCase {
  id: string;
  category: "saas" | "ecommerce" | "fintech" | "services" | "content" | "fullstack";
  prompt: string;
  /** Words that must be visible on the rendered page (case-insensitive; any of each group). */
  mustShow: string[][];
  model?: string;
  backendPath?: string;
}

export const QUALITY_CASES: QualityCase[] = [
  {
    id: "saas",
    category: "saas",
    prompt: "Build a marketing website for Northwind, an enterprise workflow-automation SaaS for operations teams. Include a hero, product features, customer logos, pricing tiers and a demo request form.",
    mustShow: [["northwind"], ["pricing", "plan"], ["demo"]],
  },
  {
    id: "fashion",
    category: "ecommerce",
    prompt: "Build an online store for Maison Ama, a luxury womenswear label. Show the new-season collection, a product grid with prices, a product detail view and a shopping cart.",
    mustShow: [["maison ama", "maison"], ["$", "€", "£"], ["cart", "bag"]],
  },
  {
    id: "fashion-streetwear",
    category: "ecommerce",
    prompt: "Build an online store for Rove, a streetwear and sneaker brand for young skaters. Show drops, a product grid with prices, a product detail view and a shopping cart.",
    mustShow: [["rove"], ["$", "€", "£"], ["cart", "bag"]],
  },
  {
    id: "fintech",
    category: "fintech",
    prompt: "Build a fintech dashboard for Ledgerly, a business-banking startup: account balances, cash-flow charts, recent transactions with filters, and a cards page.",
    mustShow: [["ledgerly"], ["balance"], ["transaction"]],
  },
  {
    id: "services",
    category: "services",
    prompt: "Build a website for Hartwell & Co., a corporate law firm in London: practice areas, attorneys, notable case results, and a consultation booking form.",
    mustShow: [["hartwell"], ["practice"], ["consultation", "book"]],
  },
  {
    id: "content",
    category: "content",
    prompt: "Build an online magazine called The Long Read covering technology and culture: a featured story, category sections, an article grid and a readable article page.",
    mustShow: [["long read"], ["technology", "tech"], ["culture"]],
  },
  {
    id: "fullstack",
    category: "fullstack",
    prompt:
      "Build a full-stack team task manager called Taskforge: user sign-up and login with JWT, a Node.js Express API in server/ with SQLite persistence for projects and tasks, a GET /api/health endpoint, and a React frontend to create, assign and complete tasks.",
    mustShow: [["taskforge"], ["task"], ["sign", "log in", "login"]],
    backendPath: "/api/health",
  },
  // Same brief, cheaper model: isolates what the model contributes vs the pipeline.
  {
    id: "fashion-sonnet",
    category: "ecommerce",
    prompt: "Build an online store for Maison Ama, a luxury womenswear label. Show the new-season collection, a product grid with prices, a product detail view and a shopping cart.",
    mustShow: [["maison ama", "maison"], ["$", "€", "£"], ["cart", "bag"]],
    model: "claude-sonnet-4-6",
  },
];

const JUDGE = `You are an independent senior product designer and QA lead grading an AI-built web app for a demanding client.
You get the client's brief and screenshots: DESKTOP top of page, DESKTOP mid-page, MOBILE.
Score 1-10 (10 = indistinguishable from a top agency's work; 5 = generic template; 1 = broken):
- visual: professional polish — hierarchy, spacing, typography, colour, imagery quality
- fit: how well the design suits THIS business and audience (industry-appropriate, not a one-size template)
- requirements: the requested sections/features are visibly present
- responsive: the mobile layout is deliberate and usable
- imagery: photos/illustrations are relevant to the business, load, and are well cropped (or intentionally replaced by strong graphics)
- distinctive: has its own identity rather than looking like a default/template layout
Then list the 3 biggest concrete weaknesses (empty array if none).
Reply ONLY with JSON: {"visual":n,"fit":n,"requirements":n,"responsive":n,"imagery":n,"distinctive":n,"weaknesses":["..."],"verdict":"one sentence"}`;

const lambda = new LambdaClient({});
const bedrock = new BedrockRuntimeClient({});
const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const h = new Harness(STACK);
const selected = QUALITY_CASES.filter((c) => !ONLY || ONLY.includes(c.id));

async function shoot(files: Record<string, string>, viewport: { width: number; height: number }, scrollTo?: number) {
  const res = await lambda.send(new InvokeCommand({ FunctionName: BROWSER_FN, Payload: Buffer.from(JSON.stringify({ files, viewport, screenshot: true, scrollTo, waitMs: 3000 })) }));
  return JSON.parse(Buffer.from(res.Payload ?? []).toString()) as {
    rendered: boolean; imageCount: number; brokenImages: string[]; horizontalOverflowPx: number; screenshot?: string; text: string; consoleErrors: string[]; pageErrors: string[]; pageHeight?: number;
  };
}

async function judge(prompt: string, shots: string[]) {
  const img = (b64: string): ContentBlock => ({ image: { format: "png", source: { bytes: Buffer.from(b64, "base64") } } }) as ContentBlock;
  const labels = ["DESKTOP top:", "DESKTOP mid-page:", "MOBILE:"];
  const res = await bedrock.send(
    new ConverseCommand({
      modelId: JUDGE_MODEL,
      system: [{ text: JUDGE }],
      messages: [{ role: "user", content: [{ text: `Brief: ${prompt}` }, ...shots.flatMap((s, i) => [{ text: labels[i]! } as ContentBlock, img(s)]), { text: "Return the JSON." }] }],
      inferenceConfig: { maxTokens: 800, temperature: 0 },
    }),
  );
  const text = (res.output?.message?.content ?? []).map((b) => ("text" in b ? b.text : "")).join("");
  const j = JSON.parse(text.match(/\{[\s\S]*\}/)![0]) as Record<string, any>;
  const keys = ["visual", "fit", "requirements", "responsive", "imagery", "distinctive"] as const;
  const scores = Object.fromEntries(keys.map((k) => [k, Math.max(1, Math.min(10, Number(j[k]) || 1))])) as Record<(typeof keys)[number], number>;
  const overall = Math.round((keys.reduce((s, k) => s + scores[k], 0) / keys.length) * 10) / 10;
  // Sonnet 4.6 on Bedrock: $3.30/M in, $16.50/M out (raw).
  const judgeRawUsd = ((res.usage?.inputTokens ?? 0) * 3.3 + (res.usage?.outputTokens ?? 0) * 16.5) / 1e6;
  return { scores, overall, weaknesses: (j.weaknesses ?? []).slice(0, 3), verdict: String(j.verdict ?? ""), judgeRawUsd };
}

async function generationRecord(projectId: string) {
  const r = await ddb.send(
    new QueryCommand({
      TableName: h.out.TableName,
      KeyConditionExpression: "PK = :pk AND begins_with(SK, :g)",
      ExpressionAttributeValues: { ":pk": `PROJECT#${projectId}`, ":g": "GEN#" },
      ScanIndexForward: false,
      Limit: 1,
    }),
  );
  return r.Items?.[0] as Record<string, any> | undefined;
}

beforeAll(async () => {
  mkdirSync(RESULTS, { recursive: true });
  mkdirSync(SHOTS, { recursive: true });
  await h.setup(150_000_000); // test credit
}, 50 * 60_000); // may wait for another live suite (eval/test-lock.ts)
afterAll(async () => h.teardown(), 120_000);

describe(`build quality (${STACK}, ${selected.length} cases)`, () => {
  for (const c of selected) {
    it(`${c.id}: ${c.category}`, async () => {
      const pid = await h.createProject(c.id);
      const r = await h.generate(pid, c.prompt, { model: c.model, timeoutMs: 1_000_000 });
      const gen = await generationRecord(pid);
      const { files } = await h.project(pid);
      const code = Object.values(files).join("\n");

      const desktop = await shoot(files, { width: 1280, height: 800 });
      const mid = await shoot(files, { width: 1280, height: 800 }, 0.5);
      const mobile = await shoot(files, { width: 390, height: 844 });
      for (const [name, s] of [["desktop", desktop], ["mid", mid], ["mobile", mobile]] as const) {
        if (s.screenshot) writeFileSync(`${SHOTS}/${c.id}-${name}.png`, Buffer.from(s.screenshot, "base64"));
      }

      const visible = desktop.text.toLowerCase();
      const missing = c.mustShow.filter((group) => !group.some((w) => visible.includes(w)));
      const judged = desktop.screenshot && mid.screenshot && mobile.screenshot ? await judge(c.prompt, [desktop.screenshot, mid.screenshot, mobile.screenshot]) : null;
      const backend = c.backendPath ? await h.runBackend(pid, c.backendPath) : null;

      const result = {
        id: c.id,
        category: c.category,
        prompt: c.prompt,
        requestedModel: c.model ?? "auto",
        model: gen?.model ?? r.model,
        complexity: gen?.complexity,
        ok: Boolean(r.done),
        error: r.error?.message,
        files: Object.keys(files).length,
        latencyS: Math.round(r.latencyMs / 1000),
        modelCalls: gen?.modelCalls,
        toolCalls: gen?.checks?.toolCalls,
        repairRounds: gen?.checks?.repairRounds,
        stopped: gen?.stopped ?? null,
        rawCostUsd: Number(gen?.rawCostMicro ?? 0) / 1e6,
        chargedUsd: Number(gen?.chargedMicro ?? 0) / 1e6,
        costBreakdown: gen?.costBreakdown ?? null,
        builderReview: gen?.designReview ?? null,
        rendered: desktop.rendered,
        images: desktop.imageCount,
        brokenImages: desktop.brokenImages.length + mobile.brokenImages.length,
        usesLibraryImages: /images\.unsplash\.com\/photo-/.test(code),
        usesRandomImages: /picsum\.photos|source\.unsplash|placehold|placeholder\.com/.test(code),
        overflowDesktopPx: desktop.horizontalOverflowPx,
        overflowMobilePx: mobile.horizontalOverflowPx,
        consoleErrors: desktop.consoleErrors.length + desktop.pageErrors.length,
        pageHeightPx: desktop.pageHeight ?? 0,
        missingContent: missing.map((g) => g.join("|")),
        backend: backend ? { ok: backend.ok, body: backend.body.slice(0, 200), error: backend.error } : null,
        judge: judged,
        // Class vocabulary for the originality comparison in the report.
        classes: [...new Set((code.match(/className="([^"]+)"/g) ?? []).flatMap((m) => m.slice(11, -1).split(/\s+/)))].slice(0, 4000),
        createdAt: new Date().toISOString(),
      };
      writeFileSync(`${RESULTS}/${c.id}.json`, JSON.stringify(result, null, 2));
      console.log("QUALITY " + JSON.stringify({ ...result, classes: result.classes.length, costBreakdown: undefined, prompt: undefined }));

      expect(result.ok, `build failed: ${result.error}`).toBe(true);
      expect(result.rendered).toBe(true);
    }, 1_150_000);
  }
});

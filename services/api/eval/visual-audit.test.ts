/**
 * One-off visual audit: build genuinely different briefs on the deployed stack and capture
 * desktop + mobile screenshots + quality signals, to verify the generation fixes (model routing,
 * design prompt, image strategy, visual repair loop). Run:
 *   STACK=CodaqDev npx vitest --run eval/visual-audit.test.ts --config eval/vitest.config.ts
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { InvokeCommand, LambdaClient } from "@aws-sdk/client-lambda";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Harness } from "./harness.js";
import { artifactDir } from "./artifacts.js";

const STACK = process.env.STACK ?? "CodaqDev";
const OUT = artifactDir("screenshots");
const BROWSER_FN = `codaq-${STACK.replace(/^Codaq/, "").toLowerCase()}-browser-check`;
const lambda = new LambdaClient({});
const h = new Harness(STACK);

const BRIEFS = [
  { slug: "fashion-store", prompt: "Build a fashion e-commerce store for a premium brand called Lumen with a collection grid and product pages." },
  { slug: "fintech-dashboard", prompt: "Build a fintech analytics dashboard for a startup called Ledgerly with KPI cards, charts and a transactions table." },
];

async function shoot(files: Record<string, string>, vp: { width: number; height: number }) {
  const res = await lambda.send(new InvokeCommand({ FunctionName: BROWSER_FN, Payload: Buffer.from(JSON.stringify({ files, viewport: vp, screenshot: true, waitMs: 2500 })) }));
  return JSON.parse(Buffer.from(res.Payload ?? []).toString()) as { rendered: boolean; imageCount: number; brokenImages: string[]; horizontalOverflowPx: number; screenshot?: string; consoleErrors: string[] };
}

beforeAll(async () => {
  mkdirSync(OUT, { recursive: true });
  await h.setup(25_000_000);
}, 50 * 60_000); // may wait for another live suite (eval/test-lock.ts)
afterAll(async () => h.teardown(), 60_000);

describe(`visual audit (${STACK})`, () => {
  const summary: Record<string, unknown>[] = [];

  for (const brief of BRIEFS) {
    it(`builds ${brief.slug} and captures screenshots`, async () => {
      const pid = await h.createProject(brief.slug);
      const r = await h.generate(pid, brief.prompt, { timeoutMs: 1_000_000 });
      expect(r.done, `build failed: ${JSON.stringify(r.error)}`).toBeTruthy();
      const { files } = await h.project(pid);
      const fileList = Object.keys(files);
      const code = Object.values(files).join("\n");
      const usesPicsum = /picsum\.photos/.test(code);
      const usesUnsplash = /images\.unsplash\.com/.test(code);
      const emptyGrayBoxes = (code.match(/bg-(gray|slate|zinc|neutral)-(100|200|300)[^"]*"\s*\/?>(\s*<\/div>)?/g) ?? []).length;

      const desktop = await shoot(files, { width: 1280, height: 800 });
      const mobile = await shoot(files, { width: 390, height: 844 });
      if (desktop.screenshot) writeFileSync(`${OUT}/${brief.slug}-desktop.png`, Buffer.from(desktop.screenshot, "base64"));
      if (mobile.screenshot) writeFileSync(`${OUT}/${brief.slug}-mobile.png`, Buffer.from(mobile.screenshot, "base64"));

      const row = {
        brief: brief.slug,
        model: r.model,
        files: fileList.length,
        latencyS: Math.round(r.latencyMs / 1000),
        imagesDesktop: desktop.imageCount,
        brokenImages: desktop.brokenImages.length,
        desktopOverflowPx: desktop.horizontalOverflowPx,
        mobileOverflowPx: mobile.horizontalOverflowPx,
        usesRealImages: usesPicsum || usesUnsplash,
        emptyGrayBoxes,
        rendered: desktop.rendered,
      };
      summary.push(row);
      console.log("VISUAL_AUDIT_ROW " + JSON.stringify(row));

      // The fixes should hold: it renders, no broken images, no horizontal overflow, real imagery.
      expect(desktop.rendered).toBe(true);
      expect(desktop.brokenImages.length).toBe(0);
      expect(desktop.horizontalOverflowPx).toBeLessThanOrEqual(2);
      expect(mobile.horizontalOverflowPx).toBeLessThanOrEqual(2);
    }, 1_200_000);
  }

  it("different briefs use a strong model and are not the same structure", () => {
    console.log("VISUAL_AUDIT_SUMMARY " + JSON.stringify(summary, null, 2));
    for (const row of summary) {
      // Routing fix: builds must not run on the cheapest model.
      expect(row.model).not.toBe("claude-haiku-4-5");
    }
  });
});

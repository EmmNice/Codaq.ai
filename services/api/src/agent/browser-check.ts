/// <reference lib="dom" />
/**
 * Browser check: renders a web project exactly as the editor's preview does (same builder,
 * same HTML) in headless Chromium, and reports what really happened in the browser:
 * runtime errors, console errors, failed network requests, whether anything rendered,
 * and the visible text. Runs as its own Lambda (x86_64, Chromium can't be bundled).
 *
 * Event:  { files: FileMap, viewport?: { width, height }, waitMs?, actions?: Action[] }
 * Result: BrowserReport
 */
import chromium from "@sparticuz/chromium";
import { buildApp, previewDocument, type FileMap } from "@codaq/core/preview";
import puppeteer, { type Page } from "puppeteer-core";

export type BrowserAction =
  | { type: "click"; selector: string }
  | { type: "fill"; selector: string; value: string }
  | { type: "press"; key: string }
  | { type: "wait"; ms: number };

export interface BrowserRequest {
  files: FileMap;
  viewport?: { width: number; height: number };
  waitMs?: number;
  actions?: BrowserAction[];
  /** Return a base64 PNG screenshot of the rendered page. */
  screenshot?: boolean;
  /** Scroll to this fraction of the page height (0-1) before the screenshot, to see mid-page sections. */
  scrollTo?: number;
}

export interface BrowserReport {
  ok: boolean;
  buildErrors: string[];
  pageErrors: string[];
  consoleErrors: string[];
  failedRequests: string[];
  rendered: boolean;
  text: string;
  actionErrors: string[];
  horizontalOverflowPx: number;
  /** Visual-quality signals for the repair loop. */
  imageCount: number;
  brokenImages: string[];
  /** base64 PNG, only when requested. */
  screenshot?: string;
  /** Total page height in px (how much content there is). */
  pageHeight?: number;
  durationMs: number;
}

const MAX = 20;

export async function checkInBrowser(req: BrowserRequest): Promise<BrowserReport> {
  const started = Date.now();
  const build = buildApp(req.files, "preview");
  const buildErrors = build.errors.map((e) => `${e.file}: ${e.message}`);
  const empty = { pageErrors: [], consoleErrors: [], failedRequests: [], rendered: false, text: "", actionErrors: [], horizontalOverflowPx: 0, imageCount: 0, brokenImages: [] };
  if (buildErrors.length || !build.entry) {
    return { ok: false, buildErrors: buildErrors.length ? buildErrors : ["No web entry point (src/main.jsx or src/App.jsx) found."], ...empty, durationMs: Date.now() - started };
  }

  const browser = await puppeteer.launch({
    args: process.env.CHROMIUM_PATH ? ["--no-sandbox"] : [...chromium.args, "--disable-dev-shm-usage"],
    defaultViewport: req.viewport ?? { width: 1280, height: 800 },
    // Local runs (tests) can point at an installed Chromium; Lambda uses the bundled one.
    executablePath: process.env.CHROMIUM_PATH ?? (await chromium.executablePath()),
    headless: true,
  });
  const pageErrors: string[] = [];
  const consoleErrors: string[] = [];
  const failedRequests: string[] = [];
  const actionErrors: string[] = [];
  try {
    const page: Page = await browser.newPage();
    page.on("pageerror", (e) => pageErrors.length < MAX && pageErrors.push(`${(e as Error).message ?? e}`.slice(0, 600)));
    page.on("console", (m) => {
      if (m.type() === "error" && consoleErrors.length < MAX) consoleErrors.push(m.text().slice(0, 600));
    });
    page.on("requestfailed", (r) => failedRequests.length < MAX && failedRequests.push(`${r.failure()?.errorText ?? "failed"} ${r.url().slice(0, 200)}`));
    page.on("response", (r) => {
      if (r.status() >= 400 && failedRequests.length < MAX) failedRequests.push(`HTTP ${r.status()} ${r.url().slice(0, 200)}`);
    });

    await page.setContent(previewDocument(build, { reportErrors: false }), { waitUntil: "load", timeout: 45_000 }).catch((e) => {
      pageErrors.push(`Page did not finish loading: ${(e as Error).message}`);
    });
    // Packages load from the CDN after "load"; wait until the network goes quiet.
    await page.waitForNetworkIdle({ idleTime: 600, timeout: 30_000 }).catch(() => undefined);
    await new Promise((r) => setTimeout(r, Math.min(req.waitMs ?? 1500, 10_000)));

    for (const a of (req.actions ?? []).slice(0, 20)) {
      try {
        if (a.type === "click") await page.click(a.selector, { timeout: 5000 } as never);
        else if (a.type === "fill") await page.type(a.selector, a.value);
        else if (a.type === "press") await page.keyboard.press(a.key as never);
        else await new Promise((r) => setTimeout(r, Math.min(a.ms, 5000)));
        await new Promise((r) => setTimeout(r, 300));
      } catch (e) {
        actionErrors.push(`${a.type} ${"selector" in a ? a.selector : ""}: ${(e as Error).message}`.slice(0, 300));
      }
    }

    const state = await page.evaluate(() => {
      const root = document.getElementById("root");
      const errorPanel = document.getElementById("__codaq_error");
      // An <img> that finished loading with naturalWidth 0 failed (the "grey box" symptom).
      const imgs = Array.from(document.images);
      const broken = imgs.filter((i) => i.complete && i.naturalWidth === 0).map((i) => (i.currentSrc || i.getAttribute("src") || i.alt || "image").slice(0, 160));
      return {
        rendered: Boolean(root && root.children.length > 0 && (root.textContent ?? "").trim().length + root.querySelectorAll("img,svg,canvas,input,button").length > 0),
        text: (document.body.innerText ?? "").slice(0, 3000),
        overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        imageCount: imgs.length,
        brokenImages: broken.slice(0, 10),
        errorPanel: errorPanel && getComputedStyle(errorPanel).display !== "none" ? (errorPanel.querySelector("pre")?.textContent ?? "").slice(0, 600) : null,
      };
    });
    if (state.errorPanel) pageErrors.push(state.errorPanel);
    if (req.screenshot && req.scrollTo) {
      const f = Math.min(Math.max(req.scrollTo, 0), 1);
      await page.evaluate((frac) => window.scrollTo(0, (document.documentElement.scrollHeight - window.innerHeight) * frac), f);
      await new Promise((r) => setTimeout(r, 900)); // lazy images / scroll animations
    }
    const pageHeight = await page.evaluate(() => document.documentElement.scrollHeight).catch(() => 0);
    const screenshot = req.screenshot ? ((await page.screenshot({ type: "png", encoding: "base64", fullPage: false }).catch(() => undefined)) as string | undefined) : undefined;
    const ok = pageErrors.length === 0 && consoleErrors.length === 0 && state.rendered && actionErrors.length === 0;
    return { ok, buildErrors, pageErrors, consoleErrors, failedRequests, rendered: state.rendered, text: state.text, actionErrors, horizontalOverflowPx: Math.max(0, state.overflow), imageCount: state.imageCount, brokenImages: state.brokenImages, screenshot, pageHeight, durationMs: Date.now() - started };
  } finally {
    for (const p of await browser.pages()) await p.close().catch(() => undefined);
    await browser.close().catch(() => undefined);
  }
}

export const main = (event: BrowserRequest) => checkInBrowser(event);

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
  /**
   * Click the first visible button/link/clickable element whose text matches (case-insensitive regex).
   * optional: no error when nothing matches (e.g. "open the cart" when the app already opened it).
   */
  | { type: "clickText"; text: string; optional?: boolean }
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
  /** Only the text visible in the viewport after actions (closed drawers/modals excluded). */
  visibleText?: string;
  /** Text shown as images or icons: <img alt>, aria-label and SVG <title> (e.g. a logo carrying the brand name). */
  altText?: string;
  /** Route after actions, e.g. "/#/collection" — confirms navigation happened. */
  route?: string;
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
/** Synthetic origin the preview is served from inside the headless browser (never hits the network). */
const PREVIEW_ORIGIN = "https://preview.codaq.local";

/**
 * Blocks server-side request forgery from untrusted app code: cloud metadata, the Lambda runtime
 * API and anything on a loopback, link-local or private address. data:/blob:/about: are allowed
 * (the preview loads its modules from data: URLs); any other scheme is blocked.
 */
export function isBlockedDestination(url: string): boolean {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return true;
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return !["data:", "blob:", "about:"].includes(u.protocol);
  const h = u.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (h === "localhost" || h.endsWith(".localhost") || h === "metadata.google.internal") return true;
  if (h === "::1" || h.startsWith("fe80:") || h.startsWith("fc") || h.startsWith("fd")) return true; // IPv6 loopback/link-local/ULA
  const m = h.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (m) {
    const a = Number(m[1]);
    const b = Number(m[2]);
    if (a === 127 || a === 10 || a === 0 || (a === 169 && b === 254) || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31) || a >= 224) return true;
  }
  return false;
}

export async function checkInBrowser(req: BrowserRequest): Promise<BrowserReport> {
  const started = Date.now();
  const build = buildApp(req.files, "preview");
  const buildErrors = build.errors.map((e) => `${e.file}: ${e.message}`);
  const empty = { pageErrors: [], consoleErrors: [], failedRequests: [], rendered: false, text: "", actionErrors: [], horizontalOverflowPx: 0, imageCount: 0, brokenImages: [] };
  if (buildErrors.length || !build.entry) {
    return { ok: false, buildErrors: buildErrors.length ? buildErrors : ["No web entry point (src/main.jsx or src/App.jsx) found."], ...empty, durationMs: Date.now() - started };
  }

  const browser = await puppeteer.launch({
    // Keep web security ON: this renders untrusted app code, so it must not be able to read
    // cross-origin responses. @sparticuz/chromium ships flags that weaken the sandbox — drop them.
    args: (process.env.CHROMIUM_PATH ? ["--no-sandbox"] : [...chromium.args, "--disable-dev-shm-usage"]).filter(
      (a) => !/disable-web-security|disable-site-isolation|IsolateOrigins|site-per-process/.test(a),
    ),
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

    // Serve the preview from a real (intercepted) origin rather than setContent's about:blank, so
    // client-side routing (HashRouter links, history) works exactly as for a user and multi-page
    // apps can be exercised past their home page. Only this one URL is intercepted.
    const html = previewDocument(build, { reportErrors: false });
    await page.setRequestInterception(true);
    let outbound = 0;
    page.on("request", (r) => {
      const url = r.url();
      if (url.startsWith(PREVIEW_ORIGIN)) return void r.respond({ status: 200, contentType: "text/html; charset=utf-8", body: html });
      // Untrusted app code runs here: never let it reach cloud metadata, the Lambda runtime API,
      // or any loopback/link-local/private address, and cap how many requests it can make.
      if (isBlockedDestination(url) || ++outbound > 300) return void r.abort("blockedbyclient").catch(() => undefined);
      void r.continue();
    });
    await page.goto(`${PREVIEW_ORIGIN}/`, { waitUntil: "load", timeout: 45_000 }).catch((e) => {
      pageErrors.push(`Page did not finish loading: ${(e as Error).message}`);
    });
    // Packages load from the CDN after "load"; wait until the network goes quiet.
    await page.waitForNetworkIdle({ idleTime: 600, timeout: 30_000 }).catch(() => undefined);
    await new Promise((r) => setTimeout(r, Math.min(req.waitMs ?? 1500, 10_000)));

    for (const a of (req.actions ?? []).slice(0, 20)) {
      try {
        if (a.type === "click") await page.click(a.selector, { timeout: 5000 } as never);
        else if (a.type === "clickText") {
          const clicked = await page.evaluate((pattern) => {
            const re = new RegExp(pattern, "i");
            // Anything a user can click: semantic controls, plus any element styled as clickable
            // (React onClick handlers aren't attributes, but clickable cards set cursor:pointer).
            const candidates = Array.from(document.querySelectorAll<HTMLElement>("body *")).filter(
              (el) => el.matches("button, a, [role=button], [onclick], summary, label") || getComputedStyle(el).cursor === "pointer",
            );
            const visible = (el: HTMLElement) => {
              const r = el.getBoundingClientRect();
              const s = getComputedStyle(el);
              return r.width > 0 && r.height > 0 && s.visibility !== "hidden" && s.display !== "none";
            };
            const label = (el: HTMLElement) => `${el.innerText ?? ""} ${el.getAttribute("aria-label") ?? ""} ${el.getAttribute("alt") ?? ""} ${el.getAttribute("title") ?? ""}`;
            // Prefer the smallest matching element (the actual button, not a wrapper section), and
            // skip elements covered by an overlay so we click what a user could click.
            const onTop = (el: HTMLElement) => {
              const r = el.getBoundingClientRect();
              const x = Math.min(Math.max(r.left + r.width / 2, 0), window.innerWidth - 1);
              const y = Math.min(Math.max(r.top + r.height / 2, 0), window.innerHeight - 1);
              const top = r.top >= 0 && r.bottom <= window.innerHeight ? document.elementFromPoint(x, y) : el;
              return !top || el.contains(top) || top.contains(el);
            };
            const hit = candidates
              .filter((el) => visible(el) && re.test(label(el)))
              .sort((x, y) => label(x).length - label(y).length)
              .find((el) => onTop(el));
            if (!hit) return false;
            hit.scrollIntoView({ block: "center" });
            hit.click();
            return true;
          }, a.text);
          if (!clicked && !a.optional) throw new Error(`no visible element matching /${a.text}/`);
        }
        else if (a.type === "fill") await page.type(a.selector, a.value);
        else if (a.type === "press") await page.keyboard.press(a.key as never);
        else if (a.type === "wait") await new Promise((r) => setTimeout(r, Math.min(a.ms, 5000)));
        await new Promise((r) => setTimeout(r, 500));
      } catch (e) {
        actionErrors.push(`${a.type} ${"selector" in a ? a.selector : "text" in a ? a.text : ""}: ${(e as Error).message}`.slice(0, 300));
      }
    }

    const state = await page.evaluate(() => {
      const root = document.getElementById("root");
      const errorPanel = document.getElementById("__codaq_error");
      // An <img> that finished loading with naturalWidth 0 failed (the "grey box" symptom).
      const imgs = Array.from(document.images);
      const broken = imgs.filter((i) => i.complete && i.naturalWidth === 0).map((i) => (i.currentSrc || i.getAttribute("src") || i.alt || "image").slice(0, 160));
      // Text a user can actually see in the viewport (excludes closed drawers/modals moved off-screen).
      const seen: string[] = [];
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      for (let n = walker.nextNode(); n && seen.length < 600; n = walker.nextNode()) {
        const t = (n.textContent ?? "").trim();
        const el = n.parentElement;
        if (!t || !el) continue;
        const r = el.getBoundingClientRect();
        const s = getComputedStyle(el);
        if (r.width && r.height && r.bottom > 0 && r.right > 0 && r.top < window.innerHeight && r.left < window.innerWidth && s.visibility !== "hidden" && Number(s.opacity) > 0.05) seen.push(t);
      }
      return {
        rendered: Boolean(root && root.children.length > 0 && (root.textContent ?? "").trim().length + root.querySelectorAll("img,svg,canvas,input,button").length > 0),
        text: (document.body.innerText ?? "").slice(0, 3000),
        visibleText: seen.join(" ").slice(0, 3000),
        altText: Array.from(document.querySelectorAll("img[alt], [role=img][aria-label], svg[aria-label], svg title"))
          .map((el) => (el.tagName.toLowerCase() === "title" ? el.textContent : el.getAttribute("alt") ?? el.getAttribute("aria-label")) ?? "")
          .map((t) => t.trim())
          .filter(Boolean)
          .join(" ")
          .slice(0, 1500),
        url: location.href,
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
    return {
      ok, buildErrors, pageErrors, consoleErrors, failedRequests, rendered: state.rendered, text: state.text, visibleText: state.visibleText, altText: state.altText,
      route: state.url.replace(PREVIEW_ORIGIN, "") || "/",
      actionErrors, horizontalOverflowPx: Math.max(0, state.overflow), imageCount: state.imageCount, brokenImages: state.brokenImages, screenshot, pageHeight, durationMs: Date.now() - started,
    };
  } finally {
    for (const p of await browser.pages()) await p.close().catch(() => undefined);
    await browser.close().catch(() => undefined);
  }
}

export const main = (event: BrowserRequest) => checkInBrowser(event);

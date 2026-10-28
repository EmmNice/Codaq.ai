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
  | { type: "wait"; ms: number }
  /** Open an in-app route (HashRouter), e.g. "/deck" for a page nothing links to. */
  | { type: "route"; path: string };

export interface BrowserRequest {
  files: FileMap;
  viewport?: { width: number; height: number };
  waitMs?: number;
  actions?: BrowserAction[];
  /** Return a base64 PNG screenshot of the rendered page. */
  screenshot?: boolean;
  /** Scroll to this fraction of the page height (0-1) before the screenshot, to see mid-page sections. */
  scrollTo?: number;
  /**
   * Also audit the layout the way a picky client would: controls or headings that overlap, large
   * empty gaps, and buttons that do nothing when clicked. Runs after the screenshot.
   */
  audit?: boolean;
  /**
   * A base64 PNG from an earlier check (same viewport): the report's `diffRatio` says how much
   * of the new screenshot differs from it. Needs screenshot: true.
   */
  compareTo?: string;
}

export interface LayoutAudit {
  /** Visible buttons/links/headings drawn on top of each other. */
  overlaps: { a: string; b: string }[];
  /** Tall empty bands with no text, image or control in them. */
  gaps: { heightPx: number; after: string; before: string }[];
  /** Buttons that changed nothing on the page when clicked (no DOM change, navigation, scroll or focus). */
  deadButtons: string[];
  /**
   * Text rendering defects: text cut off by a container that hides overflow (not an intentional
   * ellipsis or line clamp), and short button/link labels broken onto several lines.
   */
  textIssues?: { kind: "clipped" | "wrapped"; text: string }[];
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
  /** Visible buttons, links and fields, with a CSS selector when one is reliable (for testers). */
  controls?: { kind: string; label: string; selector?: string; type?: string }[];
  /** base64 PNG, only when requested. */
  screenshot?: string;
  /** Total page height in px (how much content there is). */
  pageHeight?: number;
  /** Only when requested with audit: true. */
  audit?: LayoutAudit;
  /** Share of pixels (0–1) that differ from `compareTo`, at reduced resolution. */
  diffRatio?: number;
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
  if (h === "localhost" || h.endsWith(".localhost") || h === "metadata.google.internal" || h.endsWith(".internal")) return true;
  return isPrivateAddress(h);
}

/**
 * True for loopback, private, link-local, unspecified and multicast addresses, in any notation:
 * dotted IPv4, IPv6 (incl. IPv4-mapped "::ffff:7f00:1" and "::ffff:127.0.0.1"). Hostnames → false.
 */
export function isPrivateAddress(host: string): boolean {
  const h = host.replace(/^\[|\]$/g, "").toLowerCase();
  const v4 = (a: number, b: number) => a === 127 || a === 10 || a === 0 || (a === 169 && b === 254) || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
  const m = h.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (m) return v4(Number(m[1]), Number(m[2]));
  if (!h.includes(":")) return false; // a hostname: checked after DNS resolution
  if (h === "::" || h === "::1") return true;
  // IPv4-mapped / -translated: ::ffff:a.b.c.d, ::ffff:7f00:1, ::ffff:0:7f00:1
  const mapped = h.match(/^::(?:ffff(?::0)?:)?(\d{1,3})\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/) ?? h.match(/^::(?:ffff(?::0)?:)([0-9a-f]{1,4}):[0-9a-f]{1,4}$/);
  if (mapped) {
    if (mapped[0].includes(".")) return v4(Number(mapped[1]), Number(mapped[2]));
    const hi = parseInt(mapped[1]!, 16);
    return v4(hi >> 8, hi & 255);
  }
  if (/^::ffff:/.test(h) || /^64:ff9b:/.test(h)) return true; // other mapped/NAT64 forms: refuse
  return h.startsWith("fe80:") || /^f[cd][0-9a-f]{2}:/.test(h) || h.startsWith("ff");
}

const dnsCache = new Map<string, Promise<boolean>>();
/** Whether a hostname resolves to any private address (DNS names can point anywhere). */
export function resolvesPrivate(hostname: string): Promise<boolean> {
  const h = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (!h || h.includes(":") || /^\d{1,3}(\.\d{1,3}){3}$/.test(h)) return Promise.resolve(false); // literals checked already
  let p = dnsCache.get(h);
  if (!p) {
    p = import("node:dns")
      .then((dns) => dns.promises.lookup(h, { all: true, verbatim: true }))
      .then((addrs) => addrs.some((a) => isPrivateAddress(a.address)))
      .catch(() => false); // unresolvable: the browser can't reach it either
    dnsCache.set(h, p);
  }
  return p;
}

export async function checkInBrowser(req: BrowserRequest): Promise<BrowserReport> {
  const started = Date.now();
  // The preview swaps HashRouter for in-memory history (no real URL in the editor), so a check
  // that opens a route directly builds the app the way it's published (hash history) instead.
  const build = buildApp(req.files, req.actions?.some((a) => a.type === "route") ? "publish" : "preview");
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
    page.on("requestfailed", (r) => {
      // Video/audio elements cancel their own range requests (net::ERR_ABORTED) as they buffer or
      // the page moves on; that is normal playback, not a broken file.
      if (r.failure()?.errorText === "net::ERR_ABORTED" && (r.resourceType() === "media" || /\.(mp4|webm|mov|m4a|mp3)(\?|$)/i.test(r.url()))) return;
      if (failedRequests.length < MAX) failedRequests.push(`${r.failure()?.errorText ?? "failed"} ${r.url().slice(0, 200)}`);
    });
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
      // or any loopback/link-local/private address (also via a DNS name that points there), and
      // cap how many requests it can make.
      if (isBlockedDestination(url) || ++outbound > 300) return void r.abort("blockedbyclient").catch(() => undefined);
      let host = "";
      try {
        host = new URL(url).hostname;
      } catch {
        /* data:, blob: */
      }
      if (!host) return void r.continue().catch(() => undefined);
      void resolvesPrivate(host).then((priv) => (priv ? r.abort("blockedbyclient") : r.continue()).catch(() => undefined));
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
        else if (a.type === "route") {
          if (!/^\/[\w\-/]{0,100}$/.test(a.path)) throw new Error(`Not an in-app route: ${a.path}`);
          await page.evaluate((path) => {
            location.hash = `#${path}`;
          }, a.path);
          await new Promise((r) => setTimeout(r, 800));
        }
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

    // Images below the fold or marked loading="lazy" haven't started loading yet: load them all
    // (scrolling like a reader would), then give slow hosts a few seconds. One that still hasn't
    // loaded counts as broken: a visitor would see the same grey box.
    await page
      .evaluate(async () => {
        for (const i of Array.from(document.images)) if (i.loading === "lazy") i.loading = "eager";
        const step = Math.max(400, Math.floor(window.innerHeight * 0.8));
        for (let y = 0; y < document.documentElement.scrollHeight && y < 30_000; y += step) {
          window.scrollTo(0, y);
          await new Promise((r) => setTimeout(r, 120));
        }
        window.scrollTo(0, 0);
        const until = Date.now() + 6_000;
        while (Date.now() < until && Array.from(document.images).some((i) => !i.complete)) await new Promise((r) => setTimeout(r, 200));
      })
      .catch(() => undefined);
    const state = await page.evaluate(() => {
      const root = document.getElementById("root");
      const errorPanel = document.getElementById("__codaq_error");
      // An <img> that finished loading with naturalWidth 0 failed (the "grey box" symptom).
      const imgs = Array.from(document.images);
      // Still not loaded after the wait above counts too (blocked host, hotlink protection, timeout).
      const broken = imgs.filter((i) => (i.complete && i.naturalWidth === 0) || (!i.complete && Boolean(i.currentSrc || i.getAttribute("src")))).map((i) => (i.currentSrc || i.getAttribute("src") || i.alt || "image").slice(0, 160));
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
        // What a tester can act on: visible controls with a selector that finds each one.
        controls: Array.from(document.querySelectorAll<HTMLElement>("button, a[href], input, select, textarea, [role=button], [role=tab]"))
          .filter((el) => {
            const r = el.getBoundingClientRect();
            const st = getComputedStyle(el);
            return r.width > 0 && r.height > 0 && st.visibility !== "hidden" && st.display !== "none" && (el as HTMLInputElement).type !== "hidden";
          })
          .slice(0, 60)
          .map((el) => {
            const tag = el.tagName.toLowerCase();
            const attr = (n: string) => el.getAttribute(n);
            const label = (el.innerText || attr("aria-label") || attr("placeholder") || attr("title") || attr("name") || (el as HTMLInputElement).value || "").trim().replace(/\s+/g, " ").slice(0, 60);
            const q = (v: string) => JSON.stringify(v);
            const selector = el.id
              ? `#${CSS.escape(el.id)}`
              : attr("name")
                ? `${tag}[name=${q(attr("name")!)}]`
                : attr("placeholder")
                  ? `${tag}[placeholder=${q(attr("placeholder")!)}]`
                  : attr("aria-label")
                    ? `${tag}[aria-label=${q(attr("aria-label")!)}]`
                    : attr("type") && tag === "input"
                      ? `input[type=${q(attr("type")!)}]`
                      : "";
            return { kind: tag === "a" ? "link" : tag === "button" || attr("role") === "button" ? "button" : tag, label, ...(selector ? { selector } : {}), ...(tag === "input" ? { type: attr("type") ?? "text" } : {}) };
          })
          .filter((c) => c.label || c.selector),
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
    const audit = req.audit && state.rendered ? await auditLayout(page).catch((e) => (console.warn("layout audit failed", e), undefined)) : undefined;
    const diffRatio = screenshot && req.compareTo ? await screenshotDiff(browser, req.compareTo, screenshot).catch((e) => (console.warn("screenshot diff failed", e), undefined)) : undefined;
    const ok = pageErrors.length === 0 && consoleErrors.length === 0 && state.rendered && actionErrors.length === 0;
    return {
      ok, buildErrors, pageErrors, consoleErrors, failedRequests, rendered: state.rendered, text: state.text, visibleText: state.visibleText, altText: state.altText,
      route: state.url.replace(PREVIEW_ORIGIN, "") || "/",
      actionErrors, horizontalOverflowPx: Math.max(0, state.overflow), imageCount: state.imageCount, brokenImages: state.brokenImages, controls: state.controls, screenshot, pageHeight, audit, diffRatio, durationMs: Date.now() - started,
    };
  } finally {
    for (const p of await browser.pages()) await p.close().catch(() => undefined);
    await browser.close().catch(() => undefined);
  }
}

/**
 * Layout audit. Conservative on purpose: every finding goes to the agent's repair loop, so a false
 * alarm costs a repair round. Overlaps must cover a good part of the smaller element, gaps must be
 * taller than most of a screen, and a button only counts as dead when clicking it changes nothing.
 */
async function auditLayout(page: Page): Promise<LayoutAudit> {
  // Some bundlers wrap named functions in a __name() helper that doesn't exist inside the page.
  await page.evaluate("window.__name = window.__name || ((f) => f)");
  const geometry = await page.evaluate(() => {
    window.scrollTo(0, 0);
    const label = (el: Element) => ((el as HTMLElement).innerText || el.getAttribute("aria-label") || el.getAttribute("alt") || el.tagName.toLowerCase()).replace(/\s+/g, " ").trim().slice(0, 60);
    const shown = (el: Element) => {
      const r = el.getBoundingClientRect();
      const s = getComputedStyle(el);
      return r.width > 2 && r.height > 2 && s.visibility !== "hidden" && s.display !== "none" && Number(s.opacity) > 0.05;
    };
    // Fixed elements (headers, chat bubbles) legitimately sit over content.
    const fixed = (el: Element) => {
      for (let e: Element | null = el; e && e !== document.body; e = e.parentElement) {
        const p = getComputedStyle(e).position;
        if (p === "fixed" || p === "sticky") return true;
      }
      return false;
    };
    // The part of an element a user can actually see: clipped by overflow-hidden ancestors (hover
    // overlays slid out of a card, carousels) and by the document itself.
    const visibleRect = (el: Element) => {
      const r = el.getBoundingClientRect();
      let { left, top, right, bottom } = r;
      for (let e = el.parentElement; e && e !== document.body; e = e.parentElement) {
        const s = getComputedStyle(e);
        if (s.overflow === "visible" && s.overflowX === "visible" && s.overflowY === "visible") continue;
        const c = e.getBoundingClientRect();
        left = Math.max(left, c.left); top = Math.max(top, c.top); right = Math.min(right, c.right); bottom = Math.min(bottom, c.bottom);
      }
      return { left, top, right, bottom, width: right - left, height: bottom - top };
    };
    const boxes = Array.from(document.querySelectorAll("button, a, [role=button], h1, h2, h3"))
      .filter((el) => shown(el) && !fixed(el) && label(el))
      .slice(0, 150)
      .map((el) => ({ el, r: visibleRect(el), name: label(el) }))
      .filter((b) => b.r.width > 2 && b.r.height > 2);
    const overlaps: { a: string; b: string }[] = [];
    for (let i = 0; i < boxes.length && overlaps.length < 4; i++) {
      for (let j = i + 1; j < boxes.length && overlaps.length < 4; j++) {
        const x = boxes[i]!, y = boxes[j]!;
        if (x.el.contains(y.el) || y.el.contains(x.el)) continue;
        const w = Math.min(x.r.right, y.r.right) - Math.max(x.r.left, y.r.left);
        const h = Math.min(x.r.bottom, y.r.bottom) - Math.max(x.r.top, y.r.top);
        if (w <= 0 || h <= 0) continue;
        const smaller = Math.min(x.r.width * x.r.height, y.r.width * y.r.height);
        if ((w * h) / smaller > 0.3) overlaps.push({ a: x.name, b: y.name });
      }
    }

    // Vertical coverage by things a person can see: text, media, controls, background images.
    const spans: { top: number; bottom: number; name: string }[] = [];
    const docHeight = document.documentElement.scrollHeight;
    const add = (el: Element, name: string) => {
      const r = visibleRect(el);
      const top = r.top + scrollY;
      // Off-document or fully clipped elements (screen-reader text, closed drawers) don't count.
      if (r.width > 2 && r.height > 2 && top < docHeight && r.bottom + scrollY > 0) spans.push({ top, bottom: Math.min(r.bottom + scrollY, docHeight), name });
    };
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n && spans.length < 4000; n = walker.nextNode()) {
      const t = (n.textContent ?? "").trim();
      if (t && n.parentElement && shown(n.parentElement)) add(n.parentElement, t.slice(0, 50));
    }
    for (const el of Array.from(document.querySelectorAll("img, svg, canvas, video, iframe, input, textarea, select, button, picture"))) if (shown(el)) add(el, label(el));
    for (const el of Array.from(document.querySelectorAll("body *")).slice(0, 3000)) {
      if (getComputedStyle(el).backgroundImage !== "none" && shown(el)) add(el, "background image");
    }
    spans.sort((a, b) => a.top - b.top);
    const gaps: { heightPx: number; after: string; before: string }[] = [];
    let reach = spans[0]?.bottom ?? 0;
    let last = spans[0]?.name ?? "";
    const limit = Math.max(420, innerHeight * 0.6);
    for (const s of spans.slice(1)) {
      if (s.top - reach > limit && gaps.length < 3) gaps.push({ heightPx: Math.round(s.top - reach), after: last, before: s.name });
      if (s.bottom > reach) {
        reach = s.bottom;
        last = s.name;
      }
    }

    // Candidate buttons: in-page actions only. Skips real links (they navigate, which is fine),
    // submit buttons (browser validation shows no DOM change) and disabled controls.
    // Drag handles (role=button for keyboard dragging) act on drag, not click.
    const candidates = Array.from(document.querySelectorAll<HTMLElement>("button, [role=button]"))
      .filter((el) => {
        if (!shown(el) || fixed(el) || !label(el) || (el as HTMLButtonElement).disabled) return false;
        if (el.matches("button") && (el as HTMLButtonElement).type === "submit" && el.closest("form")) return false;
        if (el.closest("[draggable=true], [data-rbd-drag-handle-draggable-id], [data-rfd-drag-handle-draggable-id], [data-rbd-draggable-id], [data-rfd-draggable-id], [aria-roledescription*=drag i]")) return false;
        const v = visibleRect(el);
        return v.width > 2 && v.height > 2;
      })
      .slice(0, 12);
    candidates.forEach((el, i) => el.setAttribute("data-codaq-audit", String(i)));

    // Text cut off or broken: only elements with their own text, never intentional truncation.
    const textIssues: { kind: "clipped" | "wrapped"; text: string }[] = [];
    for (const el of Array.from(document.querySelectorAll<HTMLElement>("body *")).slice(0, 3000)) {
      if (textIssues.length >= 6) break;
      if (!Array.from(el.childNodes).some((n) => n.nodeType === 3 && (n.textContent ?? "").trim())) continue;
      if (!shown(el) || fixed(el)) continue;
      const st = getComputedStyle(el);
      const text = (el.innerText || "").replace(/\s+/g, " ").trim().slice(0, 60);
      if (!text) continue;
      const intentional = st.textOverflow === "ellipsis" || (st.getPropertyValue("-webkit-line-clamp") || "none") !== "none";
      const hidesX = st.overflowX === "hidden" || st.overflowX === "clip";
      const hidesY = st.overflowY === "hidden" || st.overflowY === "clip";
      if (!intentional && ((hidesX && el.scrollWidth > el.clientWidth + 2 && el.clientWidth > 0) || (hidesY && el.scrollHeight > el.clientHeight + 4 && el.clientHeight > 0))) {
        textIssues.push({ kind: "clipped", text });
        continue;
      }
      if (el.matches("button, a, [role=button], [role=tab]") && text.split(" ").length <= 3 && st.whiteSpace !== "pre-wrap") {
        const range = document.createRange();
        range.selectNodeContents(el);
        const lines = new Set(Array.from(range.getClientRects()).filter((r) => r.width > 1).map((r) => Math.round(r.top))).size;
        if (lines > 1) textIssues.push({ kind: "wrapped", text });
      }
    }
    return { overlaps, gaps, textIssues, buttons: candidates.map((el, i) => ({ i, name: label(el) })) };
  });

  const deadButtons: string[] = [];
  const quiet: { i: number; name: string }[] = [];
  const clickChanges = (i: number) =>
    page
      .evaluate(async (i) => {
        const el = document.querySelector<HTMLElement>(`[data-codaq-audit="${i}"]`);
        if (!el || !el.isConnected) return true; // gone after an earlier click: can't judge it
        el.scrollIntoView({ block: "center" });
        const r = el.getBoundingClientRect();
        const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        if (top && !el.contains(top) && !top.contains(el)) return true; // covered (an earlier click opened something)
        let mutations = 0;
        const mo = new MutationObserver((m) => (mutations += m.length));
        mo.observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true });
        const before = { url: location.href, y: scrollY, focus: document.activeElement };
        el.click();
        await new Promise((r) => setTimeout(r, 450));
        mo.disconnect();
        return mutations > 0 || location.href !== before.url || Math.abs(scrollY - before.y) > 4 || document.activeElement !== before.focus;
      }, i)
      .catch(() => true);
  for (const b of geometry.buttons) if (!(await clickChanges(b.i))) quiet.push(b);
  // A button that sets state to the value it already has (Reset at 0, the step that's already
  // selected) changes nothing on a fresh page. Once the other buttons have been clicked the state
  // differs, so it gets a second try; only buttons that still do nothing are dead.
  for (const b of quiet) {
    if (!(await clickChanges(b.i))) deadButtons.push(b.name);
    if (deadButtons.length >= 4) break;
  }
  return { overlaps: geometry.overlaps, gaps: geometry.gaps, deadButtons, textIssues: geometry.textIssues };
}

/**
 * How much two screenshots differ: both are drawn at 320px wide in a blank page (never the
 * app's page) and compared pixel by pixel; a pixel counts when any channel differs by > 24.
 */
async function screenshotDiff(browser: Awaited<ReturnType<typeof puppeteer.launch>>, a: string, b: string): Promise<number> {
  const page = await browser.newPage();
  try {
    await page.evaluate("window.__name = window.__name || ((f) => f)");
    return await page.evaluate(
      async (a, b) => {
        const load = (src: string) =>
          new Promise<HTMLImageElement>((ok, fail) => {
            const img = new Image();
            img.onload = () => ok(img);
            img.onerror = () => fail(new Error("bad image"));
            img.src = `data:image/png;base64,${src}`;
          });
        const [x, y] = await Promise.all([load(a), load(b)]);
        const w = 320;
        const h = Math.max(1, Math.round((Math.max(x.height, y.height) * w) / Math.max(x.width, y.width, 1)));
        const pixels = (img: HTMLImageElement) => {
          const c = document.createElement("canvas");
          c.width = w;
          c.height = h;
          const ctx = c.getContext("2d")!;
          ctx.fillStyle = "#fff";
          ctx.fillRect(0, 0, w, h);
          ctx.drawImage(img, 0, 0, w, Math.round((img.height * w) / Math.max(img.width, 1)));
          return ctx.getImageData(0, 0, w, h).data;
        };
        const p = pixels(x);
        const q = pixels(y);
        let diff = 0;
        for (let i = 0; i < p.length; i += 4) if (Math.abs(p[i]! - q[i]!) > 24 || Math.abs(p[i + 1]! - q[i + 1]!) > 24 || Math.abs(p[i + 2]! - q[i + 2]!) > 24) diff++;
        return diff / (w * h);
      },
      a,
      b,
    );
  } finally {
    await page.close().catch(() => undefined);
  }
}

export const main = (event: BrowserRequest) => checkInBrowser(event);

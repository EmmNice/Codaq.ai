/**
 * Page load on slow networks (Chrome network emulation, mobile viewport, 4× CPU slowdown):
 * time to first content, to the page's main heading, load event and bytes, on 2G/3G/4G profiles.
 *   SITE=https://… PAGES=/,/sign-in npx tsx eval/slow-network.ts
 */
import chromium from "@sparticuz/chromium";
import puppeteer from "puppeteer-core";

const SITE = (process.env.SITE ?? "").replace(/\/$/, "");
const PAGES = (process.env.PAGES ?? "/,/sign-in/").split(",");
// Chrome DevTools presets (kbps → bytes/s), latency in ms.
const PROFILES = {
  "2G": { download: (250 * 1024) / 8, upload: (50 * 1024) / 8, latency: 300 },
  "Slow 3G": { download: (400 * 1024) / 8, upload: (400 * 1024) / 8, latency: 400 },
  "Fast 3G": { download: (1.6 * 1024 * 1024) / 8, upload: (750 * 1024) / 8, latency: 150 },
} as const;

const browser = await puppeteer.launch({ args: chromium.args.filter((a) => a !== "--single-process" && !a.startsWith("--use-gl")), executablePath: process.env.CHROMIUM_PATH ?? (await chromium.executablePath()), headless: true, defaultViewport: { width: 390, height: 844, isMobile: true, deviceScaleFactor: 2 } });
const rows: string[] = [];
for (const [name, p] of Object.entries(PROFILES)) {
  for (const path of PAGES) {
    const ctx = await browser.createBrowserContext();
    const page = await ctx.newPage();
    const cdp = await page.createCDPSession();
    await cdp.send("Network.enable");
    await cdp.send("Network.emulateNetworkConditions", { offline: false, latency: p.latency, downloadThroughput: p.download, uploadThroughput: p.upload });
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });
    let bytes = 0;
    cdp.on("Network.loadingFinished", (e: { encodedDataLength: number }) => (bytes += e.encodedDataLength));
    for (const visit of ["first", "repeat"] as const) {
      bytes = 0;
      const t0 = Date.now();
      let err = "";
      await page.goto(SITE + path, { waitUntil: "load", timeout: 180_000 }).catch((e) => (err = (e as Error).message));
      const load = Date.now() - t0;
      const m = await page.evaluate(() => {
        const nav = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined;
        const fcp = performance.getEntriesByName("first-contentful-paint")[0]?.startTime ?? -1;
        return { fcp: Math.round(fcp), dcl: Math.round(nav?.domContentLoadedEventEnd ?? -1), h1: document.querySelector("h1,h2")?.textContent?.slice(0, 40) ?? "" };
      });
      rows.push(`${name.padEnd(8)} ${visit.padEnd(6)} ${path.padEnd(12)} FCP ${String(m.fcp).padStart(6)} ms  DOMContentLoaded ${String(m.dcl).padStart(6)} ms  load ${String(load).padStart(6)} ms  ${String(Math.round(bytes / 1024)).padStart(5)} KB  ${err ? `ERR ${err.slice(0, 60)}` : m.h1}`);
      console.log(rows.at(-1));
    }
    await ctx.close();
  }
}
await browser.close();

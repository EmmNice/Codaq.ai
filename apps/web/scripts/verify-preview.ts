/**
 * Renders every fixture through the real preview pipeline (buildApp → previewDocument) in a
 * sandboxed iframe, exactly like the workspace does, and checks the expected text appears.
 *
 *   npx tsx scripts/verify-preview.ts
 *
 * First run: `npx playwright install chromium` (or set PLAYWRIGHT_BROWSERS_PATH).
 */
import { chromium } from "playwright";
import { buildApp } from "../src/lib/preview/build";
import { previewDocument } from "../src/lib/preview/html";
import { FIXTURES } from "./preview-fixtures";

const browser = await chromium.launch({ args: ["--no-sandbox"] });
let failures = 0;

for (const fx of FIXTURES) {
  const build = buildApp(fx.files);
  const page = await browser.newPage();
  const messages: string[] = [];
  page.on("console", (m) => {
    if (m.type() === "debug") messages.push(m.text());
  });
  // Host page = Codaq's workspace: an opaque-origin sandboxed iframe with the generated document.
  await page.setContent(`<!doctype html><html><body style="margin:0">
    <iframe id="p" sandbox="allow-scripts allow-forms allow-modals allow-popups" style="width:1200px;height:800px;border:0"></iframe>
    <script>
      addEventListener("message", (e) => { if (e.data && e.data.source === "codaq-preview") console.debug(e.data.type + ": " + e.data.message); });
    </script></body></html>`);
  await page.$eval("#p", (el, doc) => ((el as HTMLIFrameElement).srcdoc = doc), previewDocument(build, { reportErrors: true }));

  const frame = page.frameLocator("#p");
  let ok = build.errors.length === 0;
  const missing: string[] = [];
  for (const text of fx.expectText) {
    const found = await frame.getByText(text, { exact: false }).first().waitFor({ timeout: 25_000 }).then(() => true).catch(() => false);
    if (!found) missing.push(text);
  }
  await page.waitForTimeout(800);
  const errors = messages.filter((m) => m.startsWith("error:") || m.startsWith("blank:"));
  if (missing.length || errors.length) ok = false;
  console.log(`${ok ? "PASS" : "FAIL"}  ${fx.name}`);
  if (build.errors.length) console.log("      build errors:", build.errors);
  if (build.warnings.length) console.log("      warnings:", build.warnings.map((w) => w.message).join("; "));
  if (missing.length) console.log("      missing text:", missing);
  if (errors.length) console.log("      runtime:", errors.slice(0, 3));
  if (!ok) failures++;
  await page.close();
}

await browser.close();
console.log(failures ? `\n${failures} fixture(s) failed` : "\nAll previews rendered");
process.exit(failures ? 1 : 0);

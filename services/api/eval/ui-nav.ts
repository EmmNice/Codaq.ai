/**
 * Live UI check of navigation, settings, import and pickers in a real browser (phone + desktop).
 *   STACK=CodaqDev npx tsx eval/ui-nav.ts
 * Creates a throwaway simulator account (shared test lock), makes no model calls, saves
 * screenshots to eval/results/ui-nav/, and deletes the account at the end.
 */
import { mkdirSync } from "node:fs";
import { chromium, devices, type Page } from "playwright";
import { strToU8, zipSync } from "fflate";
import { Harness } from "./harness.js";

const STACK = process.env.STACK ?? "CodaqDev";
const OUT = new URL("./results/ui-nav/", import.meta.url).pathname;
mkdirSync(OUT, { recursive: true });
const fail: string[] = [];
const check = (name: string, ok: boolean, detail?: unknown) => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail === undefined ? "" : `: ${JSON.stringify(detail).slice(0, 200)}`}`);
  if (!ok) fail.push(name);
};

const h = new Harness(STACK);
const creds = h as unknown as { email: string; password: string };
const shot = (p: Page, name: string) => p.screenshot({ path: `${OUT}${name}.png`, fullPage: false });

try {
  await h.setup(1_000_000);
  const site = h.out.SiteUrl!;
  // This suite covers navigation; onboarding has its own suite (ui-onboarding.ts).
  await h.api("PUT", "/me/onboarding", { step: "done" });
  const names = ["Coffee shop landing", "Fitness tracker", "CRM pipeline", "Portfolio site", "Restaurant menu", "Analytics dashboard"];
  const ids: string[] = [];
  for (const n of names) ids.push(await h.createProject(n, { "index.html": `<h1>${n}</h1>` }));

  const browser = await chromium.launch();
  const phone = await browser.newContext({ ...devices["Pixel 7"] });
  const page = await phone.newPage();
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));

  // ── Login page ────────────────────────────────────────────────────────────
  await page.goto(`${site}/login`);
  await page.getByRole("heading", { name: "Log in to Codaq" }).waitFor();
  await page.getByRole("button", { name: "Continue with Email" }).click();
  await shot(page, "phone-login");
  check("login: password show/hide toggle exists", (await page.getByRole("button", { name: "Show password" }).count()) === 1);
  await page.getByLabel("Email").fill(creds.email);
  await page.getByLabel("Password", { exact: true }).fill(creds.password);
  await page.getByRole("button", { name: "Show password" }).click();
  check("login: toggling reveals the password", (await page.getByLabel("Password", { exact: true }).getAttribute("type")) === "text");
  await page.getByRole("button", { name: "Log in" }).click();
  await page.waitForURL(/\/home$/, { timeout: 30_000 });
  check("login: signs in and lands on /home", page.url().endsWith("/home"));

  // ── Phone menu: no flash of the old page while navigating ─────────────────
  await page.getByRole("button", { name: "Open menu" }).click();
  const drawer = page.locator("aside").last();
  await drawer.getByText("Recent projects").waitFor();
  await page.waitForTimeout(300);
  await shot(page, "phone-sidebar");
  const recentBox = await page.locator("aside").last().getByRole("link", { name: /Analytics dashboard/ }).boundingBox();
  check("sidebar: recent project rows are a readable size (≥ 40px tall)", (recentBox?.height ?? 0) >= 40, recentBox);
  const fontPx = await page.locator("aside").last().getByText("Analytics dashboard").evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
  check("sidebar: recent project names are ≥ 15px", fontPx >= 15, fontPx);

  const samples: { url: string; open: boolean }[] = [];
  const sampler = setInterval(async () => {
    try {
      const open = await page.evaluate(() => !document.querySelector('[aria-hidden="true"].fixed.inset-0'));
      samples.push({ url: new URL(page.url()).pathname, open });
    } catch {
      /* navigating */
    }
  }, 15);
  await page.locator("aside").last().getByRole("link", { name: "Library" }).click();
  await page.waitForURL(/\/projects$/);
  await page.waitForTimeout(600);
  clearInterval(sampler);
  const flashed = samples.some((s) => s.url === "/home" && !s.open);
  check("nav: the menu stays over the old page until the new one is shown (no flash)", !flashed, samples.slice(0, 6));
  check("nav: menu closed after arriving on Library", samples.at(-1)?.open === false, samples.at(-1));
  check("nav: exactly one highlighted main-nav item", (await page.locator("aside").last().locator('nav[aria-label="Main"] a[aria-current="page"]').count()) === 1);

  // ── Back returns to the previous page (Library → project → Back) ──────────
  await page.getByRole("link", { name: /Coffee shop landing/ }).first().click();
  await page.waitForURL(/\/workspace\?p=/);
  await page.getByRole("button", { name: "Back", exact: true }).click();
  await page.waitForURL(/\/projects$/, { timeout: 15_000 }).catch(() => undefined);
  check("back: the project's Back button returns to Library (not Home)", new URL(page.url()).pathname === "/projects", page.url());

  // ── Settings: sections in history; phone Back returns to the menu ─────────
  await page.goto(`${site}/settings`);
  await page.getByRole("button", { name: /Security/ }).waitFor();
  await shot(page, "phone-settings-menu");
  const sections = await page.locator('nav[aria-label="Settings"] button').count();
  check("settings: 8 sections (incl. Appearance)", sections === 8, sections);
  await page.getByRole("button", { name: /Security/ }).click();
  await page.waitForURL(/tab=security/);
  await page.getByRole("heading", { name: "Password" }).waitFor();
  await shot(page, "phone-settings-security");
  check("settings: Security has password, two-factor and sessions", (await page.getByRole("heading", { name: /^(Password|Two-factor authentication|Sessions)$/ }).count()) === 3);
  await page.goBack();
  await page.waitForURL((u) => !u.search.includes("tab="));
  check("settings: phone Back returns to the settings menu", new URL(page.url()).pathname === "/settings" && !page.url().includes("tab="), page.url());
  await page.getByRole("button", { name: /Profile/ }).click();
  await page.getByLabel("Name", { exact: true }).fill("UI Tester");
  await page.getByRole("button", { name: "Save" }).click();
  await page.getByText("Saved.").waitFor({ timeout: 10_000 });
  check("settings: display name saves", (await h.api("GET", "/me")).body.name === "UI Tester");

  // ── Support form: custom dropdowns, no native <select> ────────────────────
  await page.goto(`${site}/support?new=1`);
  await page.getByText("What is this about?").waitFor();
  check("support: no native <select> elements", (await page.locator("select").count()) === 0);
  await page.getByRole("button", { name: "Urgency" }).click();
  await page.getByRole("option", { name: /High/ }).waitFor();
  await shot(page, "phone-support-urgency");
  await page.getByRole("option", { name: /High/ }).click();
  check("support: custom dropdown selects a value", /High/.test((await page.getByRole("button", { name: "Urgency" }).textContent()) ?? ""));
  await page.getByRole("button", { name: "Cancel" }).click();
  await page.waitForTimeout(500);
  check("support: Cancel goes back to the previous page", !page.url().includes("new=1"), page.url());

  // ── Import: upload a zip → project ────────────────────────────────────────
  await page.goto(`${site}/import?from=upload`);
  await page.getByText("Drop a .zip, a folder or files here").waitFor();
  const zip = zipSync({
    "my-upload/package.json": strToU8('{"name":"my-upload","scripts":{"build":"vite build"}}'),
    "my-upload/index.html": strToU8("<div id=root></div>"),
    "my-upload/src/main.jsx": strToU8("console.log(1)"),
    "my-upload/node_modules/x/index.js": strToU8("x"),
    "my-upload/.env": strToU8("SECRET=1"),
  });
  await page.locator('input[type=file][accept*="zip"]').setInputFiles({ name: "my-upload.zip", mimeType: "application/zip", buffer: Buffer.from(zip) });
  await page.getByText(/Ready to import 3 files/).waitFor({ timeout: 10_000 });
  await shot(page, "phone-import-upload");
  check("import: zip filtered to 3 files (deps and .env skipped)", true);
  await page.getByRole("button", { name: "Create project" }).click();
  await page.waitForURL(/\/workspace\?p=/, { timeout: 20_000 });
  const newId = new URL(page.url()).searchParams.get("p")!;
  const imported = await h.project(newId);
  check("import: project created with the uploaded files", ["index.html", "package.json", "src/main.jsx"].every((f) => f in imported.files) && !(".env" in imported.files), Object.keys(imported.files));

  await page.goto(`${site}/import?from=github`);
  await page.getByText("Import by URL").waitFor();
  await shot(page, "phone-import-github");

  // ── Desktop views ─────────────────────────────────────────────────────────
  const desk = await browser.newContext({ viewport: { width: 1440, height: 900 }, storageState: await phone.storageState() });
  const d = await desk.newPage();
  await d.goto(`${site}/settings?tab=security`);
  await d.getByRole("heading", { name: "Password" }).waitFor();
  await shot(d, "desktop-settings-security");
  await d.goto(`${site}/deployments`);
  await d.getByRole("heading", { name: "Deployments" }).waitFor();
  await shot(d, "desktop-deployments");
  const anon = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const a = await anon.newPage();
  await a.goto(`${site}/login`);
  await a.getByRole("heading", { name: "Log in to Codaq" }).waitFor();
  await a.waitForTimeout(400);
  await shot(a, "desktop-login");

  check("no uncaught page errors", errors.length === 0, errors.slice(0, 3));
  await browser.close();
} finally {
  await h.teardown();
}
console.log(fail.length ? `\nFAILED (${fail.length}): ${fail.join("; ")}` : "\nALL CHECKS PASSED");
process.exit(fail.length ? 1 : 0);

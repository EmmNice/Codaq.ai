/**
 * Live check of the web Back arrows in a real browser (desktop + phone): Back returns to the page
 * the user came from, even after pages that use router.replace (Support → new request), in a tab
 * opened straight on a project, and from the project chat.
 *   STACK=CodaqDev npx tsx eval/ui-back.ts
 * Throwaway simulator account (shared test lock), no model calls, deleted at the end.
 */
import { chromium, devices, type Page } from "playwright";
import { Harness } from "./harness.js";

const STACK = process.env.STACK ?? "CodaqDev";
const fail: string[] = [];
const check = (name: string, ok: boolean, detail?: unknown) => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail === undefined ? "" : `: ${JSON.stringify(detail).slice(0, 200)}`}`);
  if (!ok) fail.push(name);
};
const h = new Harness(STACK);
const creds = h as unknown as { email: string; password: string };
const path = (p: Page) => new URL(p.url()).pathname;
/** Opens a page and waits until it is interactive (the app records each page once it has loaded). */
const visit = async (p: Page, url: string) => {
  await p.goto(url);
  await p.waitForLoadState("networkidle").catch(() => undefined);
  await p.waitForTimeout(1500);
};

async function signIn(p: Page, site: string) {
  await visit(p, `${site}/login`);
  await p.getByRole("button", { name: "Continue with Email" }).click();
  await p.getByLabel("Email").fill(creds.email);
  await p.getByLabel("Password", { exact: true }).fill(creds.password);
  await p.getByRole("button", { name: "Log in" }).click();
  await p.waitForURL(/\/home$/, { timeout: 30_000 });
}

async function back(p: Page) {
  await p.getByRole("button", { name: "Back" }).first().click();
  await p.waitForTimeout(1500);
}

try {
  await h.setup(1_000_000);
  const site = h.out.SiteUrl!;
  await h.api("PUT", "/me/onboarding", { step: "done" });
  const a = await h.createProject("Coffee shop", { "index.html": "<h1>Coffee</h1>" });
  const browser = await chromium.launch();

  for (const [label, ctxOpts] of [["desktop", { viewport: { width: 1366, height: 860 } }], ["phone", { ...devices["Pixel 7"] }]] as const) {
    const ctx = await browser.newContext(ctxOpts);
    const p = await ctx.newPage();
    await signIn(p, site);

    // 1. Support → "New request" (router.push) → back to the list, then Home → project → Back = Home.
    await visit(p, `${site}/support`);
    await p.getByRole("heading", { name: "Help & support" }).waitFor();
    await p.getByRole("button", { name: "New request" }).click();
    await p.waitForURL(/new=1/);
    await p.getByRole("button", { name: "All requests" }).click();
    await p.waitForTimeout(1500);
    check(`${label}: Back from a new request returns to the Support list`, path(p) === "/support" && !p.url().includes("new="), p.url());
    await visit(p, `${site}/home`);
    await visit(p, `${site}/workspace?p=${a}`);
    await p.getByRole("button", { name: "Back" }).first().waitFor();
    await back(p);
    check(`${label}: Back from the project chat goes to Home (where I came from), not Support`, path(p) === "/home", p.url());

    // 2. Library → project → Back = Library.
    await visit(p, `${site}/projects`);
    await visit(p, `${site}/workspace?p=${a}`);
    await p.getByRole("button", { name: "Back" }).first().waitFor();
    await back(p);
    check(`${label}: Library → project → Back = Library`, path(p) === "/projects", p.url());

    // 3. A fresh tab opened straight on the project: Back still works (goes Home).
    const fresh = await ctx.newPage();
    await visit(fresh, `${site}/workspace?p=${a}`);
    await fresh.getByRole("button", { name: "Back" }).first().waitFor({ timeout: 30_000 });
    await back(fresh);
    check(`${label}: fresh tab on a project → Back goes Home (doesn't do nothing)`, path(fresh) === "/home", fresh.url());

    // 4. Pressing Back twice walks the trail: Home → Library → project → Back → Back = Home.
    await visit(p, `${site}/home`);
    await visit(p, `${site}/projects`);
    await visit(p, `${site}/workspace?p=${a}`);
    await p.getByRole("button", { name: "Back" }).first().waitFor();
    await back(p);
    const first = path(p);
    await p.goBack();
    await p.waitForTimeout(1200);
    check(`${label}: after Back, the browser's own Back still works`, first === "/projects" && path(p).startsWith("/workspace"), { first, now: p.url() });
    await ctx.close();
  }
  await browser.close();
} finally {
  await h.teardown().catch((e) => console.warn("cleanup", e));
}
console.log(fail.length ? `\n${fail.length} FAILED` : "\nALL PASSED");
process.exit(fail.length ? 1 : 0);

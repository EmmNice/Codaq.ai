/** Live browser check of the Community page, the Ambassador form and the paid live chat. STACK=CodaqDev npx tsx eval/ui-community.ts */
import { chromium, devices } from "playwright";
import { Harness } from "./harness.js";
import { artifact } from "./artifacts.js";
const h = new Harness(process.env.STACK ?? "CodaqDev");
const creds = h as unknown as { email: string; password: string };
const fail: string[] = [];
const check = (n: string, ok: boolean, d?: unknown) => (console.log(`${ok ? "PASS" : "FAIL"}  ${n}${d === undefined ? "" : `: ${JSON.stringify(d).slice(0, 160)}`}`), ok || fail.push(n));
try {
  await h.setup(1_000_000);
  const site = h.out.SiteUrl!;
  await h.api("PUT", "/me/onboarding", { step: "done" });
  const b = await chromium.launch();
  for (const [label, opts] of [["desktop", { viewport: { width: 1366, height: 860 } }], ["phone", { ...devices["Pixel 7"] }]] as const) {
    const p = await (await b.newContext(opts)).newPage();
    const errors: string[] = [];
    p.on("pageerror", (e) => errors.push(e.message));
    await p.goto(`${site}/community`);
    await p.getByRole("heading", { name: "Build with people who love building" }).waitFor({ timeout: 30_000 });
    check(`${label}: Discord link`, (await p.locator('a[href="https://discord.gg/7AzRW26UA"]').count()) >= 2);
    check(`${label}: Community links to the Ambassadors page (not the form)`, (await p.locator('a[href="/ambassadors"]').count()) >= 1 && (await p.locator("#apply").count()) === 0);
    await p.goto(`${site}/ambassadors`);
    await p.getByRole("heading", { name: "Become a Codaq Ambassador" }).first().waitFor({ timeout: 30_000 });
    check(`${label}: the program page has no form, only Apply now`, (await p.locator("form").count()) === 0 && (await p.getByRole("link", { name: "Apply now" }).count()) >= 1);
    await p.getByRole("link", { name: "Apply now" }).first().click();
    await p.waitForURL(/\/ambassadors\/apply/, { timeout: 20_000 });
    check(`${label}: the apply page shows no form while signed out`, (await p.locator("#apply form").count()) === 0);
    await p.locator("#apply").getByRole("button", { name: "Apply now" }).click();
    await p.waitForURL(/\/login\?members=1/, { timeout: 20_000 });
    check(`${label}: Apply sends you to sign in, with no sign-up link`, (await p.getByRole("link", { name: "Create an account" }).count()) === 0);
    await p.screenshot({ path: artifact(`ambassador-signin-${label}.png`) });
    await p.getByRole("button", { name: "Continue with Email" }).click();
    await p.getByLabel("Email").fill(creds.email);
    await p.getByLabel("Password", { exact: true }).fill(creds.password);
    await p.getByRole("button", { name: "Log in" }).click();
    await p.waitForURL(/\/ambassadors\/apply/, { timeout: 30_000 });
    const email = p.locator("#apply input[readonly]").first();
    await email.waitFor({ timeout: 20_000 });
    await p.waitForFunction(() => (document.querySelector("#apply input[readonly]") as HTMLInputElement | null)?.value.includes("@"), undefined, { timeout: 20_000 }).catch(() => undefined);
    await p.screenshot({ path: artifact(`community-form-${label}.png`), fullPage: false });
    check(`${label}: after login, back on the apply page with the form open and the email filled in`, (await email.inputValue()) === creds.email, await email.inputValue());
    await p.goto(`${site}/support`);
    await p.getByText("Live chat", { exact: true }).waitFor({ timeout: 20_000 });
    check(`${label}: paid plan sees the live chat on Support`, (await p.getByPlaceholder("Message the Codaq team…").count()) === 1);
    await p.screenshot({ path: artifact(`support-live-${label}.png`) });
    check(`${label}: no page errors`, errors.length === 0, errors.slice(0, 2));
    await p.context().close();
  }
  await b.close();
} finally {
  await h.teardown().catch(() => undefined);
}
console.log(fail.length ? `\n${fail.length} FAILED` : "\nALL PASSED");
process.exit(fail.length ? 1 : 0);

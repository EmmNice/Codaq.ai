/**
 * Live UI check (real Chromium, phone + desktop): sign-up / log-in cards, onboarding with resume
 * after a reload, light/dark/system themes, plan locks in the workspace switcher and model picker.
 *   STACK=CodaqDev npx tsx eval/ui-onboarding.ts   → screenshots in eval/results/ui-onboarding/
 */
import { mkdirSync } from "node:fs";
import { chromium, devices, type Page } from "playwright";
import { Harness } from "./harness.js";

const STACK = process.env.STACK ?? "CodaqDev";
const OUT = new URL("./results/ui-onboarding/", import.meta.url).pathname;
mkdirSync(OUT, { recursive: true });
const fail: string[] = [];
const check = (name: string, ok: boolean, detail?: unknown) => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail === undefined ? "" : `: ${JSON.stringify(detail).slice(0, 200)}`}`);
  if (!ok) fail.push(name);
};
const shot = (p: Page, n: string) => p.screenshot({ path: `${OUT}${n}.png` });

const h = new Harness(STACK);
const creds = h as unknown as { email: string; password: string };
try {
  await h.setup(1_000_000);
  // A brand-new Free account: no onboarding yet.
  const { DynamoDBClient } = await import("@aws-sdk/client-dynamodb");
  const { DynamoDBDocumentClient, UpdateCommand } = await import("@aws-sdk/lib-dynamodb");
  const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}));
  await ddb.send(new UpdateCommand({ TableName: h.out.TableName, Key: { PK: `USER#${h.sub}`, SK: "PROFILE" }, UpdateExpression: "SET #p = :f", ExpressionAttributeNames: { "#p": "plan" }, ExpressionAttributeValues: { ":f": "FREE" } }));
  const site = h.out.SiteUrl!;
  const browser = await chromium.launch();
  const errors: string[] = [];

  // ── Sign-up card ─────────────────────────────────────────────────────────
  const anon = await browser.newContext({ ...devices["Pixel 7"], colorScheme: "light" });
  const a = await anon.newPage();
  a.on("pageerror", (e) => errors.push(e.message));
  await a.goto(`${site}/signup`);
  await a.getByRole("heading", { name: "Create a Codaq account" }).waitFor();
  check("system theme follows the device (light)", (await a.evaluate(() => document.documentElement.dataset.theme)) === "light");
  await shot(a, "phone-signup-light");
  check("sign-up shows Google and Email first", (await a.getByRole("button", { name: "Continue with Google" }).count()) === 1 && (await a.getByRole("button", { name: "Continue with Email" }).count()) === 1);
  check("GitHub/X/Apple hidden until \"View more options\"", (await a.getByRole("button", { name: "Continue with GitHub" }).count()) === 0);
  await a.getByRole("button", { name: "View more options" }).click();
  check("\"View more options\" shows GitHub, X and Apple", ["GitHub", "X", "Apple"].every(Boolean) && (await a.getByRole("button", { name: /Continue with (GitHub|X|Apple)/ }).count()) === 3);
  await shot(a, "phone-signup-more");
  await a.getByRole("button", { name: "Continue with Google" }).click();
  check("an unconnected provider explains itself instead of failing", (await a.getByText(/coming soon/).count()) === 1);
  await a.getByRole("button", { name: "Continue with Email" }).click();
  await a.getByLabel("Email").fill("draft-person@example.com");
  await a.waitForTimeout(300);
  await a.reload();
  await a.getByLabel("Email").waitFor();
  check("an interrupted sign-up resumes with the email typed", (await a.getByLabel("Email").inputValue()) === "draft-person@example.com");
  await a.evaluate(() => localStorage.removeItem("codaq-signup-draft"));

  // ── Log in → onboarding ─────────────────────────────────────────────────
  const phone = await browser.newContext({ ...devices["Pixel 7"], colorScheme: "dark" });
  const p = await phone.newPage();
  p.on("pageerror", (e) => errors.push(e.message));
  await p.goto(`${site}/login`);
  await p.getByRole("heading", { name: "Log in to Codaq" }).waitFor();
  await shot(p, "phone-login-dark");
  await p.getByRole("button", { name: "Continue with Email" }).click();
  await p.getByLabel("Email").fill(creds.email);
  await p.getByLabel("Password", { exact: true }).fill(creds.password);
  await p.getByRole("button", { name: "Log in" }).click();
  await p.waitForURL(/\/onboarding$/, { timeout: 30_000 });
  check("a new account is taken to onboarding", p.url().endsWith("/onboarding"));
  await p.getByText("Let’s get started", { exact: false }).or(p.getByText("Let's get started", { exact: false })).first().waitFor();
  await shot(p, "phone-onboarding-welcome");
  await p.getByRole("button", { name: "Continue" }).click();
  await p.getByRole("heading", { name: /set up your account/ }).waitFor();
  await p.getByLabel("First name").fill("Ada");
  await p.getByLabel("Last name").fill("Lovelace");
  const uname = `ada${Date.now().toString(36)}`;
  await p.getByLabel("Username").fill(uname);
  await p.getByText("Available").waitFor({ timeout: 10_000 });
  await shot(p, "phone-onboarding-profile");
  await p.getByRole("button", { name: "Continue" }).click();
  await p.getByRole("heading", { name: "How did you hear about Codaq?" }).waitFor();
  await shot(p, "phone-onboarding-heard");
  await p.getByRole("option", { name: "YouTube" }).click();
  await p.getByRole("heading", { name: "What best describes you?" }).waitFor();
  // Network drop / closed tab: reopening continues at the same step.
  await p.reload();
  await p.getByRole("heading", { name: "What best describes you?" }).waitFor({ timeout: 20_000 });
  check("onboarding resumes at the step reached after a reload", true);
  await shot(p, "phone-onboarding-role");
  await p.getByRole("option", { name: "Developer" }).click();
  await p.getByRole("heading", { name: "Welcome to Codaq!" }).waitFor();
  await shot(p, "phone-onboarding-plan");
  await p.getByRole("tab", { name: /Yearly/ }).click();
  check("plan step: yearly shows a yearly price", (await p.getByText("/ year").count()) >= 1);
  await shot(p, "phone-onboarding-plan-yearly");
  await p.getByRole("button", { name: "Start building" }).click();
  await p.waitForURL(/\/home$/, { timeout: 20_000 });
  const me = (await h.api("GET", "/me")).body;
  check("finishing onboarding saves the answers", Boolean(me.onboardedAt) && me.username === uname && me.heardFrom === "YouTube" && me.role === "Developer" && me.name === "Ada Lovelace", { username: me.username, role: me.role });

  // ── Plan locks (Free) ──────────────────────────────────────────────────
  await p.getByRole("button", { name: "Open menu" }).click();
  const drawer = p.locator("aside").last();
  await drawer.getByRole("button", { name: /Personal workspace/ }).click();
  check("Free: \"Create workspace\" is locked with a PRO tag", (await drawer.getByText("PRO", { exact: true }).count()) === 1);
  await shot(p, "phone-workspace-locked");
  await p.keyboard.press("Escape");
  await p.goto(`${site}/home`);
  await p.locator("form").getByRole("button", { name: /Auto/ }).first().click();
  check("Free: Claude models are locked in the model picker", (await p.getByRole("option", { name: /Claude Opus 4\.6/ }).getAttribute("aria-disabled")) === "true");
  check("models waiting for AWS access are not in the picker", (await p.getByRole("option", { name: /5\.5|Fable|GPT-6/ }).count()) === 0);
  check("Free: OpenAI gpt-oss-120b is selectable", (await p.getByRole("option", { name: /gpt-oss/i }).getAttribute("aria-disabled")) === "false");
  await shot(p, "phone-model-locked");

  // ── Themes ──────────────────────────────────────────────────────────────
  const desk = await browser.newContext({ viewport: { width: 1440, height: 900 }, storageState: await phone.storageState() });
  const d = await desk.newPage();
  await d.goto(`${site}/settings?tab=appearance`);
  await d.getByRole("radio", { name: /Light/ }).first().click();
  check("choosing Light switches the theme", (await d.evaluate(() => document.documentElement.dataset.theme)) === "light");
  const bg = await d.evaluate(() => getComputedStyle(document.body).backgroundColor);
  check("light theme has a light background", /rgb\((2[3-5]\d), (2[3-5]\d), (2[3-5]\d)\)/.test(bg), bg);
  await shot(d, "desktop-settings-light");
  await d.goto(`${site}/projects`);
  await d.waitForTimeout(500);
  check("the theme choice is remembered across pages (no flash back to dark)", (await d.evaluate(() => document.documentElement.dataset.theme)) === "light");
  await shot(d, "desktop-library-light");
  await d.goto(`${site}/settings?tab=appearance`);
  await d.getByRole("radio", { name: /Dark/ }).first().click();
  check("choosing Dark switches back", (await d.evaluate(() => document.documentElement.dataset.theme)) === "dark");
  const loginDesk = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
  await loginDesk.goto(`${site}/signup`);
  await loginDesk.getByRole("heading", { name: "Create a Codaq account" }).waitFor();
  await shot(loginDesk, "desktop-signup");

  check("no uncaught page errors", errors.length === 0, errors.slice(0, 3));
  await browser.close();
} finally {
  await h.teardown();
}
console.log(fail.length ? `\nFAILED (${fail.length}): ${fail.join("; ")}` : "\nALL CHECKS PASSED");
process.exit(fail.length ? 1 : 0);

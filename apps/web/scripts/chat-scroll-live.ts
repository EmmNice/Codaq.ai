/**
 * Live browser check of the workspace chat's scrolling while Codaq builds:
 *  - it follows new output while you're at the bottom,
 *  - scroll up mid-build and it stays where you put it (no pulling you back down),
 *  - "Latest" takes you back down, and following resumes.
 *
 *   STACK=CodaqLab AWS_REGION=us-east-1 npx tsx scripts/chat-scroll-live.ts
 */
import { chromium } from "playwright";
import { Harness } from "../../../services/api/eval/harness";
import { mkdirSync } from "node:fs";
import { join } from "node:path";

/** Screenshots go to apps/web/scripts/output/ (gitignored). */
const artifact = (name: string) => (mkdirSync(join(process.cwd(), "scripts", "output"), { recursive: true }), join(process.cwd(), "scripts", "output", name));

const h = new Harness(process.env.STACK ?? "CodaqLab");
const fail: string[] = [];
const check = (name: string, ok: boolean, detail?: unknown) => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail === undefined ? "" : `: ${JSON.stringify(detail)}`}`);
  if (!ok) fail.push(name);
};

const browser = await chromium.launch({ args: ["--no-sandbox"] });
await h.setup(5_000_000);
try {
  const pid = await h.createProject("Scroll test");
  const { email, password } = h.snapshot();
  const site = h.out.SiteUrl.replace(/\/$/, "");
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  await page.goto(`${site}/login`);
  await page.getByRole("button", { name: "Continue with Email" }).click();
  await page.getByLabel("Email").fill(email);
  await page.locator('input[type="password"]').fill(password);
  await page.locator('form button[type="submit"]').first().click();
  await page.waitForURL((u) => !u.pathname.startsWith("/login"), { timeout: 60_000 });
  await page.goto(`${site}/workspace?p=${pid}`);

  // New accounts start in Plan mode (a plan, nothing built): switch it off to build.
  const planOn = page.getByTitle("Plan mode is on. Click to build directly.");
  await planOn.waitFor({ timeout: 60_000 }).then(() => planOn.click()).catch(() => undefined);
  const box = page.getByPlaceholder(/Describe your app|Ask for a change/);
  await box.waitFor({ timeout: 60_000 }).catch(async (e) => {
    await page.screenshot({ path: artifact("chat-scroll-fail.png") });
    console.log("URL", page.url(), "\n", (await page.locator("body").innerText()).slice(0, 800));
    throw e;
  });
  await box.fill("Build a landing page for a bakery with a hero, a menu of 8 items with prices, opening hours, reviews and a contact form.");
  await box.press("Enter");
  // First message: Codaq asks once how it should work (Ask first / Autonomous).
  const auto = page.getByRole("radio", { name: /Autonomous/ });
  await auto.waitFor({ timeout: 8_000 }).then(async () => {
    await auto.click();
    await page.getByRole("button", { name: "Continue" }).click();
  }).catch(() => undefined);
  await page.getByPlaceholder("Message Codaq while it works…").waitFor({ timeout: 90_000 }).catch(async (e) => {
    await page.screenshot({ path: artifact("chat-scroll-fail.png") });
    console.log("URL", page.url(), "\n", (await page.locator("body").innerText()).slice(0, 1200));
    throw e;
  });

  // The chat's scroll area: the overflow container holding the conversation.
  const scroller = page.locator("div.overflow-y-auto.px-4.py-5").first();
  const pos = () => scroller.evaluate((el) => ({ top: Math.round(el.scrollTop), max: el.scrollHeight - el.clientHeight }));

  // Let enough output build up to scroll.
  const t0 = Date.now();
  while (Date.now() - t0 < 240_000 && (await pos()).max < 400) await page.waitForTimeout(3_000);
  const before = await pos();
  check("the chat follows the build while you're at the bottom", before.max - before.top < 80, before);

  // Scroll up like a person would (mouse wheel), mid-build.
  await scroller.hover();
  await page.mouse.wheel(0, -350);
  await page.waitForTimeout(600);
  const up = await pos();
  check("scrolling up mid-build works", up.max - up.top > 200, up);
  check("a Latest button appears", await page.getByRole("button", { name: "Jump to the latest message" }).isVisible());

  // Wait while the build keeps adding output.
  await page.waitForTimeout(25_000);
  const later = await pos();
  check("it stays where you scrolled while new output arrives", Math.abs(later.top - up.top) < 5, { up, later });
  check("…and new output did arrive meanwhile (the test is meaningful)", later.max > up.max, { before: up.max, after: later.max });

  if (fail.length) throw new Error("scrolling is broken; skipping the Latest checks");
  await page.getByRole("button", { name: "Jump to the latest message" }).click();
  await page.waitForTimeout(400);
  const back = await pos();
  check("Latest takes you to the bottom", back.max - back.top < 80, back);
  await page.waitForTimeout(20_000);
  const follow = await pos();
  check("…and it follows the build again", follow.max - follow.top < 80, follow);
  await page.screenshot({ path: artifact("chat-scroll.png") });
} finally {
  await browser.close();
  await h.teardown();
}
console.log(fail.length ? `\n${fail.length} FAILED: ${fail.join("; ")}` : "\nALL PASSED");
process.exit(fail.length ? 1 : 0);

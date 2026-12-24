/**
 * The phone app's Build Board and Restore, rendered by react-native-web (API and WebSocket mocked,
 * no AI used), on a 390×844 phone screen: the same finished and running builds as verify-board.
 * Each button is pressed and the request or message it sends is checked; screenshots go to
 * out-verify/mobile-*.png.
 *
 *   MOBILE_WEB=<expo export --platform web output, built with EXPO_PUBLIC_HTTP_API_URL=http://127.0.0.1:8099/api>
 *   npm run verify:mobile-board
 */
import { createServer } from "node:http";
import { existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { extname, join } from "node:path";
import { chromium, type Page, type Route } from "playwright";
import { LONG, finishedTimeline, files, gen, liveTimeline, me, project } from "./board-fixtures";

const DIST = process.env.MOBILE_WEB;
if (!DIST || !existsSync(join(DIST, "index.html"))) throw new Error("Set MOBILE_WEB to the mobile app's web export");
const SHOTS = join(process.cwd(), "out-verify");
mkdirSync(SHOTS, { recursive: true });
const TYPES: Record<string, string> = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".png": "image/png", ".ttf": "font/ttf", ".ico": "image/x-icon" };
// Port 8099: the export was built against it. Unknown paths get the app (client-side routes).
const server = createServer((req, res) => {
  const path = decodeURIComponent((req.url ?? "/").split("?")[0]!);
  const hit = [join(DIST, path), join(DIST, `${path}.html`)].find((f) => f.startsWith(DIST) && existsSync(f) && statSync(f).isFile());
  const file = hit ?? join(DIST, "index.html");
  res.writeHead(200, { "content-type": TYPES[extname(file)] ?? "application/octet-stream" }).end(readFileSync(file));
});
await new Promise<void>((r) => server.listen(8099, "127.0.0.1", () => r()));
const ORIGIN = "http://127.0.0.1:8099";

const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
const exp = Math.floor(Date.now() / 1000) + 3600;
const jwt = (use: string) => `${b64({ alg: "RS256", kid: "test" })}.${b64({ sub: "u1", email: "ada@example.com", token_use: use, exp, iat: exp - 3600, "cognito:username": "u1", username: "u1" })}.sig`;

let failures = 0;
const check = (ok: boolean, label: string, detail?: unknown) => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${!ok && detail !== undefined ? `\n      ${JSON.stringify(detail).slice(0, 600)}` : ""}`);
  if (!ok) failures++;
};
const browser = await chromium.launch({ args: ["--no-sandbox"] });

async function open(scenario: "finished" | "live") {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  const resume = { type: "resume", projectId: "p1", generationId: "live1", prompt: "Add Stripe payments for the Pro plan", startedAt: new Date(Date.now() - 95_000).toISOString(), mode: "agent", stage: "generating", transcript: "", timeline: liveTimeline(), pending: [{ type: "permission_request", generationId: "live1", requestId: "r9", kind: "payments", title: "Add payments (stripe)", detail: "…" }] };
  await ctx.addInitScript(({ id, access, resume, live }) => {
    const k = "CognitoIdentityServiceProvider.testclient";
    localStorage.setItem(`${k}.LastAuthUser`, "u1");
    localStorage.setItem(`${k}.u1.idToken`, id);
    localStorage.setItem(`${k}.u1.accessToken`, access);
    localStorage.setItem(`${k}.u1.refreshToken`, "refresh");
    localStorage.setItem(`${k}.u1.clockDrift`, "0");
    localStorage.setItem("codaq:autonomy-chosen", "1");
    const sent: unknown[] = [];
    (window as unknown as { __sent: unknown[] }).__sent = sent;
    class FakeSocket {
      static OPEN = 1;
      readyState = 0;
      onopen: (() => void) | null = null;
      onmessage: ((e: { data: string }) => void) | null = null;
      onclose: (() => void) | null = null;
      onerror: (() => void) | null = null;
      constructor() {
        setTimeout(() => {
          this.readyState = 1;
          this.onopen?.();
        }, 20);
      }
      send(data: string) {
        const m = JSON.parse(data);
        sent.push(m);
        if (m.action === "subscribe") setTimeout(() => this.onmessage?.({ data: JSON.stringify(live ? resume : { type: "idle", projectId: m.projectId }) }), 20);
      }
      close() {
        this.readyState = 3;
      }
      addEventListener() {}
      removeEventListener() {}
    }
    (window as unknown as { WebSocket: unknown }).WebSocket = FakeSocket;
  }, { id: jwt("id"), access: jwt("access"), resume, live: scenario === "live" });
  const posts: { path: string; body: unknown }[] = [];
  await ctx.route(`${ORIGIN}/api/**`, async (route: Route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname.replace(/^\/api/, "");
    const json = (body: unknown, status = 200) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
    if (req.method() === "POST") posts.push({ path, body: req.postDataJSON?.() ?? null });
    if (path === "/app-config") return json({ message: "not here" }, 404);
    if (path === "/me") return json(me);
    if (path === "/projects") return json({ projects: [project] });
    if (path === "/workspaces") return json({ workspaces: [] });
    if (path === "/projects/p1") return json({ project, files, ...(scenario === "live" ? { active: { generationId: "live1", prompt: resume.prompt, startedAt: resume.startedAt } } : {}) });
    if (path === "/projects/p1/generations") return json({ generations: scenario === "live" ? [gen("g0", "Build me an app where people log in and view pictures.", 2, finishedTimeline())] : [gen("g0", "Start a photo app", 1, []), gen("g1", "Build me an app where people log in and view pictures.", 3, finishedTimeline())] });
    if (path.startsWith("/notifications")) return json({ notifications: [], unread: 0 });
    return json({ version: 4 });
  });
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(`${ORIGIN}/project/p1`);
  await page.getByTestId("build-board").last().waitFor({ timeout: 30_000 }).catch(async (e) => {
    await page.screenshot({ path: join(SHOTS, `mobile-debug-${scenario}.png`) });
    console.log("  page errors:", errors.slice(0, 3));
    throw e;
  });
  await page.waitForTimeout(800);
  check(errors.length === 0, `phone app (${scenario}): no page errors`, errors.slice(0, 3));
  return { page, posts };
}
const sent = (page: Page) => page.evaluate(() => (window as unknown as { __sent: Record<string, unknown>[] }).__sent);
/** Text that runs past the screen's right edge (nothing should: everything wraps). */
const offscreen = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll('[data-testid="build-board"] *, [data-testid="now-doing"] *')]
      .filter((el) => el.children.length === 0 && (el.textContent ?? "").trim().length > 3 && el.getBoundingClientRect().right > window.innerWidth + 1 && el.getBoundingClientRect().width > 0)
      .map((el) => (el.textContent ?? "").trim().slice(0, 60)),
  );
const tap = async (page: Page, text: string | RegExp, nth = 0) => {
  const el = page.getByText(text, { exact: typeof text === "string" }).nth(nth);
  await el.scrollIntoViewIfNeeded();
  await el.click();
};

try {
  // ── A finished build ──
  {
    const { page, posts } = await open("finished");
    const board = page.getByTestId("build-board").last();
    const text = await board.innerText();
    check(/Set up sign-in with Google/.test(text) && /Full-screen photo viewer/.test(text), "finished: one card per plan step");
    check(/check(s)? passed/.test(text) && /fixed 1 problem/.test(text), "finished: steps summed up in words, the fixed problem reads as fixed", text.slice(0, 300));
    check(!/\.jsx|GET \/api/.test(text), "finished: no file names or URLs in the simple view", text.match(/\S+\.jsx|GET \/api\S*/g));
    check(/All 4 checks passed/.test(text) && text.includes(LONG), "finished: summary says All 4 checks passed and shows the full sentence");
    check((await page.getByText("Checked: the app builds").count()) === 1, "finished: the build badge shows only on the reply without a board summary", await page.getByText("Checked: the app builds").count());
    check((await offscreen(page)).length === 0, "finished: nothing runs off the screen", await offscreen(page));
    await board.getByTestId("build-summary").scrollIntoViewIfNeeded();
    await page.screenshot({ path: join(SHOTS, "mobile-finished-summary.png") });
    await page.getByTestId("board-plan").last().scrollIntoViewIfNeeded();
    await page.screenshot({ path: join(SHOTS, "mobile-finished-steps.png") });

    await board.getByTestId("board-details-toggle").click();
    check(/Edited App\.jsx/.test(await board.innerText()), "finished: Show details brings back the file changes");
    await board.getByTestId("board-details-toggle").click();

    // Revert to here → confirm → POST checkpoints/…/restore
    await tap(page, "Revert to here");
    await tap(page, "Revert");
    await page.waitForTimeout(400);
    check(posts.some((p) => p.path === "/projects/p1/checkpoints/step-g1-p1/restore"), "finished: Revert to here restores that checkpoint", posts);

    // Restore on the earlier reply: more → Restore → confirm → POST restore/1
    const more = page.getByTestId("reply-more").first();
    await more.scrollIntoViewIfNeeded();
    await more.click();
    const restore = page.getByTestId("reply-restore").first();
    check(await restore.isVisible().catch(() => false), "Restore is offered on the earlier reply (under more)");
    if (await restore.isVisible().catch(() => false)) {
      await page.screenshot({ path: join(SHOTS, "mobile-restore-footer.png") });
      await restore.click();
      await page.waitForTimeout(300);
      await page.screenshot({ path: join(SHOTS, "mobile-restore-dialog.png") });
      await tap(page, "Restore", (await page.getByText("Restore", { exact: true }).count()) - 1);
      await page.waitForTimeout(400);
      check(posts.some((p) => p.path === "/projects/p1/restore/1"), "Restore asks first, then restores that version", posts);
    }
    check((await page.getByTestId("reply-restore").count()) === 1, "Restore is offered only on earlier replies, not the latest", await page.getByTestId("reply-restore").count());
    await page.context().close();
  }

  // ── A running build ──
  {
    const { page } = await open("live");
    const bar = page.getByTestId("now-doing");
    await bar.waitFor({ timeout: 10_000 }).catch(() => undefined);
    check(await bar.isVisible(), "live: now-doing bar is shown above the message box");
    const barText = (await bar.innerText().catch(() => "")) ?? "";
    check(/Installing what the app needs/.test(barText) && /Step 2 of 3/.test(barText) && !/npm/.test(barText), "live: now-doing speaks plainly", barText);
    check(/\b1m (2|3)\ds\b/.test(barText) && !/·\s*\d+m/.test(barText.split("Step")[0] ?? ""), "live: one timer (how long it has been building)", barText);
    check((await page.getByText("Stop", { exact: true }).count()) === 1, "live: one Stop button", await page.getByText("Stop", { exact: true }).count());
    check((await page.getByTestId("approval-card").count()) === 1, "live: the waiting approval is shown once, in full", await page.getByTestId("approval-card").count());
    check((await offscreen(page)).length === 0, "live: nothing runs off the screen", await offscreen(page));
    await page.getByTestId("approval-card").scrollIntoViewIfNeeded();
    await page.screenshot({ path: join(SHOTS, "mobile-live.png") });

    await tap(page, "Modify");
    await page.getByLabel("What to do instead").fill("Use Paystack instead of Stripe.");
    await tap(page, "Send change");
    await page.waitForTimeout(200);
    let s = await sent(page);
    check(s.some((m) => m.action === "permission" && m.requestId === "r9" && m.decision === "denied" && m.note === "Use Paystack instead of Stripe."), "live: Modify sends the decision with the note", s.filter((m) => m.action !== "subscribe"));

    await page.getByTestId("board-pause").click();
    s = await sent(page);
    check(s.some((m) => m.action === "board" && (m.control as { op?: string })?.op === "pause"), "live: Pause sends a pause");

    await tap(page, "Edit plan");
    await page.getByLabel("Step 3").fill("Test it on a phone and a laptop");
    await page.getByRole("button", { name: "Move up" }).nth(2).click();
    await tap(page, "Add step");
    await page.getByLabel("Step 4").fill("Add a short About page");
    await page.screenshot({ path: join(SHOTS, "mobile-plan-editor.png") });
    await tap(page, "Update plan");
    s = await sent(page);
    const plan = s.find((m) => m.action === "board" && (m.control as { op?: string })?.op === "plan") as { control: { steps: unknown[] } } | undefined;
    check(JSON.stringify(plan?.control.steps) === JSON.stringify([{ id: "p1", title: "Set up sign-in with Google" }, { id: "p3", title: "Test it on a phone and a laptop" }, { id: "p2", title: "Add Stripe payments for the Pro plan" }, { title: "Add a short About page" }]), "live: Edit plan sends the renamed, reordered and added steps", plan?.control.steps);

    // Open the running step's card (its title row is a button), then reject its file change.
    const stepCard = page.getByRole("button", { name: /^Add Stripe payments for the Pro plan/ }).first();
    await stepCard.scrollIntoViewIfNeeded();
    await stepCard.click();
    await tap(page, "Reject this change");
    await tap(page, "Reject change");
    await page.waitForTimeout(200);
    s = await sent(page);
    check(s.some((m) => m.action === "board" && (m.control as { op?: string; eventId?: string })?.op === "reject_edit" && (m.control as { eventId?: string }).eventId === "t-2"), "live: Reject this change sends that edit's id", s.filter((m) => m.action === "board"));
    await page.context().close();
  }
} finally {
  await browser.close();
  server.close();
}
console.log(failures ? `\n${failures} CHECK(S) FAILED` : "\nALL CHECKS PASSED");
process.exit(failures ? 1 : 0);

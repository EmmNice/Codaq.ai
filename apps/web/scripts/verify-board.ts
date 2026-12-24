/**
 * The Build Board in the real workspace page (static export in out/, API and WebSocket mocked, no AI
 * used): a finished build (simple view, details, summary) and a running one (now-doing bar, an
 * approval waiting, a plan to edit), at phone and desktop widths. Each button is pressed and the
 * message it sends is checked; screenshots go to out-verify/.
 *
 *   npm run build -w @codaq/web && npm run verify:board
 */
import { createServer } from "node:http";
import { existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { extname, join } from "node:path";
import { chromium, type Page, type Route } from "playwright";

const OUT = join(process.cwd(), "out");
const SHOTS = join(process.cwd(), "out-verify");
mkdirSync(SHOTS, { recursive: true });
const TYPES: Record<string, string> = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".svg": "image/svg+xml", ".txt": "text/plain", ".png": "image/png", ".webp": "image/webp", ".woff2": "font/woff2" };
const server = createServer((req, res) => {
  const path = decodeURIComponent((req.url ?? "/").split("?")[0]!);
  const file = [join(OUT, path), join(OUT, `${path}.html`), join(OUT, path, "index.html")].find((f) => f.startsWith(OUT) && existsSync(f) && statSync(f).isFile());
  if (!file) return void res.writeHead(404).end("not found");
  res.writeHead(200, { "content-type": TYPES[extname(file)] ?? "application/octet-stream" }).end(readFileSync(file));
});
await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
const ORIGIN = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

import { LONG, finishedTimeline, files, gen, liveTimeline, me, project } from "./board-fixtures";

const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
const exp = Math.floor(Date.now() / 1000) + 3600;
const jwt = (use: string) => `${b64({ alg: "RS256", kid: "test" })}.${b64({ sub: "u1", email: "ada@example.com", token_use: use, exp, iat: exp - 3600, "cognito:username": "u1", username: "u1" })}.sig`;

let failures = 0;
const consoleLog: string[] = [];
const check = (ok: boolean, label: string, detail?: unknown) => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${!ok && detail !== undefined ? `\n      ${JSON.stringify(detail).slice(0, 600)}` : ""}`);
  if (!ok) failures++;
};

const browser = await chromium.launch({ args: ["--no-sandbox"] });

async function open(width: number, scenario: "finished" | "live"): Promise<{ page: Page; posts: { path: string; body: unknown }[] }> {
  const ctx = await browser.newContext({ viewport: { width, height: width < 600 ? 844 : 900 }, deviceScaleFactor: 2 });
  const resume = { type: "resume", projectId: "p1", generationId: "live1", prompt: "Add Stripe payments for the Pro plan", startedAt: new Date(Date.now() - 95_000).toISOString(), mode: "agent", stage: "generating", transcript: "", timeline: liveTimeline(), pending: [{ type: "permission_request", generationId: "live1", requestId: "r9", kind: "payments", title: "Add payments (stripe)", detail: "…", expiresAt: new Date(Date.now() + 120_000).toISOString() }] };
  await ctx.addInitScript(({ id, access, resume, live }) => {
    if (window.top !== window) return;
    const k = "CognitoIdentityServiceProvider.testclient";
    localStorage.setItem(`${k}.LastAuthUser`, "u1");
    localStorage.setItem(`${k}.u1.idToken`, id);
    localStorage.setItem(`${k}.u1.accessToken`, access);
    localStorage.setItem(`${k}.u1.refreshToken`, "refresh");
    localStorage.setItem(`${k}.u1.clockDrift`, "0");
    localStorage.removeItem("codaq.board.details");
    window.addEventListener("unhandledrejection", (e) => console.error("UNHANDLED", String((e as PromiseRejectionEvent).reason?.stack ?? (e as PromiseRejectionEvent).reason).slice(0, 400)));
    // The editor's socket, answered like the server: subscribe → resume (a task running) or idle.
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
        if (m.action === "subscribe")
          setTimeout(() => {
            try {
              this.onmessage?.({ data: JSON.stringify(live ? resume : { type: "idle", projectId: m.projectId }) });
              console.log("MOCK sent", live ? "resume" : "idle");
            } catch (err) {
              console.error("MOCK handler threw", String(err));
            }
          }, 20);
      }
      close() {
        this.readyState = 3;
      }
      addEventListener() {}
      removeEventListener() {}
    }
    (window as unknown as { WebSocket: unknown }).WebSocket = FakeSocket;
  }, { id: jwt("id"), access: jwt("access"), resume, live: scenario === "live" });
  await ctx.route(`${ORIGIN}/config.json`, (r) => r.fulfill({ contentType: "application/json", body: JSON.stringify({ stage: "test", region: "us-east-1", userPoolId: "us-east-1_test", userPoolClientId: "testclient", httpApiUrl: `${ORIGIN}/api`, wsUrl: "ws://127.0.0.1:9/ws", appsUrl: "https://apps.test" }) }));
  const posts: { path: string; body: unknown }[] = [];
  await ctx.route(`${ORIGIN}/api/**`, async (route: Route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname.replace(/^\/api/, "");
    const json = (body: unknown) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body) });
    if (req.method() === "POST") posts.push({ path, body: req.postDataJSON?.() ?? null });
    if (path === "/me") return json(me);
    if (path === "/projects") return json({ projects: [project] });
    if (path === "/workspaces") return json({ workspaces: [] });
    if (path === "/projects/p1") return json({ project, files, ...(scenario === "live" ? { active: { generationId: "live1", prompt: "Add Stripe payments for the Pro plan", startedAt: resume.startedAt } } : {}) });
    if (path === "/projects/p1/generations") return json({ generations: scenario === "live" ? [gen("g0", "Build me an app where people log in and view pictures.", 2, finishedTimeline())] : [gen("g0", "Start a photo app", 1, []), gen("g1", "Build me an app where people log in and view pictures.", 3, finishedTimeline())] });
    if (path.startsWith("/notifications")) return json({ notifications: [], unread: 0 });
    return json({ version: 4 });
  });
  const page = await ctx.newPage();
  page.on("console", (m) => consoleLog.push(`${m.type()}: ${m.text()}`.slice(0, 200)));
  page.on("pageerror", (e) => check(false, `no page error (${scenario}, ${width}px)`, e.message));
  await page.goto(`${ORIGIN}/workspace?p=p1`);
  await page.getByTestId("build-board").last().waitFor({ timeout: 20_000 }).catch(async (e) => {
    await page.screenshot({ path: join(SHOTS, `debug-${scenario}-${width}.png`) });
    throw e;
  });
  await page.waitForTimeout(500);
  return { page, posts };
}
const sent = (page: Page) => page.evaluate(() => (window as unknown as { __sent: Record<string, unknown>[] }).__sent);
/** Elements in the board whose text is cut off (overflowing horizontally and clipped). */
const clipped = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll('[data-testid="build-board"] *, [data-testid="now-doing"] *')]
      .filter((el) => {
        const s = getComputedStyle(el);
        return el.children.length === 0 && (el.textContent ?? "").trim().length > 3 && el.scrollWidth > el.clientWidth + 1 && (s.overflow === "hidden" || s.overflowX === "hidden" || s.textOverflow === "ellipsis");
      })
      .map((el) => (el.textContent ?? "").trim().slice(0, 60)),
  );
const overflowX = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

try {
  for (const width of [390, 1280]) {
    const tag = width < 600 ? "phone" : "desktop";

    // ── A finished build ──
    {
      const { page, posts } = await open(width, "finished");
      const board = page.getByTestId("build-board").last();
      check((await board.locator("section[aria-label^='Step ']").count()) === 4, `${tag}: simple view shows one card per plan step`);
      const text = await board.innerText();
      check(/4 changes|3 changes|2 changes|1 change/.test(text) && /check(s)? passed/.test(text), `${tag}: steps are summed up in words (changes, checks passed)`, text.slice(0, 400));
      check(!/npm|\.jsx|GET \/api/.test(text.replace(/Show details/, "")), `${tag}: no file names, commands or URLs in the simple view`, text.match(/npm|\S+\.jsx|GET \/api\S*/g));
      check(/fixed 1 problem/.test(text), `${tag}: a problem that was fixed reads as "fixed 1 problem", not as an error`);
      check(/All 4 checks passed/.test(text), `${tag}: the summary says "All 4 checks passed"`);
      check(text.includes(LONG), `${tag}: the long summary sentence is shown in full`);
      check((await clipped(page)).length === 0, `${tag}: no board text is cut off`, await clipped(page));
      check((await overflowX(page)) <= 1, `${tag}: no sideways scrolling`, await overflowX(page));
      for (const label of ["Preview", "Publish", "Continue editing"]) check(await board.getByRole("button", { name: label }).isVisible(), `${tag}: summary has ${label}`);
      await page.screenshot({ path: join(SHOTS, `board-finished-simple-${tag}.png`), fullPage: false });
      await board.getByTestId("build-summary").screenshot({ path: join(SHOTS, `board-summary-${tag}.png`) });

      // Details on and off.
      await board.getByTestId("board-details-toggle").click();
      const detailed = await board.innerText();
      check(/Edited App\.jsx/.test(detailed) && /Retrying \(1\/3\)/.test(detailed), `${tag}: Show details brings back every file change and the retry`, detailed.slice(0, 300));
      await board.screenshot({ path: join(SHOTS, `board-finished-details-${tag}.png`) });
      await board.getByTestId("board-details-toggle").click();

      // One step opened in the simple view.
      await board.locator("section[aria-label^='Step 2']").getByRole("button").first().click();
      check(/Wrote GalleryPage\.jsx/.test(await board.locator("section[aria-label^='Step 2']").innerText()), `${tag}: tapping a step opens just that step's work`);

      // Revert to here (after the build): confirm dialog → POST checkpoints/…/restore.
      await board.getByRole("button", { name: "Revert to here" }).first().click();
      await page.getByRole("button", { name: "Revert", exact: true }).click();
      await page.waitForTimeout(300);
      check(posts.some((p) => p.path === "/projects/p1/checkpoints/step-g1-p1/restore"), `${tag}: Revert to here restores that checkpoint`, posts);

      // Restore an earlier version from the reply footer (web had it; the check guards the flow).
      const more = page.getByRole("button", { name: /more/i }).first();
      if (await more.isVisible().catch(() => false)) await more.click();
      const restore = page.getByRole("button", { name: /^Restore$/ }).first();
      if (await restore.isVisible().catch(() => false)) {
        await restore.click();
        await page.getByRole("button", { name: "Restore", exact: true }).last().click();
        await page.waitForTimeout(300);
        check(posts.some((p) => p.path === "/projects/p1/restore/1"), `${tag}: Restore on an earlier reply restores that version`, posts);
      } else check(false, `${tag}: Restore is offered on the earlier reply`);
      await page.context().close();
    }

    // ── A running build ──
    {
      const { page } = await open(width, "live");
      const board = page.getByTestId("build-board").last();
      const bar = page.getByTestId("now-doing");
      await bar.waitFor({ timeout: 8_000 }).catch(async () => {
        console.log("  socket got:", JSON.stringify(await sent(page)).slice(0, 300));
        console.log("  console:", JSON.stringify(consoleLog.slice(-8)));
      });
      check(await bar.isVisible(), `${tag}: the now-doing bar is pinned above the message box`);
      const barText = await bar.innerText();
      check(/Installing what the app needs/.test(barText) && /Step 2 of 3/.test(barText) && !/·.*·/.test(barText.split("\n")[0] ?? "") && /\b1m (2|3)\ds\b/.test(barText) && !/\d+h/.test(barText), `${tag}: now-doing speaks plainly ("Installing what the app needs", step 2 of 3)`, barText);
      check(!/npm install/.test(barText), `${tag}: no command in the now-doing bar`, barText);
      check(await bar.getByRole("button", { name: /Pause/ }).isVisible() && await bar.getByRole("button", { name: /Stop/ }).isVisible(), `${tag}: Pause and Stop are always visible`);
      const approval = board.getByRole("alertdialog");
      check(await approval.isVisible(), `${tag}: the waiting approval is shown in full in the simple view`);
      check((await page.getByRole("alertdialog").count()) === 1, `${tag}: only one approval card (no duplicate classic card)`, await page.getByRole("alertdialog").count());
      check((await clipped(page)).length === 0, `${tag}: no text cut off while building`, await clipped(page));
      check((await overflowX(page)) <= 1, `${tag}: no sideways scrolling while building`, await overflowX(page));
      console.log(`  bar at check: ${JSON.stringify(barText)} | at screenshot: ${JSON.stringify(await bar.innerText())}`);
      await page.screenshot({ path: join(SHOTS, `board-live-${tag}.png`), fullPage: false });

      // Modify → note goes with the decision.
      await approval.getByRole("button", { name: "Modify" }).click();
      await approval.getByRole("textbox").fill("Use Paystack instead of Stripe.");
      await approval.getByRole("button", { name: "Send change" }).click();
      await page.waitForTimeout(200);
      let s = await sent(page);
      check(s.some((m) => m.action === "permission" && m.requestId === "r9" && m.decision === "denied" && m.note === "Use Paystack instead of Stripe."), `${tag}: Modify sends the decision with the user's note`, s.filter((m) => m.action !== "subscribe"));

      // Pause.
      await bar.getByRole("button", { name: /Pause/ }).click();
      s = await sent(page);
      check(s.some((m) => m.action === "board" && (m.control as { op?: string })?.op === "pause"), `${tag}: Pause sends a pause to the running build`);

      // Edit the plan: rename, move and add a step.
      await board.getByRole("button", { name: "Edit plan" }).click();
      await board.getByLabel("Step 3").fill("Test it on a phone and a laptop");
      await board.getByRole("button", { name: "Move up" }).nth(2).click();
      await board.getByRole("button", { name: "Add step" }).click();
      await board.getByLabel("Step 4").fill("Add a short About page");
      await board.getByRole("button", { name: "Update plan" }).click();
      s = await sent(page);
      const plan = s.find((m) => m.action === "board" && (m.control as { op?: string })?.op === "plan") as { control: { steps: { id?: string; title: string }[] } } | undefined;
      check(JSON.stringify(plan?.control.steps) === JSON.stringify([{ id: "p1", title: "Set up sign-in with Google" }, { id: "p3", title: "Test it on a phone and a laptop" }, { id: "p2", title: "Add Stripe payments for the Pro plan" }, { title: "Add a short About page" }]), `${tag}: Edit plan sends the renamed, reordered and added steps`, plan?.control.steps);

      // Reject this change, from the step's details.
      await board.locator("section[aria-label^='Step 2']").getByRole("button").first().click();
      await board.getByRole("button", { name: "Reject this change" }).first().click();
      await page.getByRole("button", { name: "Reject change" }).click();
      await page.waitForTimeout(200);
      s = await sent(page);
      check(s.some((m) => m.action === "board" && (m.control as { op?: string; eventId?: string })?.op === "reject_edit" && (m.control as { eventId?: string }).eventId === "t-2"), `${tag}: Reject this change sends that edit's id`, s.filter((m) => m.action === "board"));
      await page.context().close();
    }
  }
} finally {
  await browser.close();
  server.close();
}
console.log(failures ? `\n${failures} CHECK(S) FAILED` : "\nALL CHECKS PASSED");
process.exit(failures ? 1 : 0);

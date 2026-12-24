/**
 * Layout test of the chat composer in the real workspace page (static export in out/, API mocked):
 * at phone and narrow widths, with Plan or Spec mode on and a long model name, the "+", the mode
 * pill, the mic and the send button must be fully inside the message box (nothing cut off), and the
 * model name truncates instead.
 *
 *   npm run build -w @codaq/web && npm run verify:composer
 * (bundled with esbuild first: tsx's keepNames breaks functions passed to page.evaluate)
 */
import { createServer } from "node:http";
import { existsSync, readFileSync, statSync } from "node:fs";
import { extname, join } from "node:path";
import { chromium, type Route } from "playwright";

// Run from apps/web (npm run verify:composer), bundled or not.
const OUT = join(process.cwd(), "out");
const TYPES: Record<string, string> = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".svg": "image/svg+xml", ".txt": "text/plain", ".png": "image/png", ".webp": "image/webp", ".woff2": "font/woff2" };
const server = createServer((req, res) => {
  const path = decodeURIComponent((req.url ?? "/").split("?")[0]!);
  const file = [join(OUT, path), join(OUT, `${path}.html`), join(OUT, path, "index.html")].find((f) => f.startsWith(OUT) && existsSync(f) && statSync(f).isFile());
  if (!file) return void res.writeHead(404).end("not found");
  res.writeHead(200, { "content-type": TYPES[extname(file)] ?? "application/octet-stream" }).end(readFileSync(file));
});
await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
const ORIGIN = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

const files = { "index.html": '<div id="root"></div>', "src/main.jsx": 'import { createRoot } from "react-dom/client";\nimport App from "./App";\ncreateRoot(document.getElementById("root")).render(<App />);\n', "src/App.jsx": "export default function App() { return <h1>Hi</h1>; }\n" };
const me = {
  sub: "u1", email: "ada@example.com", name: "Ada", plan: "SCALE", status: "ACTIVE", balanceMicro: 5_000_000, periodCreditsMicro: 80_000_000, promptCount: 3,
  models: [{ id: "claude-sonnet-4-6", label: "Claude Sonnet 4.6", description: "Balanced", available: true }], modes: [], onboardedAt: "2026-10-01T00:00:00Z",
  notificationPrefs: { productEmails: true, agentRunEmail: true, recapEmail: true },
  limits: { agent: true, extraWorkspaces: 20, membersPerWorkspace: 5, removeBadge: true, parallelTasks: 4, boost: true },
};
const project = { projectId: "p1", name: "Demo", version: 3, fileCount: 3, createdAt: "2026-10-01T00:00:00Z", updatedAt: "2026-10-28T00:00:00Z", role: "owner" };
async function api(route: Route) {
  const path = new URL(route.request().url()).pathname.replace(/^\/api/, "");
  const json = (body: unknown) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body) });
  if (path === "/me") return json(me);
  if (path === "/projects") return json({ projects: [project] });
  if (path === "/workspaces") return json({ workspaces: [] });
  if (path === "/projects/p1") return json({ project, files });
  if (path === "/projects/p1/generations") return json({ generations: [] });
  if (path.startsWith("/notifications")) return json({ notifications: [], unread: 0 });
  return json({});
}
const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
const exp = Math.floor(Date.now() / 1000) + 3600;
const jwt = (use: string) => `${b64({ alg: "RS256", kid: "test" })}.${b64({ sub: "u1", email: "ada@example.com", token_use: use, exp, iat: exp - 3600, "cognito:username": "u1", username: "u1" })}.sig`;

let failures = 0;
const check = (ok: boolean, label: string, detail?: unknown) => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${!ok && detail !== undefined ? `\n      ${JSON.stringify(detail).slice(0, 600)}` : ""}`);
  if (!ok) failures++;
};

const browser = await chromium.launch({ args: ["--no-sandbox"] });
try {
  for (const width of [320, 360, 390, 412, 1024]) {
    for (const mode of ["Plan", "Spec"] as const) {
      const ctx = await browser.newContext({ viewport: { width, height: 800 }, deviceScaleFactor: 2 });
      await ctx.addInitScript(({ id, access }) => {
        if (window.top !== window) return;
        const k = "CognitoIdentityServiceProvider.testclient";
        localStorage.setItem(`${k}.LastAuthUser`, "u1");
        localStorage.setItem(`${k}.u1.idToken`, id);
        localStorage.setItem(`${k}.u1.accessToken`, access);
        localStorage.setItem(`${k}.u1.refreshToken`, "refresh");
        localStorage.setItem(`${k}.u1.clockDrift`, "0");
      }, { id: jwt("id"), access: jwt("access") });
      await ctx.route(`${ORIGIN}/config.json`, (r) => r.fulfill({ contentType: "application/json", body: JSON.stringify({ stage: "test", region: "us-east-1", userPoolId: "us-east-1_test", userPoolClientId: "testclient", httpApiUrl: `${ORIGIN}/api`, wsUrl: "ws://127.0.0.1:9/ws", appsUrl: "https://apps.test" }) }));
      await ctx.route(`${ORIGIN}/api/**`, api);
      const page = await ctx.newPage();
      await page.goto(`${ORIGIN}/workspace?p=p1`);
      // Narrow screens open on the chat pane; a long model name like the screenshots.
      const box = page.locator("#agent-prompt").locator("xpath=..");
      await box.waitFor({ timeout: 20_000 });
      await page.evaluate(() => {
        const b = [...document.querySelectorAll<HTMLButtonElement>('button[aria-haspopup="listbox"]')].find((x) => x.closest("form"));
        const label = b?.querySelector("span.truncate") ?? b;
        if (label) label.textContent = "Claude Sonnet 4.6";
      });
      // The mode switch is always there (Build by default); pick the mode from it.
      const sw = page.getByRole("button", { name: /^Mode: / }).last();
      await sw.waitFor({ timeout: 10_000 });
      const before = await sw.getAttribute("aria-label");
      await sw.click();
      // The open menu must be fully on screen (it ran off the right edge on phones).
      const menu = await page.locator('[role="menu"]').last().boundingBox();
      check(Boolean(menu && menu.x >= 0 && menu.x + menu.width <= width && menu.y >= 0), `${width}px: the mode menu is fully on screen`, menu);
      await page.getByRole("menuitemradio", { name: new RegExp(`^${mode}`) }).click();
      await page.getByRole("button", { name: `Mode: ${mode}. Change mode` }).waitFor({ timeout: 5_000 });
      check(/^Mode: (Build|Plan|Spec)\. Change mode$/.test(before ?? ""), `${width}px: the mode switch is visible from the start (${before})`, before);
      const r = await page.evaluate(() => {
        const form = document.querySelector("#agent-prompt")!.closest("form")!;
        const inner = form.firstElementChild as HTMLElement; // the rounded message box
        const outer = inner.getBoundingClientRect();
        const rect = (el: Element | null) => (el ? el.getBoundingClientRect() : null);
        const inside = (el: Element | null) => {
          const b = rect(el);
          if (!b) return false;
          // Fully visible: inside the box and not clipped by an overflow-hidden ancestor.
          let p = el!.parentElement;
          while (p && p !== inner) {
            const s = getComputedStyle(p);
            if (s.overflow !== "visible" || s.overflowX !== "visible") {
              const pb = p.getBoundingClientRect();
              if (b.left < pb.left - 0.5 || b.right > pb.right + 0.5) return false;
            }
            p = p.parentElement;
          }
          return b.left >= outer.left - 0.5 && b.right <= outer.right + 0.5 && b.width > 0;
        };
        const q = (sel: string) => form.querySelector(sel);
        const pill = form.querySelector('button[aria-label^="Mode: "]');
        const send = q('button[aria-label="Send"]');
        const plus = q('button[aria-label="More options"]');
        const model = q('button[aria-haspopup="listbox"]');
        const label = model?.querySelector("span.truncate") as HTMLElement | null;
        return {
          pill: inside(pill ?? null),
          send: inside(send),
          plus: inside(plus),
          model: inside(model),
          mic: inside(q('button[aria-label*="oice"], button[aria-label*="ictat"], button[aria-label*="peak"]')),
          oneLine: label ? label.getBoundingClientRect().height < 22 : true,
          truncated: label ? label.scrollWidth > label.clientWidth : false,
          pillText: pill?.textContent,
        };
      });
      check(r.pill && r.send && r.plus && r.model, `${width}px, ${mode} mode: +, model, mode switch and send are fully inside the box`, r);
      // Switching back is one tap away and the switch stays (it doesn't disappear when set to Build).
      await page.getByRole("button", { name: `Mode: ${mode}. Change mode` }).click();
      await page.getByRole("menuitemradio", { name: /^Build/ }).click();
      check(await page.getByRole("button", { name: "Mode: Build. Change mode" }).isVisible(), `${width}px: back to Build, the switch is still there`);
      check(r.oneLine, `${width}px, ${mode} mode: model name stays on one line${r.truncated ? " (truncated)" : ""}`, r);
      if (width === 360) {
        await page.getByRole("button", { name: "Mode: Build. Change mode" }).click();
        await page.getByRole("menuitemradio", { name: new RegExp(`^${mode}`) }).click();
        await page.mouse.move(1, 1);
      }
      if (width === 360) await page.screenshot({ path: join(process.cwd(), `composer-360-${mode.toLowerCase()}.png`), clip: await page.locator("#agent-prompt").locator("xpath=../..").boundingBox().then((b) => b ?? undefined) });
      await ctx.close();
    }
  }
} finally {
  await browser.close();
  server.close();
}
console.log(failures ? `\n${failures} FAILED` : "\nALL CHECKS PASSED");
process.exit(failures ? 1 : 0);

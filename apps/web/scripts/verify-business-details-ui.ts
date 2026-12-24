/**
 * UI test of "ask first" business details in the real workspace page (static export in out/), with
 * the HTTP API mocked in the browser and a local WebSocket server playing the agent:
 *
 *  1. the agent asks → the details card shows a running countdown;
 *  2. typing holds the countdown (a hold message goes to the server); "Use these details" sends
 *     the values; the card closes when the agent confirms;
 *  3. "Keep building / Skip" sends skip;
 *  4. with no answer the countdown reaches 0 and the agent moves on (card closes);
 *  5. a project with placeholder details shows the banner above the preview; saving real values
 *     there rewrites only src/config/business.json (fewer placeholders) through PUT /files.
 *
 *   npm run build -w @codaq/web && npx tsx scripts/verify-business-details-ui.ts
 */
import { createServer } from "node:http";
import { existsSync, readFileSync, statSync } from "node:fs";
import { extname, join } from "node:path";
import { createRequire } from "node:module";
import { chromium, type Route } from "playwright";
import { BUSINESS_FILE, businessFileContent, readBusinessFile, withPlaceholders } from "@codaq/core";

const OUT = join(import.meta.dirname, "..", "out");
const TYPES: Record<string, string> = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".svg": "image/svg+xml", ".txt": "text/plain" };
const http = createServer((req, res) => {
  const path = decodeURIComponent((req.url ?? "/").split("?")[0]!);
  const file = [join(OUT, path), join(OUT, `${path}.html`), join(OUT, path, "index.html")].find((f) => f.startsWith(OUT) && existsSync(f) && statSync(f).isFile());
  if (!file) return void res.writeHead(404).end();
  res.writeHead(200, { "content-type": TYPES[extname(file)] ?? "application/octet-stream" }).end(readFileSync(file));
});
await new Promise<void>((r) => http.listen(0, "127.0.0.1", () => r()));
const ORIGIN = `http://127.0.0.1:${(http.address() as { port: number }).port}`;

// ── The agent, over a real WebSocket ─────────────────────────────────
type Scenario = { name: string; countdown: number };
const received: Record<string, unknown>[] = [];
let scenario: Scenario = { name: "answer", countdown: 15 };
let resolveAfterTimeout: NodeJS.Timeout | null = null;
// "ws" ships without types here; only this small surface is used.
type Sock = { send: (d: string) => void; on: (e: "message", f: (raw: unknown) => void) => void };
type Server = { on: (e: string, f: (ws: Sock) => void) => void; address: () => { port: number }; close: () => void };
const { WebSocketServer } = createRequire(import.meta.url)("ws") as { WebSocketServer: new (o: object) => Server };
const wss = new WebSocketServer({ port: 0, host: "127.0.0.1" });
await new Promise<void>((r) => wss.on("listening", () => r()));
const WS = `ws://127.0.0.1:${wss.address().port}`;
wss.on("connection", (ws: Sock) => {
  const send = (m: unknown) => ws.send(JSON.stringify(m));
  ws.on("message", (raw) => {
    const m = JSON.parse(String(raw)) as Record<string, unknown>;
    received.push(m);
    if (m.action === "subscribe") send({ type: "idle", projectId: m.projectId });
    if (m.action === "generate") {
      const gen = `g-${scenario.name}`;
      send({ type: "status", generationId: gen, stage: "generating", mode: "agent", modelLabel: "Claude Sonnet" });
      const expiresAt = new Date(Date.now() + scenario.countdown * 1000).toISOString();
      send({
        type: "details_request",
        generationId: gen,
        requestId: `req-${scenario.name}`,
        seconds: scenario.countdown,
        expiresAt,
        fields: [
          { key: "brandName", label: "Business name", hint: "e.g. Ada's Bakery", value: "" },
          { key: "address", label: "Address", hint: "Street, city", value: "" },
          { key: "phone", label: "Phone number", hint: "e.g. +44 20 7946 0000", value: "" },
          { key: "email", label: "Email", hint: "e.g. hello@yourbakery.com", value: "" },
          { key: "hours", label: "Opening hours", hint: "e.g. Mon–Sat 8:00–18:00", value: "" },
        ],
      });
      if (scenario.name === "timeout") resolveAfterTimeout = setTimeout(() => send({ type: "details_resolved", generationId: gen, requestId: "req-timeout", outcome: "timeout" }), scenario.countdown * 1000 + 500);
    }
    if (m.action === "details" && !m.hold) send({ type: "details_resolved", generationId: m.generationId, requestId: m.requestId, outcome: m.skip ? "skipped" : "provided" });
  });
});

// ── HTTP API mock ────────────────────────────────────────────────────
const APP = 'import business from "./config/business.json";\nexport default function App() { return <main className="p-6"><h1>{business.brandName}</h1><p>{business.phone}</p></main>; }\n';
const state = {
  version: 1,
  files: {
    "index.html": '<div id="root"></div>',
    "src/main.jsx": 'import { createRoot } from "react-dom/client";\nimport App from "./App";\ncreateRoot(document.getElementById("root")).render(<App />);\n',
    "src/App.jsx": APP,
    [BUSINESS_FILE]: businessFileContent(withPlaceholders({ brandName: "Crumb & Co" })),
  } as Record<string, string>,
  puts: [] as { files: Record<string, string>; baseVersion?: number }[],
};
const me = {
  sub: "u1", email: "ada@example.com", name: "Ada", plan: "SCALE", status: "ACTIVE", balanceMicro: 5_000_000, periodCreditsMicro: 80_000_000, promptCount: 3, models: [], modes: [], onboardedAt: "2026-10-01T00:00:00Z",
  limits: { agent: true, extraWorkspaces: 20, membersPerWorkspace: 5, removeBadge: true, parallelTasks: 4, boost: true }, capabilities: {},
};
const project = () => ({ projectId: "p1", name: "Bakery", version: state.version, fileCount: 4, createdAt: "2026-10-01T00:00:00Z", updatedAt: "2026-10-28T00:00:00Z", role: "owner" });
async function api(route: Route) {
  const req = route.request();
  const path = new URL(req.url()).pathname.replace(/^\/api/, "");
  const json = (status: number, body: unknown) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
  const m = req.method();
  if (m === "GET" && path === "/me") return json(200, me);
  if (m === "GET" && path === "/projects") return json(200, { projects: [project()] });
  if (m === "GET" && path === "/workspaces") return json(200, { workspaces: [] });
  if (m === "GET" && path === "/projects/p1") return json(200, { project: project(), files: state.files });
  if (m === "GET" && path === "/projects/p1/generations") return json(200, { generations: [] });
  if (m === "PUT" && path === "/projects/p1/files") {
    const body = req.postDataJSON() as { files: Record<string, string>; baseVersion?: number };
    state.puts.push(body);
    state.files = body.files;
    return json(200, { version: ++state.version });
  }
  if (path.startsWith("/notifications")) return json(200, { notifications: [], unread: 0 });
  return json(200, {});
}

const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
const exp = Math.floor(Date.now() / 1000) + 3600;
const jwt = (use: string) => `${b64({ alg: "RS256", kid: "t" })}.${b64({ sub: "u1", email: "ada@example.com", token_use: use, exp, iat: exp - 3600, "cognito:username": "u1" })}.sig`;

let failures = 0;
const check = (ok: boolean, label: string, detail?: unknown) => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${!ok && detail !== undefined ? `\n      ${JSON.stringify(detail).slice(0, 400)}` : ""}`);
  if (!ok) failures++;
};
const waitFor = async (cond: () => boolean, ms = 10_000) => {
  const end = Date.now() + ms;
  while (Date.now() < end && !cond()) await new Promise((r) => setTimeout(r, 100));
  return cond();
};

const browser = await chromium.launch({ args: ["--no-sandbox"] });
const ctx = await browser.newContext({ viewport: { width: 1500, height: 1000 } });
await ctx.addInitScript(
  ({ id, access }) => {
    if (window.top !== window) return;
    const k = "CognitoIdentityServiceProvider.testclient";
    localStorage.setItem(`${k}.LastAuthUser`, "u1");
    localStorage.setItem(`${k}.u1.idToken`, id);
    localStorage.setItem(`${k}.u1.accessToken`, access);
    localStorage.setItem(`${k}.u1.refreshToken`, "r");
    localStorage.setItem(`${k}.u1.clockDrift`, "0");
    localStorage.setItem("codaq:autonomy", "ask");
    localStorage.setItem("codaq:autonomy-chosen", "1");
  },
  { id: jwt("id"), access: jwt("access") },
);
await ctx.route(`${ORIGIN}/config.json`, (r) => r.fulfill({ contentType: "application/json", body: JSON.stringify({ stage: "test", region: "us-east-1", userPoolId: "us-east-1_test", userPoolClientId: "testclient", httpApiUrl: `${ORIGIN}/api`, wsUrl: WS, appsUrl: "https://apps.test" }) }));
await ctx.route(`${ORIGIN}/api/**`, api);
const page = await ctx.newPage();
const errors: string[] = [];
page.on("pageerror", (e) => errors.push(e.message));

const startTask = async (name: string, countdown = 15) => {
  scenario = { name, countdown };
  const box = page.getByLabel("Message Codaq");
  await box.fill("Build a website for my bakery in Covent Garden");
  await box.press("Enter");
  return page.getByRole("dialog", { name: "Your business details" });
};
const sent = (pred: (m: Record<string, unknown>) => boolean) => received.find(pred);

try {
  await page.goto(`${ORIGIN}/workspace?p=p1`);

  // 5 first: the banner for placeholders already in the project
  const banner = page.getByRole("status").filter({ hasText: "Placeholder details in use" });
  check(await banner.waitFor({ timeout: 20_000 }).then(() => true).catch(() => false), "banner above the preview lists the placeholder details");
  check(/address, phone number, email, opening hours/.test((await banner.textContent()) ?? ""), "it names exactly the placeholder fields", await banner.textContent());
  await banner.getByRole("button", { name: "Add real details" }).click();
  await banner.getByLabel("Address").fill("1 Neal Street, London WC2H");
  await banner.getByLabel("Phone number").fill("020 7946 0018");
  await banner.getByRole("button", { name: "Save details" }).click();
  check(await waitFor(() => state.puts.length === 1), "saving the banner form saves the project");
  const saved = state.puts[0]!;
  const biz = readBusinessFile(saved.files);
  check(biz?.details.address === "1 Neal Street, London WC2H" && biz.details.phone === "020 7946 0018" && biz.placeholders.join() === "email,hours", "only business.json changed: real values in, those fields no longer placeholders", biz);
  check(Object.keys(saved.files).every((f) => f === BUSINESS_FILE || saved.files[f] === state.files[f]) && saved.files["src/App.jsx"] === APP, "no other file changed");
  const preview = page.frameLocator('iframe[title="App preview"]');
  check(await preview.getByText("020 7946 0018").waitFor({ timeout: 20_000 }).then(() => true).catch(() => false), "the preview shows the real phone number (the app reads the config file)");
  check(/email, opening hours/.test((await banner.textContent()) ?? ""), "the banner now lists only what's left");

  // 1 + 2: countdown, hold on typing, answer
  const card = await startTask("answer");
  check(await card.waitFor({ timeout: 10_000 }).then(() => true).catch(() => false), "the agent's request shows the business details card");
  const t1 = Number(((await card.getByLabel(/seconds left/).textContent()) ?? "").replace(/\D/g, ""));
  await page.waitForTimeout(2200);
  const t2 = Number(((await card.getByLabel(/seconds left/).textContent()) ?? "").replace(/\D/g, ""));
  check(t1 >= 13 && t1 <= 15 && t2 <= t1 - 2, "the countdown runs", { t1, t2 });
  check((await card.getByRole("button", { name: "Use these details" }).isDisabled()) && (await card.getByRole("button", { name: "Keep building / Skip" }).isEnabled()), "Use these details needs a value; Keep building / Skip is always available");
  await card.getByLabel("Business name").fill("Crumb & Co");
  check(await waitFor(() => Boolean(sent((m) => m.action === "details" && m.hold === true))), "typing tells the agent to hold the countdown");
  check(/paused/.test((await card.getByLabel(/seconds left/).textContent()) ?? ""), "the card shows the countdown is paused");
  await card.getByLabel("Phone number").fill("020 7946 0018");
  await card.getByRole("button", { name: "Use these details" }).click();
  const answer = await waitFor(() => Boolean(sent((m) => m.action === "details" && m.requestId === "req-answer" && !m.hold))).then(() => sent((m) => m.action === "details" && m.requestId === "req-answer" && !m.hold));
  check(JSON.stringify(answer?.values) === JSON.stringify({ brandName: "Crumb & Co", phone: "020 7946 0018" }), "the answer carries only the filled-in values", answer);
  check(await card.waitFor({ state: "detached", timeout: 5_000 }).then(() => true).catch(() => false), "the card closes when the agent confirms");

  // 3: skip
  await page.getByRole("button", { name: "Stop" }).click().catch(() => undefined);
  await page.goto(`${ORIGIN}/workspace?p=p1`);
  const card2 = await startTask("skip");
  await card2.waitFor({ timeout: 10_000 });
  await card2.getByRole("button", { name: "Keep building / Skip" }).click();
  check(await waitFor(() => Boolean(sent((m) => m.action === "details" && m.requestId === "req-skip" && m.skip === true))), "Keep building / Skip sends skip");
  check(await card2.waitFor({ state: "detached", timeout: 5_000 }).then(() => true).catch(() => false), "and the card closes");

  // 4: timeout
  await page.goto(`${ORIGIN}/workspace?p=p1`);
  const card3 = await startTask("timeout", 3);
  await card3.waitFor({ timeout: 10_000 });
  await page.waitForTimeout(3300);
  check(/^0s$/.test(((await card3.getByLabel(/seconds left/).textContent().catch(() => "0s")) ?? "").trim()) || !(await card3.isVisible()), "the countdown reaches 0");
  check(await card3.waitFor({ state: "detached", timeout: 5_000 }).then(() => true).catch(() => false), "with no answer the agent moves on and the card closes");
  check(!sent((m) => m.action === "details" && m.requestId === "req-timeout"), "nothing was sent for the unanswered request");
  check(errors.length === 0, "no page errors", errors);
} finally {
  if (resolveAfterTimeout) clearTimeout(resolveAfterTimeout);
  await browser.close();
  wss.close();
  http.close();
}
console.log(failures ? `\n${failures} check(s) failed` : "\nAsk-first business details verified in the workspace");
process.exit(failures ? 1 : 0);

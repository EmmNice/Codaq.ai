/**
 * UI test of the visual editor and Figma import in the real workspace page (the static export in
 * out/, after `npm run build -w @codaq/web`), with the Codaq API mocked in the browser:
 *
 *   select an element in the preview → change padding in the inspector → the save is a PUT of the
 *   patched source with baseVersion → the preview shows it → undo saves the original → text edit →
 *   a 409 from the server shows a conflict notice and reloads → computed classes are refused →
 *   Import from Figma posts the link with the project and version → Integrations shows Figma.
 *
 *   npm run build -w @codaq/web && npx tsx scripts/verify-workspace-ui.ts
 */
import { createServer } from "node:http";
import { existsSync, readFileSync, statSync } from "node:fs";
import { extname, join } from "node:path";
import { chromium, type Route } from "playwright";

const OUT = join(import.meta.dirname, "..", "out");
const TYPES: Record<string, string> = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".svg": "image/svg+xml", ".txt": "text/plain", ".png": "image/png", ".webp": "image/webp", ".woff2": "font/woff2" };
const server = createServer((req, res) => {
  const path = decodeURIComponent((req.url ?? "/").split("?")[0]!);
  const candidates = [join(OUT, path), join(OUT, `${path}.html`), join(OUT, path, "index.html")];
  const file = candidates.find((f) => f.startsWith(OUT) && existsSync(f) && statSync(f).isFile());
  if (!file) {
    res.writeHead(404).end("not found");
    return;
  }
  res.writeHead(200, { "content-type": TYPES[extname(file)] ?? "application/octet-stream" }).end(readFileSync(file));
});
await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
const port = (server.address() as { port: number }).port;
const ORIGIN = `http://127.0.0.1:${port}`;

const APP = `export default function App() {
  return (
    <main className="flex flex-col gap-4 p-6">
      <h1 className="text-3xl font-bold">Hello Codaq</h1>
      <section className={["rounded", "border"].join(" ")}>Computed classes</section>
    </main>
  );
}
`;
const state = {
  version: 3,
  files: {
    "index.html": '<div id="root"></div>',
    "package.json": '{"dependencies":{"react":"18.3.1","react-dom":"18.3.1"}}',
    "src/main.jsx": 'import { createRoot } from "react-dom/client";\nimport App from "./App";\ncreateRoot(document.getElementById("root")).render(<App />);\n',
    "src/App.jsx": APP,
  } as Record<string, string>,
  puts: [] as { files: Record<string, string>; baseVersion?: number }[],
  conflictNext: false,
  figma: [] as Record<string, unknown>[],
  figmaLimited: false,
  sent: [] as Record<string, unknown>[],
  projectLoads: 0,
};

const me = {
  sub: "u1", email: "ada@example.com", name: "Ada", plan: "SCALE", status: "ACTIVE", balanceMicro: 5_000_000, periodCreditsMicro: 80_000_000, promptCount: 3,
  models: [], modes: [], onboardedAt: "2026-10-01T00:00:00Z", notificationPrefs: { productEmails: true, agentRunEmail: true, recapEmail: true },
  limits: { agent: true, extraWorkspaces: 20, membersPerWorkspace: 5, removeBadge: true, parallelTasks: 4, boost: true },
  capabilities: { visualEditor: true, figmaImport: true },
};
const project = () => ({ projectId: "p1", name: "Demo", version: state.version, fileCount: Object.keys(state.files).length, createdAt: "2026-10-01T00:00:00Z", updatedAt: "2026-10-28T00:00:00Z", role: "owner" });

async function api(route: Route) {
  const req = route.request();
  const url = new URL(req.url());
  const path = url.pathname.replace(/^\/api/, "");
  const json = (status: number, body: unknown) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
  const m = req.method();
  if (m === "GET" && path === "/me") return json(200, me);
  if (m === "GET" && path === "/projects") return json(200, { projects: [project()] });
  if (m === "GET" && path === "/workspaces") return json(200, { workspaces: [] });
  if (m === "GET" && path === "/projects/p1") {
    state.projectLoads++;
    return json(200, { project: project(), files: state.files });
  }
  if (m === "GET" && path === "/projects/p1/generations") return json(200, { generations: [] });
  if (m === "PUT" && path === "/projects/p1/files") {
    const body = req.postDataJSON() as { files: Record<string, string>; baseVersion?: number };
    state.puts.push(body);
    if (state.conflictNext || body.baseVersion !== state.version) {
      state.conflictNext = false;
      state.version++; // someone else saved
      return json(409, { error: "VERSION_CONFLICT", message: "This project changed somewhere else." });
    }
    state.files = body.files;
    state.version++;
    return json(200, { version: state.version });
  }
  if (m === "POST" && path === "/import/figma") {
    const body = req.postDataJSON() as Record<string, unknown>;
    state.figma.push(body);
    if (state.figmaLimited) return json(429, { error: "FIGMA_RATE_LIMITED", message: "Figma isn't allowing more API reads of this file until about 4 days from now. Files on Figma's free Starter plan allow only a few reads per month.", details: { retryAfterSec: 345600, fallback: "screenshot" } });
    state.files = { ...state.files, "src/figma/PricingCard.tsx": "export default function PricingCard() { return <div className=\"flex flex-col gap-4\">Pro</div>; }\n" };
    state.version++;
    return json(200, { project: { projectId: "p1", name: "Demo", version: state.version }, mode: "component", component: "PricingCard", path: "src/figma/PricingCard.tsx", warnings: [], stats: { nodes: 12, textNodes: 4, vectors: 1, absolute: 0, inferredStacks: 0 } });
  }
  if (m === "GET" && path === "/integrations") return json(200, { connected: [], available: [] });
  if (m === "POST" && path === "/attachments") return json(200, { id: "att-1", uploadUrl: `${new URL(req.url()).origin}/upload/att-1` });
  if (m === "GET" && path.startsWith("/notifications")) return json(200, { notifications: [], unread: 0 });
  return json(200, {});
}

const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
const exp = Math.floor(Date.now() / 1000) + 3600;
const jwt = (use: string) => `${b64({ alg: "RS256", kid: "test" })}.${b64({ sub: "u1", email: "ada@example.com", token_use: use, exp, iat: exp - 3600, "cognito:username": "u1", username: "u1" })}.sig`;
const CLIENT = "testclient";

let failures = 0;
const check = (ok: boolean, label: string, detail?: unknown) => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${!ok && detail !== undefined ? `\n      ${JSON.stringify(detail).slice(0, 500)}` : ""}`);
  if (!ok) failures++;
};
const waitFor = async (cond: () => boolean, ms = 10_000) => {
  const end = Date.now() + ms;
  while (Date.now() < end && !cond()) await new Promise((r) => setTimeout(r, 100));
  return cond();
};

const browser = await chromium.launch({ args: ["--no-sandbox"] });
const ctx = await browser.newContext({ viewport: { width: 1600, height: 1000 } });
await ctx.addInitScript(
  ({ client, id, access }) => {
    if (window.top !== window) return; // the sandboxed preview has no storage
    const k = `CognitoIdentityServiceProvider.${client}`;
    localStorage.setItem(`${k}.LastAuthUser`, "u1");
    localStorage.setItem(`${k}.u1.idToken`, id);
    localStorage.setItem(`${k}.u1.accessToken`, access);
    localStorage.setItem(`${k}.u1.refreshToken`, "refresh");
    localStorage.setItem(`${k}.u1.clockDrift`, "0");
  },
  { client: CLIENT, id: jwt("id"), access: jwt("access") },
);
await ctx.route(`${ORIGIN}/config.json`, (r) => r.fulfill({ contentType: "application/json", body: JSON.stringify({ stage: "test", region: "us-east-1", userPoolId: "us-east-1_test", userPoolClientId: CLIENT, httpApiUrl: `${ORIGIN}/api`, wsUrl: "ws://127.0.0.1:9/ws", appsUrl: "https://apps.test" }) }));
await ctx.route(`${ORIGIN}/api/**`, api);
await ctx.route(`${ORIGIN}/upload/**`, (r) => r.fulfill({ status: 200, body: "" }));
const page = await ctx.newPage();
const pageErrors: string[] = [];
page.on("pageerror", (e) => pageErrors.push(e.message));

try {
  await page.goto(`${ORIGIN}/workspace?p=p1`);
  const toggle = page.getByRole("button", { name: "Edit visually" });
  check(await toggle.waitFor({ timeout: 20_000 }).then(() => true).catch(() => false), "workspace shows the Edit visually toggle when the capability is on");
  await toggle.click();
  const preview = page.frameLocator('iframe[title="App preview"]');
  await preview.getByText("Hello Codaq").waitFor({ timeout: 30_000 });
  await preview.getByText("Hello Codaq").click();
  const inspector = page.getByRole("complementary", { name: "Visual editor" });
  check(await inspector.getByText("<h1>").waitFor({ timeout: 10_000 }).then(() => true).catch(() => false), "clicking the heading selects <h1> in the inspector");
  check(await inspector.getByText("src/App.jsx:4").isVisible(), "the inspector shows the source location (file:line)");

  // padding → targeted patch → guarded save
  await inspector.getByLabel("Padding", { exact: true }).selectOption("p-8");
  check(await waitFor(() => state.puts.length === 1), "changing padding saves the project");
  const put = state.puts[0];
  check(put?.baseVersion === 3 && put.files["src/App.jsx"] === APP.replace('className="text-3xl font-bold"', 'className="text-3xl font-bold p-8"'), "the save is the exact one-attribute source patch with baseVersion", put && { baseVersion: put.baseVersion, app: put.files["src/App.jsx"] });
  const pad = await waitFor(() => true).then(() => preview.locator("#root h1").evaluate((el) => getComputedStyle(el).paddingTop).catch(() => ""));
  await page.waitForTimeout(1500);
  const pad2 = await preview.locator("#root h1").evaluate((el) => getComputedStyle(el).paddingTop).catch(() => "");
  check(pad2 === "32px", "the rebuilt preview shows the new padding", { pad, pad2 });

  // undo
  await page.getByRole("button", { name: "Undo visual change" }).click();
  check(await waitFor(() => state.puts.length === 2), "undo saves again");
  check(state.puts[1]?.files["src/App.jsx"] === APP && state.puts[1]?.baseVersion === 4, "undo restores the original source, based on the new version", state.puts[1] && { v: state.puts[1].baseVersion });

  // text edit (re-select after the rebuild)
  await page.waitForTimeout(1200);
  await preview.getByText("Hello Codaq").click();
  await inspector.getByLabel("Element text").fill("Welcome {friends}");
  await inspector.getByRole("button", { name: "Apply text" }).click();
  check(await waitFor(() => state.puts.length === 3), "text edit saves");
  check(Boolean(state.puts[2]?.files["src/App.jsx"]?.includes('<h1 className="text-3xl font-bold">{"Welcome {friends}"}</h1>')), "text is written as an escaped JSX string", state.puts[2]?.files["src/App.jsx"]);

  // conflict
  await page.waitForTimeout(1200);
  await preview.locator("#root h1").click();
  state.conflictNext = true;
  const loadsBefore = state.projectLoads;
  await inspector.getByLabel("Size", { exact: true }).selectOption("text-4xl");
  const notice = page.getByText(/changed somewhere else/);
  check(await notice.first().waitFor({ timeout: 10_000 }).then(() => true).catch(() => false), "a 409 shows the conflict notice");
  check(await waitFor(() => state.projectLoads > loadsBefore), "and reloads the latest version (nothing overwritten)");

  // computed classes are refused
  await page.waitForTimeout(1500);
  await preview.getByText("Computed classes").click();
  check(await inspector.getByText(/computed in code/).waitFor({ timeout: 10_000 }).then(() => true).catch(() => false), "an element with computed classes can't be restyled visually (Ask Codaq instead)");

  // Figma import
  await page.getByRole("button", { name: "Import from Figma" }).click();
  await page.getByLabel("Frame link").fill("https://www.figma.com/design/AbCdEf1234567890/App?node-id=1-2");
  await page.getByRole("dialog").getByRole("button", { name: "Import" }).click();
  check(await waitFor(() => state.figma.length === 1), "Import from Figma posts the link");
  check(state.figma[0]?.projectId === "p1" && typeof state.figma[0]?.baseVersion === "number", "with the project and its version", state.figma[0]);
  check(await page.getByText(/Imported the design as src\/figma\/PricingCard\.tsx/).first().waitFor({ timeout: 10_000 }).then(() => true).catch(() => false), "the workspace reports the imported component");

  // Figma's limit (free Starter plan): the dialog offers building from a screenshot instead
  state.figmaLimited = true;
  await page.getByRole("button", { name: "Import from Figma" }).click();
  await page.getByLabel("Frame link").fill("https://www.figma.com/design/AbCdEf1234567890/App?node-id=1-2");
  await page.getByRole("dialog").getByRole("button", { name: "Import" }).click();
  check(await page.getByText(/Starter plan allow only a few reads/).first().waitFor({ timeout: 10_000 }).then(() => true).catch(() => false), "Figma's rate limit is explained in plain words");
  await page.getByLabel("Screenshot of the Figma frame").setInputFiles({ name: "frame.png", mimeType: "image/png", buffer: Buffer.from("89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8ffff3f0005fe02fea7d6a3a70000000049454e44ae426082", "hex") });
  const build = page.getByRole("button", { name: "Build from screenshot" });
  check(await build.isEnabled({ timeout: 10_000 }).catch(() => false) || (await page.waitForTimeout(1500), await build.isEnabled()), "the screenshot uploads and Build from screenshot is enabled");
  await build.click();
  check(await page.getByRole("dialog", { name: /Import from Figma/ }).count().then((n) => n === 0), "the dialog closes and hands the screenshot to the agent");
  state.figmaLimited = false;

  // Integrations
  await page.goto(`${ORIGIN}/integrations`);
  check(await page.getByRole("button", { name: "Connect Figma" }).waitFor({ timeout: 15_000 }).then(() => true).catch(() => false), "Integrations offers Figma (personal access token)");
  check(pageErrors.length === 0, "no page errors in the editor", pageErrors);

  // Capabilities off (dev/prod default): no visual editor, no Figma, preview as before.
  me.capabilities = { visualEditor: false, figmaImport: false };
  await page.goto(`${ORIGIN}/workspace?p=p1`);
  await page.frameLocator('iframe[title="App preview"]').getByText("Computed classes").waitFor({ timeout: 30_000 });
  check((await page.getByRole("button", { name: "Edit visually" }).count()) === 0 && (await page.getByRole("button", { name: "Import from Figma" }).count()) === 0, "with the capabilities off, neither control is shown");
  check((await page.frameLocator('iframe[title="App preview"]').locator("[data-codaq-loc]").count()) === 0, "with the capabilities off, the preview has no source attributes");
} finally {
  await browser.close();
  server.close();
}
console.log(failures ? `\n${failures} check(s) failed` : "\nWorkspace visual editor UI verified");
process.exit(failures ? 1 : 0);

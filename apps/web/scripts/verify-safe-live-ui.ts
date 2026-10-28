/**
 * UI test of safe drafts, live edits and the progressive preview in the real workspace page (the
 * static export in out/), with the Codaq API mocked in the browser and the WebSocket served by a
 * local server that plays the agent:
 *
 *   progressive preview: a checkpoint that builds replaces the preview without losing the scroll
 *   position or stored data → a checkpoint that crashes, then one that doesn't build, leave the
 *   last working preview on screen → an identical checkpoint doesn't reload the preview
 *   live edits: the editor stays editable while the agent works → the save is the task's start
 *   version plus the edit (never the agent's unsaved work) → after the agent saved, a refused save
 *   is rebased onto its version with the user's file kept
 *   drafts: a held result shows the draft banner and doesn't trigger an automatic fix → Preview
 *   draft / Back to current → Keep fixing sends the draft id → Apply anyway confirms and applies →
 *   Discard deletes → with the capabilities off there is no banner.
 *
 *   npm run build -w @codaq/web && npx tsx scripts/verify-safe-live-ui.ts
 */
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { existsSync, readFileSync, statSync } from "node:fs";
import { extname, join } from "node:path";
import { chromium, type Frame, type Page, type Route } from "playwright";

const require = createRequire(import.meta.url);
// Minimal shape of the "ws" package (it ships no types here).
interface Socket {
  send(data: string): void;
  on(event: "message", fn: (raw: unknown) => void): void;
}
interface SocketServer {
  on(event: "listening", fn: () => void): void;
  on(event: "connection", fn: (ws: Socket) => void): void;
  address(): unknown;
  close(): void;
}
const { WebSocketServer } = require("ws") as { WebSocketServer: new (opts: { port: number; host: string }) => SocketServer };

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
const ORIGIN = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

// ── The agent, over a local WebSocket ──
const wss = new WebSocketServer({ port: 0, host: "127.0.0.1" });
await new Promise<void>((r) => wss.on("listening", () => r()));
const WS_URL = `ws://127.0.0.1:${(wss.address() as { port: number }).port}/live`;
const received: Record<string, unknown>[] = [];
let client: Socket | null = null;
wss.on("connection", (ws) => {
  client = ws;
  ws.on("message", (raw) => {
    const m = JSON.parse(String(raw)) as Record<string, unknown>;
    received.push(m);
    if (m.action === "subscribe") ws.send(JSON.stringify({ type: "idle", projectId: "p1" }));
  });
});
const toEditor = (m: Record<string, unknown>) => client?.send(JSON.stringify(m));

// ── The app ──
const page = (heading: string, extra = "") => `import { useState } from "react";
import { TAGLINE } from "./copy.js";
export default function App() {
  const [n, setN] = useState(() => Number(localStorage.getItem("count") || 0));
  ${extra}
  return (
    <main style={{ minHeight: 4000 }} className="p-6">
      <h1>${heading}</h1>
      <p>{TAGLINE}</p>
      <button onClick={() => { localStorage.setItem("count", String(n + 1)); setN(n + 1); }}>Add</button>
      <p>Count: {n}</p>
    </main>
  );
}
`;
const base = (heading: string, extra = "") => ({
  "index.html": '<div id="root"></div>',
  "package.json": '{"dependencies":{"react":"18.3.1","react-dom":"18.3.1"}}',
  "src/main.jsx": 'import { createRoot } from "react-dom/client";\nimport App from "./App";\ncreateRoot(document.getElementById("root")).render(<App />);\n',
  "src/copy.js": 'export const TAGLINE = "Fresh bread daily";\n',
  "src/App.jsx": page(heading, extra),
});
const V3 = base("Hello bakery");
const CHECKPOINTS: Record<number, Record<string, string>> = {
  1: base("Step one"),
  2: base("Step two crashes", 'throw new Error("half-written component");'),
  3: { ...base("x"), "src/App.jsx": "export default function App() { return <h1>; }" },
  4: base("Step one"),
};
const AGENT_SAVED = base("Agent finished");
const DRAFT_FILES = base("Draft heading");

const now = "2026-10-28T10:00:00Z";
const state = {
  version: 3,
  files: V3 as Record<string, string>,
  puts: [] as { files: Record<string, string>; baseVersion?: number }[],
  draftGets: [] as string[],
  applies: [] as string[],
  deletes: [] as string[],
  drafts: [] as Record<string, unknown>[],
};
const draft = (draftId: string, kind: "failed" | "interrupted", failures: string[]) => ({ draftId, projectId: "p1", generationId: "g1", kind, baseVersion: 3, failures, changed: ["src/App.jsx"], prompt: "Add a menu page", createdAt: now, updatedAt: now, seq: 3 });

const me = {
  sub: "u1", email: "ada@example.com", name: "Ada", plan: "SCALE", status: "ACTIVE", balanceMicro: 5_000_000, periodCreditsMicro: 80_000_000, promptCount: 3,
  models: [], modes: [], onboardedAt: "2026-10-01T00:00:00Z", notificationPrefs: { productEmails: true, agentRunEmail: true, recapEmail: true },
  limits: { agent: true, extraWorkspaces: 20, membersPerWorkspace: 5, removeBadge: true, parallelTasks: 4, boost: true },
  capabilities: { visualEditor: true, figmaImport: false, safeDrafts: true, liveEdits: true, livePreview: true } as Record<string, boolean>,
};
const project = () => ({ projectId: "p1", name: "Bakery", version: state.version, fileCount: Object.keys(state.files).length, createdAt: now, updatedAt: now, role: "owner", hideBadge: true });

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
    if (body.baseVersion !== state.version) return json(409, { error: "VERSION_CONFLICT", message: "This project changed somewhere else." });
    state.files = body.files;
    return json(200, { version: ++state.version });
  }
  if (m === "GET" && path === "/projects/p1/drafts") return json(200, { drafts: state.drafts });
  const d = /^\/projects\/p1\/drafts\/([\w-]+)(\/apply)?$/.exec(path);
  if (d) {
    const id = d[1]!;
    if (m === "GET") {
      state.draftGets.push(id);
      const cp = /^cp-g1$/.test(id) ? CHECKPOINTS[Number(seqServed)] : id.startsWith("d-") || id.startsWith("cp-old") ? DRAFT_FILES : undefined;
      return cp ? json(200, { draft: { ...draft(id, "failed", []), files: cp } }) : json(404, { error: "DRAFT_NOT_FOUND", message: "That draft no longer exists." });
    }
    if (m === "POST" && d[2]) {
      state.applies.push(id);
      state.drafts = state.drafts.filter((x) => x.draftId !== id);
      state.files = { ...DRAFT_FILES, "src/copy.js": state.files["src/copy.js"]! };
      return json(200, { version: ++state.version, conflicts: ["src/copy.js"], applied: ["src/App.jsx"] });
    }
    if (m === "DELETE") {
      state.deletes.push(id);
      state.drafts = state.drafts.filter((x) => x.draftId !== id);
      return json(200, { ok: true });
    }
  }
  if (m === "GET" && path === "/integrations") return json(200, { connected: [], available: [] });
  if (m === "GET" && path.startsWith("/notifications")) return json(200, { notifications: [], unread: 0 });
  return json(200, {});
}
/** The checkpoint the mock serves for cp-g1 (the editor fetches it after preview_ready). */
let seqServed = 0;

const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
const exp = Math.floor(Date.now() / 1000) + 3600;
const jwt = (use: string) => `${b64({ alg: "RS256", kid: "test" })}.${b64({ sub: "u1", email: "ada@example.com", token_use: use, exp, iat: exp - 3600, "cognito:username": "u1", username: "u1" })}.sig`;
const CLIENT = "testclient";

let failures = 0;
const check = (ok: boolean, label: string, detail?: unknown) => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${!ok && detail !== undefined ? `\n      ${JSON.stringify(detail).slice(0, 600)}` : ""}`);
  if (!ok) failures++;
};
const waitFor = async (cond: () => boolean | Promise<boolean>, ms = 15_000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await cond()) return true;
    await new Promise((r) => setTimeout(r, 100));
  }
  return Boolean(await cond());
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
    localStorage.setItem("codaq:autonomy-chosen", "1");
    localStorage.setItem("codaq:autonomy", "auto");
    localStorage.setItem("codaq:plan-default", "0");
  },
  { client: CLIENT, id: jwt("id"), access: jwt("access") },
);
await ctx.route(`${ORIGIN}/config.json`, (r) => r.fulfill({ contentType: "application/json", body: JSON.stringify({ stage: "test", region: "us-east-1", userPoolId: "us-east-1_test", userPoolClientId: CLIENT, httpApiUrl: `${ORIGIN}/api`, wsUrl: WS_URL, appsUrl: "https://apps.test" }) }));
await ctx.route(`${ORIGIN}/api/**`, api);
const tab: Page = await ctx.newPage();
const pageErrors: string[] = [];
// The crashing checkpoint's error inside the preview is expected; anything else isn't.
tab.on("pageerror", (e) => {
  if (!e.message.includes("half-written component")) pageErrors.push(e.message);
});

/** The frame on screen (title "App preview"), and its load id. */
const shown = async (): Promise<{ frame: Frame | null; load: string | null }> => {
  const el = await tab.$('iframe[title="App preview"]');
  return { frame: (await el?.contentFrame()) ?? null, load: (await el?.getAttribute("data-preview-load")) ?? null };
};
const shownText = async () => {
  const { frame } = await shown();
  return (await frame?.evaluate(() => document.querySelector("#root")?.textContent ?? "").catch(() => "")) ?? "";
};

try {
  await tab.goto(`${ORIGIN}/workspace?p=p1`);
  check(await waitFor(async () => (await shownText()).includes("Hello bakery"), 45_000), "the preview shows the current version");

  // The visitor's place in the app: scrolled down, one item added (stored in the page's storage).
  const first = await shown();
  await first.frame!.getByRole("button", { name: "Add" }).click();
  await first.frame!.evaluate(() => window.scrollTo(0, 1200));
  await tab.waitForTimeout(600);

  // ── A task starts ──
  await tab.getByPlaceholder(/Ask for a change|Describe your app/).fill("Add a menu page");
  await tab.getByRole("button", { name: "Send", exact: true }).click();
  check(await waitFor(() => received.some((m) => m.action === "generate")), "the prompt is sent over the WebSocket");
  toEditor({ type: "status", generationId: "g1", stage: "generating", mode: "agent", modelLabel: "Test model" });
  await tab.waitForTimeout(300);

  // ── Progressive preview ──
  seqServed = 1;
  toEditor({ type: "preview_ready", generationId: "g1", draftId: "cp-g1", seq: 1 });
  check(await waitFor(async () => (await shownText()).includes("Step one"), 30_000), "a checkpoint that builds replaces the preview while the agent works");
  const one = await shown();
  const place = await one.frame!.evaluate(() => ({ y: window.scrollY, text: document.body.innerText }));
  check(place.y >= 1150 && place.y <= 1250, "the scroll position carries over to the new build", place.y);
  check(place.text.includes("Count: 1"), "the page's stored data carries over (no state lost)", place.text.slice(0, 200));
  check(state.draftGets.includes("cp-g1"), "the checkpoint's files are fetched over HTTP, not sent over the WebSocket");

  seqServed = 2;
  toEditor({ type: "preview_ready", generationId: "g1", draftId: "cp-g1", seq: 2 });
  check(await waitFor(() => tab.getByText("Showing the last working preview").isVisible()), "a checkpoint that crashes says the last working preview is shown");
  check((await shownText()).includes("Step one") && (await shown()).load === one.load, "and the working preview stays on screen (not replaced)");

  seqServed = 3;
  toEditor({ type: "preview_ready", generationId: "g1", draftId: "cp-g1", seq: 3 });
  await tab.waitForTimeout(1500);
  check((await shownText()).includes("Step one") && (await shown()).load === one.load, "a checkpoint that doesn't build leaves it on screen too");

  seqServed = 4;
  toEditor({ type: "preview_ready", generationId: "g1", draftId: "cp-g1", seq: 4 });
  await tab.waitForTimeout(1500);
  check((await shown()).load === one.load, "an identical build isn't reloaded", { before: one.load, after: (await shown()).load });
  toEditor({ type: "preview_ready", generationId: "g1", draftId: "cp-g1", seq: 2 });
  await tab.waitForTimeout(800);
  check((await shown()).load === one.load, "an older checkpoint arriving late is ignored");

  // ── Live edits ──
  await tab.getByRole("tab", { name: "Code" }).click();
  await tab.getByRole("button", { name: "copy.js", exact: true }).click();
  check(await waitFor(() => tab.getByText("Codaq is working. Your edits save").isVisible()), "the editor says edits are taken in while Codaq works");
  const editor = tab.locator(".monaco-editor").first();
  await editor.waitFor({ timeout: 30_000 });
  await tab.waitForTimeout(500);
  await editor.click();
  await tab.keyboard.press("ControlOrMeta+A");
  await tab.keyboard.type('export const TAGLINE = "Sourdough every morning";');
  check(await waitFor(() => state.puts.length >= 1), "the editor stays editable and the edit is saved while the agent works");
  const put = state.puts[0]!;
  check(put.baseVersion === 3 && put.files["src/copy.js"]?.includes("Sourdough every morning") === true, "it's saved onto the task's start version", { baseVersion: put.baseVersion, copy: put.files["src/copy.js"] });
  check(put.files["src/App.jsx"] === V3["src/App.jsx"], "without the agent's unsaved work in it (the task takes the edit in at its next step)");

  // The agent saves its work (version 5) while the next edit waits: that save is refused, then rebased.
  state.files = { ...AGENT_SAVED, "src/copy.js": state.files["src/copy.js"]! };
  state.version++;
  await editor.click();
  await tab.keyboard.press("End");
  await tab.keyboard.type(" // ok");
  check(await waitFor(() => state.puts.length >= 3), "a save refused because Codaq saved meanwhile is retried", state.puts.map((p) => p.baseVersion));
  const rebased = state.puts[2]!;
  check(rebased.baseVersion === 5 && rebased.files["src/App.jsx"] === AGENT_SAVED["src/App.jsx"] && rebased.files["src/copy.js"]?.includes("// ok") === true, "on top of Codaq's version, with the user's file kept", { v: rebased.baseVersion, copy: rebased.files["src/copy.js"] });

  // ── The task ends with its result held as a draft ──
  await tab.getByRole("tab", { name: "Preview" }).click();
  state.drafts = [draft("d-g1", "failed", ["src/App.jsx: Unexpected token (3:20)"]), draft("cp-old1", "interrupted", [])];
  const generatesBefore = received.filter((m) => m.action === "generate").length;
  toEditor({ type: "done", generationId: "g1", chargedMicro: 1000, balanceMicro: 4_999_000, files: ["src/App.jsx"], mode: "agent", message: "Kept as a draft.", checks: { build: { status: "failed", errors: ["src/App.jsx: Unexpected token"], warnings: 0 }, draft: { draftId: "d-g1", failures: ["src/App.jsx: Unexpected token"] } } });
  const banner = tab.getByRole("region", { name: "Drafts" });
  check(await waitFor(() => banner.getByText("Draft kept: these changes don't pass the checks yet").isVisible()), "the held result shows the drafts banner");
  check(await waitFor(async () => (await shownText()).includes("Agent finished")), "the preview shows the current (saved) version after the task");
  await tab.waitForTimeout(2500);
  check(received.filter((m) => m.action === "generate").length === generatesBefore, "a held draft doesn't start an automatic fix of the working version");

  await banner.getByRole("button", { name: "Preview draft" }).first().click();
  check(await waitFor(async () => (await shownText()).includes("Draft heading")), "Preview draft shows the draft's files");
  await banner.getByRole("button", { name: "Back to current" }).click();
  check(await waitFor(async () => (await shownText()).includes("Agent finished")), "Back to current shows the current version again");

  await banner.getByRole("button", { name: "Keep fixing" }).first().click();
  check(await waitFor(() => received.some((m) => m.action === "generate" && m.draftId === "d-g1")), "Keep fixing starts a task from the draft (draftId sent)", received.at(-1));
  const kf = received.findLast((m) => m.action === "generate") as { prompt?: string } | undefined;
  check(Boolean(kf?.prompt?.includes("Add a menu page")), "and tells the agent what was asked", kf?.prompt);
  toEditor({ type: "status", generationId: "g2", stage: "generating", mode: "agent" });
  toEditor({ type: "error", generationId: "g2", code: "AGENT_ERROR", message: "The build ran into a problem and was stopped.", draftId: "cp-g2" });
  await tab.waitForTimeout(800);

  await banner.getByRole("button", { name: "Apply anyway" }).first().click();
  await tab.getByRole("alertdialog").getByRole("button", { name: "Apply anyway" }).click();
  check(await waitFor(() => state.applies.includes("d-g1")), "Apply anyway asks first, then applies the draft");
  check(await waitFor(() => tab.getByText(/Draft applied as version \d+\. It isn't published\. You had changed src\/copy\.js since; your version was kept\./).first().isVisible()), "the result says it isn't published and which of the user's files were kept");
  check(await waitFor(async () => (await shownText()).includes("Draft heading")), "the applied version is now the preview");

  check(await waitFor(() => banner.getByText("Draft kept: work from a task that stopped").isVisible()), "the interrupted task's draft is listed");
  await banner.getByRole("button", { name: "Discard draft" }).click();
  await tab.getByRole("alertdialog").getByRole("button", { name: "Discard" }).click();
  check(await waitFor(() => state.deletes.includes("cp-old1")), "Discard asks first, then deletes the draft");
  check(await waitFor(async () => (await banner.count()) === 0), "with no drafts left, the banner is gone");
  check(pageErrors.length === 0, "no page errors in the editor", pageErrors);

  // ── Capabilities off (dev/prod default) ──
  me.capabilities = { visualEditor: false, figmaImport: false };
  state.drafts = [draft("d-g9", "failed", ["x"])];
  await tab.goto(`${ORIGIN}/workspace?p=p1`);
  check(await waitFor(async () => (await shownText()).includes("Draft heading"), 45_000), "with the capabilities off the preview works as before");
  check((await tab.getByRole("region", { name: "Drafts" }).count()) === 0, "and there is no drafts banner");
} finally {
  await browser.close();
  server.close();
  wss.close();
}
console.log(failures ? `\n${failures} check(s) failed` : "\nSafe drafts, live edits and progressive preview UI verified");
process.exit(failures ? 1 : 0);

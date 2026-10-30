import type { ConverseCommandOutput, Message } from "@aws-sdk/client-bedrock-runtime";
import { getModel } from "@codaq/core";
import { describe, expect, it } from "vitest";
import { runAgentLoop, type LoopDeps } from "./loop.js";
import { assessRisk } from "./permissions.js";
import { renameWithImports, runTool, type Decision, type ToolContext } from "./tools.js";

const sonnet = getModel("claude-sonnet-4-6");
const reply = (stopReason: "tool_use" | "end_turn", content: unknown[]): ConverseCommandOutput =>
  ({ output: { message: { role: "assistant", content } }, stopReason, usage: { inputTokens: 100, outputTokens: 50, totalTokens: 150 }, metrics: { latencyMs: 1 }, $metadata: {} }) as never;

function ctx(files: Record<string, string>, over: Partial<ToolContext> = {}): ToolContext {
  return {
    files,
    workspace: async () => ({ writeFiles: async () => ({ written: 0 }), exec: async () => ({ exitCode: 0, stdout: "", stderr: "", durationMs: 1, timedOut: false }) }) as never,
    browser: async () => ({ ok: true, buildErrors: [], pageErrors: [], consoleErrors: [], failedRequests: [], rendered: true, text: "", actionErrors: [], horizontalOverflowPx: 0, imageCount: 0, brokenImages: [], screenshot: Buffer.from("png").toString("base64"), durationMs: 1 }),
    changed: new Set(),
    deleted: new Set(),
    read: new Set(),
    evidence: { seq: 0, lastChange: -1, lastExec: -1, lastBrowserOk: -1, commands: [], servers: [], http: [] },
    log: () => undefined,
    ...over,
  };
}
const deps = (over: Partial<LoopDeps> & Pick<LoopDeps, "converse" | "ctx">): LoopDeps => ({
  models: [sonnet], verify: async () => ({ ok: true, failures: [], report: {} }), onEvent: () => undefined, isCancelled: async () => false, budgetMicro: () => 50_000_000, deadline: Date.now() + 600_000, ...over,
});

describe("sensitive-step detection", () => {
  const start = { "src/App.jsx": Array.from({ length: 120 }, (_, i) => `line ${i}`).join("\n"), "package.json": JSON.stringify({ dependencies: { react: "^18.3.1" } }) };
  const downloads: Record<string, number | null> = { "left-padx": 12, "@vitejs/plugin-react": 9_000_000, postcss: 80_000_000, "some-obscure-pkg": 40, ghostpkg: 0, "registry-down": null };
  const pc = { startFiles: start, files: { ...start, "src/New.jsx": "x" }, popularity: async (n: string) => downloads[n] ?? 1_000_000 };

  it("asks before deleting the user's file, not one created in this task", async () => {
    expect((await assessRisk("delete_file", { path: "src/App.jsx" }, pc))?.kind).toBe("delete");
    expect(await assessRisk("delete_file", { path: "src/New.jsx" }, pc)).toBeNull();
  });
  it("asks before rewriting most of a substantial file, not for small edits", async () => {
    expect((await assessRisk("write_file", { path: "src/App.jsx", content: "export default () => null;" }, pc))?.kind).toBe("rewrite");
    expect(await assessRisk("edit_file", { path: "src/App.jsx", oldText: "line 3\n", newText: "line three\n" }, pc)).toBeNull();
  });
  it("asks for rare or non-existent packages only, judged by real downloads", async () => {
    const add = (...deps: string[]) => JSON.stringify({ dependencies: { react: "^18.3.1", ...Object.fromEntries(deps.map((d) => [d, "^1.0.0"])) } });
    const rare = await assessRisk("write_file", { path: "package.json", content: add("left-padx") }, pc);
    expect(rare?.kind).toBe("dependency");
    expect(rare?.detail).toMatch(/12 downloads/);
    expect((await assessRisk("write_file", { path: "package.json", content: add("ghostpkg") }, pc))?.detail).toMatch(/not found/);
    // Ordinary tooling never prompts (this blocked two eval builds before).
    expect(await assessRisk("write_file", { path: "package.json", content: add("@vitejs/plugin-react", "postcss", "zod") }, pc)).toBeNull();
    // Registry unreachable: don't prompt (the dependency vetting still runs on save).
    expect(await assessRisk("write_file", { path: "package.json", content: add("registry-down") }, pc)).toBeNull();
    expect((await assessRisk("run_command", { command: "npm install some-obscure-pkg" }, pc))?.kind).toBe("dependency");
    expect(await assessRisk("run_command", { command: "npm install" }, pc)).toBeNull();
    expect(await assessRisk("run_command", { command: "pip install fastapi uvicorn" }, pc)).toBeNull();
  });
  it("asks before destructive SQL or commands", async () => {
    expect((await assessRisk("write_file", { path: "server/db/migrations/002.sql", content: "DROP TABLE users;" }, pc))?.kind).toBe("destructive-data");
    expect((await assessRisk("run_command", { command: "npx prisma migrate reset --force" }, pc))?.kind).toBe("destructive-command");
    expect(await assessRisk("run_command", { command: "npm test" }, pc)).toBeNull();
  });
  it("asks before renaming a migration the user already had, not other files", async () => {
    const mig = { startFiles: { "server/db/migrations/001_foundation.sql": "CREATE INDEX IF NOT EXISTS users_role ON users (role);", "src/a.js": "x" }, files: {} };
    expect((await assessRisk("rename_file", { from: "server/db/migrations/001_foundation.sql", to: "server/db/migrations/0301_foundation.sql" }, mig))?.kind).toBe("schema-change");
    expect(await assessRisk("rename_file", { from: "src/a.js", to: "src/b.js" }, mig)).toBeNull();
    expect(await assessRisk("rename_file", { from: "server/db/migrations/009_new.sql", to: "server/db/migrations/010_new.sql" }, mig)).toBeNull();
  });
});

describe("permission gate in tool execution", () => {
  const start = { "src/old.js": "export const x = 1;" };
  it("doesn't run a declined step, and asks only once for the same thing", async () => {
    const asked: string[] = [];
    const c = ctx({ ...start }, { startFiles: start, approve: async (r) => (asked.push(r.title), "denied" as Decision) });
    const r1 = await runTool("delete_file", { path: "src/old.js" }, c);
    const r2 = await runTool("delete_file", { path: "src/old.js" }, c);
    expect(r1.ok).toBe(false);
    expect(String(r1.result.error)).toMatch(/said no/);
    expect(r2.ok).toBe(false);
    expect(asked).toHaveLength(1);
    expect("src/old.js" in c.files).toBe(true);
  });
  it("runs it once approved (autonomous mode approves without waiting)", async () => {
    const c = ctx({ ...start }, { startFiles: start, approve: async () => "approved" });
    const r = await runTool("delete_file", { path: "src/old.js" }, c);
    expect(r.ok).toBe(true);
    expect("src/old.js" in c.files).toBe(false);
  });
  it("after Modify, the user's own version of the step is asked about again, not refused", async () => {
    const asked: string[] = [];
    const reask = new Set<string>();
    const answers: Decision[] = ["denied", "approved"];
    const c = ctx({ ...start }, { startFiles: start, reask, approve: async (r) => (asked.push(r.title), reask.add(r.key), answers.shift()!) });
    const r1 = await runTool("delete_file", { path: "src/old.js" }, c);
    expect(r1.result.permission).toBe("modified");
    expect(String(r1.result.error)).toMatch(/their way/);
    // Modify isn't stored as a final no: the next try asks again (here the user approves).
    reask.clear();
    const r2 = await runTool("delete_file", { path: "src/old.js" }, c);
    expect(asked).toHaveLength(2);
    expect(r2.ok).toBe(true);
  });
  it("request_permission and ask_user relay the user's answer", async () => {
    const c = ctx({}, { approve: async () => "denied", ask: async () => "Use Postgres" });
    expect((await runTool("request_permission", { action: "Remove the blog", reason: "unused" }, c)).result.approved).toBe(false);
    expect((await runTool("ask_user", { question: "Which database?", options: ["Postgres", "SQLite"] }, c)).result.answer).toBe("Use Postgres");
  });
});

describe("request_secret", () => {
  it("returns only the name and outcome to the model, never a value", async () => {
    const asked: { name: string; description: string; link?: string }[] = [];
    const c = ctx({}, { requestSecret: async (r) => (asked.push(r), { saved: true }) });
    const r = await runTool("request_secret", { name: "STRIPE_SECRET_KEY", description: "Stripe secret key for checkout", link: "https://dashboard.stripe.com/apikeys" }, c);
    expect(r.result).toEqual({ ok: true, name: "STRIPE_SECRET_KEY", saved: true });
    expect(asked).toEqual([{ name: "STRIPE_SECRET_KEY", description: "Stripe secret key for checkout", link: "https://dashboard.stripe.com/apikeys" }]);
  });
  it("reports an existing variable without asking again", async () => {
    const c = ctx({}, { requestSecret: async () => ({ saved: true, alreadySet: true }) });
    expect((await runTool("request_secret", { name: "OPENAI_API_KEY", description: "OpenAI key for the chat feature" }, c)).result).toEqual({ ok: true, name: "OPENAI_API_KEY", saved: true, alreadySet: true });
  });
  it("reports a skipped key as not saved", async () => {
    const c = ctx({}, { requestSecret: async () => ({ saved: false }) });
    expect((await runTool("request_secret", { name: "OPENAI_API_KEY", description: "OpenAI key for the chat feature" }, c)).result).toEqual({ ok: true, name: "OPENAI_API_KEY", saved: false });
  });
  it("rejects names that aren't UPPER_SNAKE_CASE and non-https links before asking", async () => {
    let asked = 0;
    const c = ctx({}, { requestSecret: async () => (asked++, { saved: true }) });
    expect((await runTool("request_secret", { name: "stripe-key", description: "Stripe secret key" }, c)).ok).toBe(false);
    expect((await runTool("request_secret", { name: "STRIPE_KEY", description: "Stripe secret key", link: "javascript:alert(1)" }, c)).ok).toBe(false);
    expect(asked).toBe(0);
  });
});

describe("rename_file updates imports", () => {
  it("moves the file and rewrites every relative import of it, including its own", () => {
    const c = ctx({
      "src/App.jsx": 'import Card from "./Card.jsx";\nimport { fmt } from "./util";\nexport default () => <Card />;',
      "src/pages/Home.jsx": 'import Card from "../Card";\nexport default Card;',
      "src/Card.jsx": 'import { fmt } from "./util";\nexport default function Card() { return fmt(1); }',
      "src/util.js": "export const fmt = (x) => x;",
    });
    const updated = renameWithImports(c, "src/Card.jsx", "src/components/ProductCard.jsx");
    expect(updated).toEqual(["src/App.jsx", "src/pages/Home.jsx"]);
    expect(c.files["src/App.jsx"]).toContain('from "./components/ProductCard.jsx"');
    expect(c.files["src/App.jsx"]).toContain('from "./util"');
    expect(c.files["src/pages/Home.jsx"]).toContain('from "../components/ProductCard"');
    expect(c.files["src/components/ProductCard.jsx"]).toContain('from "../util"');
    expect("src/Card.jsx" in c.files).toBe(false);
  });
});

describe("live steering", () => {
  it("puts a mid-task message in front of the model at the next step and reports it applied", async () => {
    const seen: Message[][] = [];
    let n = 0;
    const converse: LoopDeps["converse"] = async (_m, input) => {
      seen.push(input.messages as Message[]);
      return n++ === 0 ? reply("tool_use", [{ toolUse: { toolUseId: "t1", name: "list_files", input: {} } }]) : reply("end_turn", [{ text: "<summary>done</summary>" }]);
    };
    const queue = [[], [{ id: "m1", text: "Make the buttons green instead" }]];
    const events: string[] = [];
    const r = await runAgentLoop(
      { system: "s", history: [], userText: "Build a todo app" },
      deps({ converse, ctx: ctx({}), pollMessages: async () => queue.shift() ?? [], onEvent: (e) => void (e.kind === "steer" && events.push(e.text ?? "")) }),
    );
    expect(JSON.stringify(seen[1]!.at(-1))).toContain("Make the buttons green instead");
    expect(r.steered).toEqual(["m1"]);
    expect(events).toEqual(["m1"]);
  });

  it("doesn't finish while a message that arrived during the last turn is unapplied", async () => {
    let calls = 0;
    const converse: LoopDeps["converse"] = async () => (calls++, reply("end_turn", [{ text: "<summary>done</summary>" }]));
    const queue = [[], [{ id: "late", text: "Also add a dark mode" }]];
    let verifies = 0;
    const r = await runAgentLoop(
      { system: "s", history: [], userText: "x" },
      deps({ converse, ctx: ctx({}), pollMessages: async () => queue.shift() ?? [], verify: async () => (verifies++, { ok: true, failures: [], report: {} }) }),
    );
    expect(calls).toBe(2); // went back to the model with the late message
    expect(verifies).toBe(1);
    expect(r.steered).toEqual(["late"]);
  });
});

describe("look_at_page", () => {
  it("is limited to 4 looks per task", async () => {
    const files = { "index.html": '<div id="root"></div>', "src/main.jsx": 'import App from "./App.jsx";', "src/App.jsx": "export default () => <h1>Hi</h1>;" };
    const c = ctx(files);
    const oks = [];
    for (let i = 0; i < 6; i++) oks.push((await runTool("look_at_page", {}, c)).ok);
    expect(oks).toEqual([true, true, true, true, false, false]);
  });

  it("returns the screenshot to the model as an image block", async () => {
    const files = { "index.html": '<div id="root"></div>', "src/main.jsx": 'import App from "./App.jsx";', "src/App.jsx": "export default () => <h1>Hi</h1>;" };
    let n = 0;
    let second: Message[] = [];
    const converse: LoopDeps["converse"] = async (_m, input) => {
      if (n++ === 1) second = input.messages as Message[];
      return n === 1 ? reply("tool_use", [{ toolUse: { toolUseId: "t1", name: "look_at_page", input: {} } }]) : reply("end_turn", [{ text: "<summary>ok</summary>" }]);
    };
    await runAgentLoop({ system: "s", history: [], userText: "x" }, deps({ converse, ctx: ctx(files) }));
    const result = (second.at(-1)!.content![0] as { toolResult: { content: object[] } }).toolResult.content;
    expect(result.some((c) => "image" in c)).toBe(true);
    expect(JSON.stringify(result[0])).not.toContain("_image");
  });
});

describe("check_in_browser and images that were already broken", () => {
  const html = '<img src="https://old.example/bread.jpg"><img src="img/new.jpg">';
  const browser = (broken: string[]) => async () => ({ ok: true, buildErrors: [], pageErrors: [], consoleErrors: [], failedRequests: [], rendered: true, text: "", actionErrors: [], horizontalOverflowPx: 0, imageCount: 2, brokenImages: broken, durationMs: 1 });

  it("reports an old broken image as a note and still passes", async () => {
    const c = ctx({ "index.html": html }, { startFiles: { "index.html": '<img src="https://old.example/bread.jpg">' }, browser: browser(["https://old.example/bread.jpg"]) as never });
    const r = (await runTool("check_in_browser", {}, c)) as unknown as Record<string, unknown>;
    const out = JSON.stringify(r);
    expect(out).toContain("already broken before this request");
    expect(out).not.toContain("Replace each");
    expect(c.evidence.lastBrowserOk).toBeGreaterThanOrEqual(0);
  });
  it("still asks to fix an image this task broke (relative path, reported as a full URL)", async () => {
    const c = ctx({ "index.html": html }, { startFiles: { "index.html": '<img src="https://old.example/bread.jpg">' }, browser: browser(["http://127.0.0.1:4173/img/new.jpg"]) as never });
    const out = JSON.stringify(await runTool("check_in_browser", {}, c));
    expect(out).toContain("Replace each");
    expect(c.evidence.lastBrowserOk).toBe(-1);
  });
});

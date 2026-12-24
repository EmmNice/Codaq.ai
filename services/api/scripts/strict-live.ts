/**
 * Live check (Bedrock, about $1): the real agent loop with strictWrites on. Counts the platform's
 * build checks after each write, placeholder refusals and repairs, and checks the final app builds
 * with no placeholder code. Bundle with esbuild (see visual-live.ts); AWS_REGION=us-east-1.
 */
import "@codaq/core/endpoints";
import { ConverseCommand } from "@aws-sdk/client-bedrock-runtime";
import { getModel } from "@codaq/core";
import { buildApp } from "@codaq/core/preview";
import { bedrock } from "../src/lib/bedrock.js";
import { runAgentLoop } from "../src/agent/loop.js";
import { toolAgentSystemPrompt } from "../src/agent/tool-prompt.js";
import type { ToolContext } from "../src/agent/tools.js";
import { placeholderIssues } from "../src/agent/write-checks.js";

const PROMPT = process.env.PROMPT ?? "Build a landing page for Still Water Yoga with a schedule section (a table of classes), pricing cards and a contact form with validation.";
// SEED=broken: an existing app whose Header has a syntax error, to exercise the repair path.
const seed: Record<string, string> = process.env.SEED === "broken"
  ? {
      "index.html": '<div id="root"></div>',
      "package.json": '{"dependencies":{"react":"18.3.1","react-dom":"18.3.1"}}',
      "src/main.jsx": 'import { createRoot } from "react-dom/client";\nimport App from "./App";\ncreateRoot(document.getElementById("root")).render(<App />);\n',
      "src/App.jsx": 'import Header from "./components/Header";\nexport default function App() {\n  return (\n    <main className="p-8">\n      <Header />\n    </main>\n  );\n}\n',
      "src/components/Header.jsx": 'export default function Header() {\n  return (\n    <header className="flex items-center justify-between">\n      <h1 className="text-3xl font-bold">Hello</h1>\n    </header>\n  ;\n}\n',
    }
  : {};
const ctx: ToolContext = {
  files: { ...seed },
  changed: new Set(),
  deleted: new Set(),
  read: new Set(),
  evidence: { seq: 0, lastChange: -1, lastExec: -1, lastBrowserOk: -1, commands: [], servers: [], http: [] },
  log: () => undefined,
  workspace: async () => {
    throw new Error("No workspace in this check: write the files and use check_build.");
  },
  browser: async () => {
    throw new Error("No browser in this check.");
  },
  startFiles: { ...seed },
  strict: { attempts: new Map(), failingFiles: new Set() },
};
const stats = { writes: 0, buildFailed: 0, buildPassed: 0, refused: 0, maxAttempt: 0 };
const model = getModel("claude-sonnet-4-6");
const result = await runAgentLoop(
  { system: toolAgentSystemPrompt({ verifiedFinish: false, strictWrites: true }), history: [], userText: PROMPT },
  {
    converse: (m, input, signal) => bedrock.send(new ConverseCommand({ modelId: m.bedrockModelId, ...input }), { abortSignal: signal }),
    models: [model],
    ctx,
    verify: async () => {
      const b = buildApp(ctx.files, "preview");
      return { ok: b.errors.length === 0, failures: b.errors.map((e) => `${e.file}: ${e.message}`), report: {} };
    },
    onEvent: (e) => {
      if (e.kind !== "tool_end" || !e.tool || !["write_file", "edit_file"].includes(e.tool)) return;
      stats.writes++;
      const r = e.result as { ok?: boolean; error?: string; buildCheck?: { ok: boolean; attempt: number; errors: string[] } } | undefined;
      if (r?.ok === false && /Not written/.test(r.error ?? "")) stats.refused++;
      if (r?.buildCheck) {
        if (r.buildCheck.ok) stats.buildPassed++;
        else {
          stats.buildFailed++;
          stats.maxAttempt = Math.max(stats.maxAttempt, r.buildCheck.attempt);
          console.log(`  build failed after ${e.tool}: ${r.buildCheck.errors[0]?.slice(0, 140)}`);
        }
      }
    },
    isCancelled: async () => false,
    budgetMicro: () => 3_000_000,
    deadline: Date.now() + 7 * 60_000,
    hardDeadline: Date.now() + 9 * 60_000,
    maxModelCalls: 30,
    maxToolCalls: 60,
  },
);
const final = buildApp(ctx.files, "preview");
const leftovers = Object.entries(ctx.files).flatMap(([p, c]) => placeholderIssues(p, c).map((i) => `${p}:${i.line} ${i.text}`));
console.log(JSON.stringify({ stopped: result.stopped ?? "finished", charged: `$${(result.chargeMicro / 1e6).toFixed(2)}`, files: Object.keys(ctx.files).length, ...stats, finalBuildErrors: final.errors.length, placeholders: leftovers }, null, 1));
const ok = final.errors.length === 0 && leftovers.length === 0 && stats.buildPassed > 0;
console.log(ok ? "PASS  the agent finished with a building app, checked after every write, no placeholders" : "FAIL");
process.exit(ok ? 0 : 1);

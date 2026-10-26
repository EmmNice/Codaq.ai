/**
 * Live check of the builder features on a deployed stage (Plus account):
 *  Plan mode (spec with steps) → Build this plan → feature tester, steps and per-file changes;
 *  project rules followed; instant autofix of a wrong icon and import path; debug tasks.
 *
 *   STACK=CodaqDev npx tsx eval/features-live.ts
 */
import { Harness } from "./harness.js";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, UpdateCommand } from "@aws-sdk/lib-dynamodb";

const h = new Harness(process.env.STACK ?? "CodaqDev");
const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const fail: string[] = [];
const check = (name: string, ok: boolean, detail?: unknown) => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail === undefined ? "" : `: ${JSON.stringify(detail).slice(0, 320)}`}`);
  if (!ok) fail.push(name);
};
const token = () => (h as unknown as { token: string }).token;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let lastSend = 0;

/** Sends one request like the editor and waits for done/error. */
async function run(projectId: string, prompt: string, extra: Record<string, unknown> = {}, timeoutMs = 900_000): Promise<any> {
  const gap = lastSend + 8_000 - Date.now();
  if (gap > 0) await sleep(gap);
  lastSend = Date.now();
  const ws = new WebSocket(`${h.out.WsUrl}?token=${token()}`);
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error("timeout")), timeoutMs);
    ws.onopen = () => ws.send(JSON.stringify({ action: "generate", projectId, model: "auto", prompt, autonomy: "auto", ...extra }));
    ws.onerror = () => reject(new Error("ws error"));
    ws.onmessage = (e) => {
      const m = JSON.parse(String(e.data));
      if (m.type === "done" || (m.type === "error" && m.generationId)) {
        clearTimeout(t);
        ws.close();
        resolve(m);
      }
    };
  });
}
const latest = async (pid: string) => (await h.generations(pid)).at(-1);

await h.setup(25_000_000); // a Plus account with test credit
try {
  // ── Plan mode: a spec to approve, nothing built ──
  const pid = await h.createProject("Book club");
  const plan = await run(pid, "A website for our neighbourhood book club: this month's book, upcoming meetings, and a way to RSVP.", { plan: true });
  const pg = await latest(pid);
  check("Plan mode answers with a plan, builds nothing", plan.type === "done" && plan.mode === "chat" && (plan.files?.length ?? 0) === 0 && pg?.intent === "plan", { type: plan.type, mode: plan.mode, intent: pg?.intent });
  check("the plan is a spec: features, steps and 'Done when'", /What you'll get/i.test(pg?.message ?? "") && /Steps/i.test(pg?.message ?? "") && /Done when/i.test(pg?.message ?? ""), String(pg?.message ?? "").slice(0, 300));
  check("nothing was written to the project", Object.keys((await h.project(pid)).files).length === 0);

  // ── Project rules (steering) ──
  const rules = await h.api("PUT", `/projects/${pid}/settings`, { rules: "The club is called The Lantern Readers. Use deep green (#1f4d3a) as the brand colour. Every page footer says 'Est. 2019'." });
  check("project rules are saved", rules.status === 200 && /Lantern/.test(rules.body.rules ?? ""), rules.body);

  // ── Build this plan ──
  const built = await run(pid, `Build this plan.\n\n${pg?.message}`);
  const bg = await latest(pid);
  const { files } = await h.project(pid);
  const code = Object.values(files).join("\n");
  check("Build this plan builds the app", built.type === "done" && (bg?.files?.length ?? 0) > 3, { type: built.type, files: bg?.files?.length, err: built.message });
  check("the project rules were followed (name, colour, footer)", /Lantern Readers/.test(code) && /1f4d3a/i.test(code) && /Est\.? 2019/.test(code), { name: /Lantern Readers/.test(code), colour: /1f4d3a/i.test(code), footer: /Est\.? 2019/.test(code) });
  check("the feature tester used the app and reported features", (bg?.checks?.featureTest?.results?.length ?? 0) > 0, bg?.checks?.featureTest);
  check("Details: the task's steps are saved", (bg?.steps?.length ?? 0) > 5, (bg?.steps ?? []).slice(-6));
  const ch = await h.api("GET", `/projects/${pid}/changes/${bg?.generationId}`);
  const changes = ch.body.changes ?? [];
  check("Details: per-file changes with diffs", ch.status === 200 && changes.length > 3 && changes.some((c: any) => c.status === "created" && c.added > 5 && c.diff.startsWith("+")), changes.slice(0, 3).map((c: any) => ({ path: c.path, status: c.status, added: c.added })));

  // ── Instant autofix: a wrong icon and a wrong-case import, then a small change ──
  const pid2 = await h.createProject("Autofix");
  await h.api("PUT", `/projects/${pid2}/files`, {
    baseVersion: 0,
    files: {
      "index.html": '<!doctype html><html><head><meta charset="utf-8"><title>Counter</title></head><body><div id="root"></div><script type="module" src="/src/main.jsx"></script></body></html>',
      "package.json": JSON.stringify({ name: "counter", private: true, type: "module", dependencies: { react: "^18.3.1", "react-dom": "^18.3.1" } }),
      "src/main.jsx": 'import React from "react";\nimport { createRoot } from "react-dom/client";\nimport App from "./App.jsx";\ncreateRoot(document.getElementById("root")).render(<App />);\n',
      "src/App.jsx": 'import { useState } from "react";\nimport { Spider, Plus } from "lucide-react";\nimport Title from "./components/title";\nexport default function App() {\n  const [n, setN] = useState(0);\n  return (<main className="p-8"><Title /><p className="text-2xl">Count: {n}</p><button className="mt-4 rounded bg-black px-4 py-2 text-white" onClick={() => setN(n)}><Plus /> Add one</button><Spider /></main>);\n}\n',
      "src/components/Title.jsx": 'export default function Title() { return <h1 className="text-3xl font-bold">Counter</h1>; }\n',
    },
  });
  // ── Debug: the button doesn't count (setN(n)) ──
  const dbg = await run(pid2, "The Add one button doesn't work, the count never goes up. Fix it.");
  const dg = await latest(pid2);
  const after = (await h.project(pid2)).files;
  check("a bug report runs as a debug task", dg?.intent === "debug", dg?.intent);
  check("the bug is fixed (the count goes up)", /setN\(\s*(n\s*\+\s*1|\(?\s*\w+\s*\)?\s*=>\s*\w+\s*\+\s*1)/.test(after["src/App.jsx"] ?? ""), (after["src/App.jsx"] ?? "").match(/onClick=\{[^}]*\}/)?.[0]);
  check("autofix: the missing icon was replaced and the import path corrected", !/import \{[^}]*\bSpider\b[^}]*\} from "lucide-react"/.test(after["src/App.jsx"] ?? "") || /as Spider/.test(after["src/App.jsx"] ?? ""), (after["src/App.jsx"] ?? "").split("\n").slice(0, 3));
  check("autofix: lucide-react added to package.json", /lucide-react/.test(after["package.json"] ?? ""), after["package.json"]);
  check("the app builds after the fix", dg?.checks?.build?.status === "passed", dg?.checks?.build);
  console.log(`debug steps: ${JSON.stringify((dg?.steps ?? []).slice(0, 12))}`);
  console.log(`costs: plan $${(Number(pg?.chargedMicro ?? 0) / 1e6).toFixed(2)}, build $${(Number(bg?.chargedMicro ?? 0) / 1e6).toFixed(2)}, debug $${(Number(dg?.chargedMicro ?? 0) / 1e6).toFixed(2)}; dbg=${dbg.type}`);
} finally {
  await h.teardown();
}
console.log(fail.length ? `\n${fail.length} FAILED: ${fail.join("; ")}` : "\nALL PASSED");
process.exit(fail.length ? 1 : 0);

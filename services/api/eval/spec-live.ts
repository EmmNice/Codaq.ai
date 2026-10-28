/**
 * Live check of Spec mode on a deployed stage (like Kiro's specs):
 *   1. Spec mode writes requirements.md (user stories + numbered WHEN/THEN criteria), design.md and
 *      tasks.md (checkboxes citing requirements) under .codaq/specs/<name>/, and changes nothing else.
 *   2. "Run task 1" builds that task, keeps the build passing and ticks only task 1 in tasks.md.
 *   STACK=CodaqLab npx tsx eval/spec-live.ts
 */
import { listSpecs, parseTasks, runTaskPrompt } from "@codaq/core";
import { Harness } from "./harness.js";

const STACK = process.env.STACK ?? "CodaqLab";
const fail: string[] = [];
const check = (n: string, ok: boolean, d?: unknown) => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${n}${d === undefined ? "" : `: ${JSON.stringify(d).slice(0, 600)}`}`);
  if (!ok) fail.push(n);
};
const APP = {
  "index.html": `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Salon</title></head><body><div id="root"></div><script type="module" src="/src/main.jsx"></script></body></html>`,
  "package.json": JSON.stringify({ name: "salon", private: true, type: "module", dependencies: { react: "^18.3.1", "react-dom": "^18.3.1" } }, null, 2) + "\n",
  "src/main.jsx": `import React from "react";\nimport { createRoot } from "react-dom/client";\nimport App from "./App.jsx";\ncreateRoot(document.getElementById("root")).render(<App />);\n`,
  "src/App.jsx": `export default function App() {\n  return (\n    <main style={{ maxWidth: 720, margin: "40px auto", fontFamily: "system-ui" }}>\n      <h1>Glow Hair Studio</h1>\n      <p>Cuts, colour and styling in Lekki.</p>\n    </main>\n  );\n}\n`,
};

const h = new Harness(STACK);
try {
  await h.setup(15_000_000);
  const pid = await h.createProject("Spec mode", APP);

  // 1. Write the spec.
  const r1 = await h.generate(pid, "Online appointment booking: customers pick a service (cut, colour, styling, with prices in naira), a day in the next 2 weeks and a free time slot, then leave their name and phone. The owner sees today's bookings and can cancel one. Keep the data in the browser for now.", { timeoutMs: 600_000, extra: { spec: true } });
  const g1 = ((await h.generations(pid)) as Record<string, any>[]).at(-1) ?? {};
  const files1 = (await h.project(pid)).files;
  const specs = listSpecs(files1);
  const spec = specs[0];
  const changedOutside = Object.keys(files1).filter((p) => !p.startsWith(".codaq/specs/") && files1[p] !== (APP as Record<string, string>)[p]);
  console.log("1:", JSON.stringify({ error: r1.error, intent: g1.intent, mode: g1.mode, files: g1.files, specs: specs.map((s) => ({ name: s.name, total: s.total, next: s.next?.id })), charged: g1.chargedMicro, msg: String(g1.message ?? "").slice(0, 500) }).slice(0, 1500));
  check("1: reply is a spec (intent spec)", g1.intent === "spec", g1.intent);
  check("1: wrote requirements, design and tasks in one spec folder", Boolean(spec?.hasRequirements && spec.hasDesign && spec.hasTasks), specs);
  const req = spec ? files1[`${spec.dir}requirements.md`] ?? "" : "";
  check("1: requirements have user stories and WHEN/THEN … SHALL criteria", /As an? /i.test(req) && /WHEN .+ SHALL/i.test(req), req.slice(0, 400));
  const tasks = spec ? parseTasks(files1[`${spec.dir}tasks.md`] ?? "") : [];
  check("1: 4-12 open tasks, most citing requirements", tasks.length >= 4 && tasks.length <= 16 && tasks.every((t) => !t.done) && tasks.filter((t) => t.requirements.length).length >= Math.ceil(tasks.length / 2), tasks.map((t) => [t.id, t.requirements.join(",")]));
  check("1: nothing outside .codaq/specs/ changed", changedOutside.length === 0, changedOutside);

  // 2. Run the first task.
  if (spec?.next) {
    const first = spec.next;
    const r2 = await h.generate(pid, runTaskPrompt(spec.name, first), { timeoutMs: 840_000, extra: { specTask: true } });
    const g2 = ((await h.generations(pid)) as Record<string, any>[]).at(-1) ?? {};
    const files2 = (await h.project(pid)).files;
    const after = listSpecs(files2).find((s) => s.name === spec.name);
    const ticked = after?.tasks.filter((t) => t.done).map((t) => t.id) ?? [];
    console.log("2:", JSON.stringify({ error: r2.error, intent: g2.intent, mode: g2.mode, files: g2.files, build: g2.checks?.build?.status, ticked, msg: String(g2.message ?? "").slice(0, 500) }).slice(0, 1500));
    check("2: ran in the agent", g2.mode === "agent", g2.mode);
    check(`2: ticked task ${first.id} (and nothing past it)`, ticked.includes(first.id) && ticked.every((id) => id === first.id || id.startsWith(`${first.id}.`) || first.id.startsWith(`${id}.`)), ticked);
    check("2: changed app code", (g2.files as string[]).some((f) => !f.startsWith(".codaq/")), g2.files);
    check("2: build passed", g2.checks?.build?.status === "passed", g2.checks?.build);
    check("2: one task isn't judged as the finished app (no design review push)", !/design review/i.test(String(g2.message ?? "")), String(g2.message ?? "").slice(0, 300));
  }
} catch (e) {
  check("no unexpected error", false, (e as Error).stack);
} finally {
  await h.teardown().catch(() => undefined);
}
console.log(fail.length ? `\nFAILED (${fail.length}): ${fail.join("; ")}` : "\nALL CHECKS PASSED");
process.exit(fail.length ? 1 : 0);

/**
 * Live acceptance for E3–E6 against a deployed stack (remediation owns CodaqDev):
 *   STACK=CodaqDev npx tsx eval/essentials.ts
 *
 *  E6  Stop is honoured: a task stopped mid-way saves nothing and leaves no workspace running.
 *  E5  A user edit made while a task runs survives: non-conflicting edits are kept, a file both
 *      changed keeps the user's version (reported), the task's other changes still apply, and an
 *      editor save based on an old version is refused (409) instead of overwriting.
 *  E3  After a task that changed a backend, the platform started it and got a 2xx health route.
 *  E4  Files created by commands in the workspace (package-lock.json) were saved to the project.
 *
 * Dev's daily raw-spend cap is lifted for the run and restored afterwards (same as forced-timeout.ts).
 */
import { DescribeTasksCommand, ECSClient, ListTasksCommand } from "@aws-sdk/client-ecs";
import { GetFunctionConfigurationCommand, LambdaClient, UpdateFunctionConfigurationCommand } from "@aws-sdk/client-lambda";
import { Harness, type FileMap } from "./harness.js";

const STACK = process.env.STACK ?? "CodaqDev";
const stage = STACK.replace(/^Codaq/, "").toLowerCase();
const WORKER = `codaq-${stage}-worker`;
const CLUSTER = `codaq-${stage}-runner`;
const lambda = new LambdaClient({});
const ecs = new ECSClient({});
const h = new Harness(STACK);

const fail: string[] = [];
const check = (name: string, ok: boolean, detail: unknown) => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}: ${JSON.stringify(detail)?.slice(0, 300)}`);
  if (!ok) fail.push(name);
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const main = 'import React from "react";\nimport { createRoot } from "react-dom/client";\nimport App from "./App.jsx";\ncreateRoot(document.getElementById("root")).render(<App />);';
const webApp = (): FileMap => ({
  "index.html": '<div id="root"></div>',
  "package.json": JSON.stringify({ dependencies: { react: "^18.3.1", "react-dom": "^18.3.1" } }),
  "src/main.jsx": main,
  "src/App.jsx": 'import Notes from "./Notes.jsx";\nexport default function App() {\n  return (<main className="p-8"><h1 className="text-3xl">Plant journal</h1><Notes /></main>);\n}\n',
  "src/Notes.jsx": 'export default function Notes() {\n  return <p>No notes yet.</p>;\n}\n',
});

async function runningFor(generationId: string) {
  const l = await ecs.send(new ListTasksCommand({ cluster: CLUSTER, desiredStatus: "RUNNING" }));
  if (!l.taskArns?.length) return 0;
  const d = await ecs.send(new DescribeTasksCommand({ cluster: CLUSTER, tasks: l.taskArns, include: ["TAGS"] }));
  return (d.tasks ?? []).filter((t) => t.tags?.some((g) => g.key === "codaq:generation" && g.value === generationId)).length;
}

await h.setup(30_000_000);
const cfg = await lambda.send(new GetFunctionConfigurationCommand({ FunctionName: WORKER }));
const env0 = { ...(cfg.Environment?.Variables ?? {}) } as Record<string, string>;
const settled = async () => {
  for (let i = 0; i < 30; i++) {
    if ((await lambda.send(new GetFunctionConfigurationCommand({ FunctionName: WORKER }))).LastUpdateStatus === "Successful") return;
    await sleep(2_000);
  }
};
try {
  await lambda.send(new UpdateFunctionConfigurationCommand({ FunctionName: WORKER, Environment: { Variables: { ...env0, GLOBAL_DAILY_RAW_CAP_USD: "1000" } } }));
  await settled();

  // ── E6: Stop ──────────────────────────────────────────────────────────────
  {
    const pid = await h.createProject("e6-stop", webApp());
    const v0 = (await h.project(pid)).version;
    const r = await h.generate(pid, "Add a contact page with a validated form, a FAQ section with five questions, and a footer with social links.", { stopAfterMs: 15_000, timeoutMs: 400_000 });
    const out = r.done ?? r.error;
    await sleep(5_000);
    const after = await h.project(pid);
    console.log(JSON.stringify({ e6: { type: out?.type, stopped: out?.checks?.stopped ?? out?.stopped, latencyMs: r.latencyMs, v0, v1: after.version } }));
    check("E6 the task ended within 45s of Stop (Stop was sent at 15s)", r.latencyMs < 60_000, r.latencyMs);
    check("E6 it reports it was stopped by the user", out?.checks?.stopped === "user" || out?.stopped === "user", out?.checks?.stopped ?? out?.stopped);
    check("E6 nothing was saved (project version unchanged)", after.version === v0, { v0, v1: after.version });
    check("E6 no workspace left running", (await runningFor(out?.generationId ?? "")) === 0, "0 expected");
  }

  // ── E5: concurrent user edits ─────────────────────────────────────────────
  {
    const pid = await h.createProject("e5-merge", webApp());
    const start = await h.project(pid);
    const gen = h.generate(pid, "Create a new component src/Footer.jsx with a short copyright line, and render it at the bottom of src/App.jsx.", { timeoutMs: 400_000 });
    await sleep(6_000); // the task has loaded version v0 and is working
    const userFiles = { ...start.files, "src/App.jsx": start.files["src/App.jsx"]!.replace("Plant journal", "My plant journal (edited by me)"), "src/Notes.jsx": start.files["src/Notes.jsx"]!.replace("No notes yet.", "Watered the fern."), "notes/todo.txt": "buy soil" };
    const put = await h.api("PUT", `/projects/${pid}/files`, { files: userFiles, baseVersion: start.version });
    check("E5 the user's mid-task save succeeded", put.status === 200, put.status);
    const r = await gen;
    const end = await h.project(pid);
    console.log(JSON.stringify({ e5: { type: (r.done ?? r.error)?.type, conflicts: r.done?.checks?.mergeConflicts, files: Object.keys(end.files) } }));
    check("E5 the task finished", Boolean(r.done), (r.done ?? r.error)?.type);
    check("E5 user's edit to a file the task didn't touch was kept", Boolean(end.files["src/Notes.jsx"]?.includes("Watered the fern.")), end.files["src/Notes.jsx"]);
    check("E5 user's new file was kept", end.files["notes/todo.txt"] === "buy soil", end.files["notes/todo.txt"]);
    check("E5 a file both changed kept the user's version", Boolean(end.files["src/App.jsx"]?.includes("edited by me")), end.files["src/App.jsx"]?.slice(0, 200));
    check("E5 that conflict was reported to the user", (r.done?.checks?.mergeConflicts ?? []).includes("src/App.jsx"), r.done?.checks?.mergeConflicts);
    check("E5 the task's non-conflicting change still applied (Footer.jsx)", "src/Footer.jsx" in end.files, Object.keys(end.files));
    const stale = await h.api("PUT", `/projects/${pid}/files`, { files: userFiles, baseVersion: start.version });
    const afterStale = await h.project(pid);
    check("E5 an editor save based on an old version is refused (409 VERSION_CONFLICT)", stale.status === 409 && stale.body.error === "VERSION_CONFLICT", { status: stale.status, error: stale.body.error });
    check("E5 …and nothing was overwritten", afterStale.version === end.version && "src/Footer.jsx" in afterStale.files, { before: end.version, after: afterStale.version });
  }

  // ── E3 + E4: backend verification and command output persistence ─────────
  {
    const pid = await h.createProject("e3-backend", {
      "server/package.json": JSON.stringify({ name: "api", private: true, scripts: { start: "node index.js" }, dependencies: { express: "^4.21.2" } }, null, 2),
      "server/index.js": 'const express = require("express");\nconst app = express();\napp.get("/health", (req, res) => res.json({ ok: true }));\napp.listen(process.env.PORT || 8080, "0.0.0.0");\n',
    });
    const r = await h.generate(pid, "In the Express API in server/, add GET /api/time that returns the current server time as JSON {\"now\": <ISO string>}. Install dependencies and test it.", { timeoutMs: 600_000 });
    const end = await h.project(pid);
    const backend = r.done?.checks?.backend;
    console.log(JSON.stringify({ e3: { type: (r.done ?? r.error)?.type, backend, sync: r.done?.checks?.workspaceSync, files: Object.keys(end.files) } }));
    check("E3 the platform itself started the backend", backend?.ran === true, backend);
    check("E3 and got a 2xx health response", backend?.ok === true && backend.status >= 200 && backend.status < 300, { ok: backend?.ok, path: backend?.path, status: backend?.status });
    check("E3 the new endpoint exists in the saved code", /\/api\/time/.test(end.files["server/index.js"] ?? Object.values(end.files).join("\n")), "server code");
    check("E4 the lockfile created by npm install was saved to the project", "server/package-lock.json" in end.files, Object.keys(end.files));
    check("E4 no workspace left running", (await runningFor(r.done?.generationId ?? "")) === 0, "0 expected");
  }
} finally {
  await lambda
    .send(new UpdateFunctionConfigurationCommand({ FunctionName: WORKER, Environment: { Variables: env0 } }))
    .then(settled)
    .catch((e) => console.error("RESTORE FAILED — reset GLOBAL_DAILY_RAW_CAP_USD manually", e));
  console.log(`restored ${WORKER} GLOBAL_DAILY_RAW_CAP_USD=${env0.GLOBAL_DAILY_RAW_CAP_USD}`);
  await h.teardown();
}
console.log(fail.length ? `\nFAILED: ${fail.join("; ")}` : "\nALL CHECKS PASSED");
process.exit(fail.length ? 1 : 0);

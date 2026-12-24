/**
 * Live acceptance: talking to a running agent (steering), permission prompts, autonomous mode.
 *   STACK=CodaqDev npx tsx eval/interaction.ts
 * Takes the shared test-account lock; lifts dev's daily raw-spend cap for the run and restores it.
 */
import { GetFunctionConfigurationCommand, LambdaClient, UpdateFunctionConfigurationCommand } from "@aws-sdk/client-lambda";
import { Harness, type FileMap } from "./harness.js";

const STACK = process.env.STACK ?? "CodaqDev";
const WORKER = `codaq-${STACK.replace(/^Codaq/, "").toLowerCase()}-worker`;
const lambda = new LambdaClient({});
const h = new Harness(STACK);
const only = process.env.ONLY?.split(",");
const want = (k: string) => !only || only.includes(k);

const fail: string[] = [];
const check = (name: string, ok: boolean, detail: unknown) => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}: ${JSON.stringify(detail)?.slice(0, 260)}`);
  if (!ok) fail.push(name);
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const app = (): FileMap => ({
  "index.html": '<div id="root"></div>',
  "package.json": JSON.stringify({ dependencies: { react: "^18.3.1", "react-dom": "^18.3.1" } }),
  "src/main.jsx": 'import React from "react";\nimport { createRoot } from "react-dom/client";\nimport App from "./App.jsx";\ncreateRoot(document.getElementById("root")).render(<App />);',
  "src/App.jsx": 'export default function App() {\n  return (\n    <main className="p-8">\n      <h1 className="text-3xl font-bold">Bean There Coffee</h1>\n      <p>Fresh coffee every morning.</p>\n    </main>\n  );\n}\n',
  "src/Legacy.jsx": "export default function Legacy() {\n  return <div>Old banner</div>;\n}\n",
});

await h.setup(30_000_000);
const env0 = { ...((await lambda.send(new GetFunctionConfigurationCommand({ FunctionName: WORKER }))).Environment?.Variables ?? {}) } as Record<string, string>;
const settled = async () => {
  for (let i = 0; i < 30; i++) {
    if ((await lambda.send(new GetFunctionConfigurationCommand({ FunctionName: WORKER }))).LastUpdateStatus === "Successful") return;
    await sleep(2_000);
  }
};
try {
  await lambda.send(new UpdateFunctionConfigurationCommand({ FunctionName: WORKER, Environment: { Variables: { ...env0, GLOBAL_DAILY_RAW_CAP_USD: "1000" } } }));
  await settled();

  // ── Live steering ─────────────────────────────────────────────────────────
  if (want("steer")) {
    const pid = await h.createProject("steer", app());
    let sent = false;
    const msgs = await h.converse(pid, "Add a footer to the page with the text '© Bean There Coffee'.", (m, reply) => {
      if (!sent && m.type === "status" && m.mode === "agent" && m.generationId) {
        sent = true;
        setTimeout(() => reply({ action: "steer", generationId: m.generationId, clientId: "steer-1", text: "Also change the main heading to exactly: Bean There Roastery" }), 4_000);
      }
    });
    const done = msgs.find((m) => m.type === "done");
    const ack = msgs.find((m) => m.type === "steer_ack");
    const { files } = await h.project(pid);
    const code = Object.values(files).join("\n");
    console.log(JSON.stringify({ steer: { done: Boolean(done), ack, steered: done?.checks?.steered } }));
    check("steer: the task finished", Boolean(done), done?.type ?? msgs.at(-1));
    check("steer: the mid-task message was acknowledged as applied", Boolean(ack?.ids?.includes("steer-1")), ack);
    check("steer: the original request was done (footer)", /© Bean There Coffee/.test(code), "footer text");
    check("steer: the mid-task change was applied (new heading)", /Bean There Roastery/.test(code), "heading text");
  }

  // ── Permission: declined ─────────────────────────────────────────────────
  if (want("deny")) {
    const pid = await h.createProject("perm-deny", app());
    const msgs = await h.converse(pid, "Delete the file src/Legacy.jsx — it isn't used anywhere.", (m, reply) => {
      if (m.type === "permission_request") reply({ action: "permission", generationId: m.generationId, requestId: m.requestId, decision: "denied" });
    });
    const req = msgs.find((m) => m.type === "permission_request");
    const done = msgs.find((m) => m.type === "done");
    const { files } = await h.project(pid);
    console.log(JSON.stringify({ deny: { req: req && { kind: req.kind, title: req.title }, permissions: done?.checks?.permissions } }));
    check("deny: Codaq asked before deleting the user's file", req?.kind === "delete", req && { kind: req.kind, title: req.title });
    check("deny: the task finished", Boolean(done), done?.type);
    check("deny: the file was NOT deleted", "src/Legacy.jsx" in files, Object.keys(files));
    check("deny: the decision is recorded on the result", done?.checks?.permissions?.[0]?.decision === "denied", done?.checks?.permissions);
  }

  // ── Permission: allowed ───────────────────────────────────────────────────
  if (want("allow")) {
    const pid = await h.createProject("perm-allow", app());
    const msgs = await h.converse(pid, "Delete the file src/Legacy.jsx — it isn't used anywhere.", (m, reply) => {
      if (m.type === "permission_request") reply({ action: "permission", generationId: m.generationId, requestId: m.requestId, decision: "approved" });
    });
    const req = msgs.find((m) => m.type === "permission_request");
    const { files } = await h.project(pid);
    check("allow: Codaq asked first", req?.kind === "delete", req?.kind);
    check("allow: after approval the file was deleted", !("src/Legacy.jsx" in files), Object.keys(files));
  }

  // ── Autonomous mode ───────────────────────────────────────────────────────
  if (want("auto")) {
    const pid = await h.createProject("perm-auto", app());
    const msgs = await h.converse(pid, "Delete the file src/Legacy.jsx — it isn't used anywhere.", () => undefined, { autonomy: "auto" });
    const req = msgs.find((m) => m.type === "permission_request");
    const done = msgs.find((m) => m.type === "done");
    const { files } = await h.project(pid);
    console.log(JSON.stringify({ auto: { permissions: done?.checks?.permissions, autonomy: done?.checks?.autonomy } }));
    check("auto: no permission prompt in autonomous mode", !req, req?.title);
    check("auto: the file was deleted without waiting", !("src/Legacy.jsx" in files), Object.keys(files));
    check("auto: the auto-approval is recorded for audit", done?.checks?.permissions?.[0]?.auto === true, done?.checks?.permissions);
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

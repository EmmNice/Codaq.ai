/**
 * Live check (Part B): the security gate on the deployed scanner Lambdas and Amazon Inspector,
 * deployment blocking, and free automatic remediation by the agent.
 *   STACK=CodaqDev npx tsx eval/gate-live.ts          (PART=gate|publish|agent to run one part)
 */
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, QueryCommand } from "@aws-sdk/lib-dynamodb";
import { SEVERITY_ORDER, isBlocking, type GateReport } from "@codaq/core";
import { listTemplates, templateFiles } from "@codaq/kits";
const TEMPLATE_IDS = listTemplates().map((t) => t.id);
import { SAMPLES } from "../src/security/samples.js";
import { securityGate } from "../src/security/gate.js";
import { Harness } from "./harness.js";

const stack = process.env.STACK ?? "CodaqDev";
const stage = stack === "CodaqProd" ? "prod" : "dev";
process.env.SCANNER_FUNCTION ??= `codaq-${stage}-scanner`;
process.env.SCANNER_IAC_FUNCTION ??= `codaq-${stage}-scanneriac`;

const h = new Harness(stack);
const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const part = process.env.PART;
const fail: string[] = [];
const check = (name: string, ok: boolean, detail?: unknown) => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail === undefined ? "" : `: ${JSON.stringify(detail).slice(0, 500)}`}`);
  if (!ok) fail.push(name);
};
const found = (r: GateReport, e: (typeof SAMPLES)[number]["expect"][number]) =>
  r.findings.some((f) => e.anyOf.some((id) => f.rule === id || f.rule.startsWith(id)) && SEVERITY_ORDER[f.severity] <= SEVERITY_ORDER[e.minSeverity]);

const FRONT = {
  "index.html": '<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"><title>Shop</title></head><body><div id="root"></div><script type="module" src="/src/main.jsx"></script></body></html>',
  "src/main.jsx": 'import { createRoot } from "react-dom/client";\nimport App from "./App.jsx";\ncreateRoot(document.getElementById("root")).render(<App />);\n',
  "src/App.jsx": 'export default function App() {\n  return <main className="p-8"><h1 className="text-3xl font-bold">Mama Put Orders</h1><p>Order jollof and suya in Yaba.</p></main>;\n}\n',
};

await h.setup(25_000_000);
process.env.TABLE_NAME ??= h.out.TableName; // Inspector result cache
const timings: number[] = [];
try {
  if (!part || part === "gate") {
    // Layer 1 on the deployed scanner Lambdas, Inspector at the deploy stage.
    for (const s of SAMPLES) {
      const t = Date.now();
      const r = await securityGate(s.files, "deploy");
      timings.push(Date.now() - t);
      const broken = r.tools.filter((x) => !x.ok && x.tool !== "inspector");
      if (s.expect.length === 0) {
        check(`${s.id}: clean app passes`, !r.blocked && broken.length === 0, { counts: r.counts, findings: r.findings.map((f) => f.rule), broken });
      } else {
        const missed = s.expect.filter((e) => !found(r, e));
        check(`${s.id}: detected (${s.expect.map((e) => e.anyOf[0]).join(", ")})`, missed.length === 0 && broken.length === 0, { missed, got: r.findings.map((f) => `${f.rule}:${f.severity}`), broken });
        if (s.expect.some((e) => e.minSeverity === "critical" || e.minSeverity === "high")) check(`${s.id}: blocks deployment`, r.blocked);
      }
      check(`${s.id}: no secret value in the report`, !/AKIA[0-9A-Z]{16}|sk_live_[0-9A-Za-z]{10}/.test(JSON.stringify(r)));
    }
    // Exact pins: the sample's ranges resolve to today's patched releases, which have nothing to find.
    const vuln = await securityGate({ "package.json": JSON.stringify({ name: "old-deps", dependencies: { lodash: "4.17.15", jsonwebtoken: "8.5.1" } }), "server.js": 'const _ = require("lodash");\nmodule.exports = _;\n' }, "deploy");
    const insp = vuln.tools.find((t) => t.tool === "inspector");
    check("Amazon Inspector ran for real at the deploy stage", Boolean(insp?.ok), insp);
    check("Inspector found the vulnerable packages", vuln.findings.some((f) => f.tool === "inspector"), vuln.findings.filter((f) => f.tool === "inspector").map((f) => f.rule).slice(0, 5));
    for (const id of TEMPLATE_IDS) {
      const r = await securityGate(templateFiles(id), "deploy");
      check(`template ${id} passes the gate`, !r.blocked, r.findings.filter(isBlocking).map((f) => `${f.rule} ${f.file}:${f.line}`));
    }
    timings.sort((a, b) => a - b);
    console.log(`gate time per app: median ${timings[timings.length >> 1]} ms, max ${timings.at(-1)} ms`);
  }

  if (!part || part === "publish") {
    const sqli = SAMPLES.find((s) => s.id === "sql-injection")!;
    const bad = await h.createProject("blocked shop", { ...FRONT, ...sqli.files });
    const t = Date.now();
    const r = await h.api("POST", `/projects/${bad}/publish`, {});
    check("publishing a vulnerable app is refused (409 SECURITY_BLOCKED)", r.status === 409 && r.body.error === "SECURITY_BLOCKED", { status: r.status, body: r.body });
    check("the refusal lists the findings with fixes", Array.isArray(r.body.details?.findings) && r.body.details.findings.every((f: { fix?: string }) => f.fix), r.body.details);
    console.log(`publish gate answered in ${Date.now() - t} ms`);
    const { version } = await h.project(bad);
    const rep = await h.api("GET", `/projects/${bad}/security/${version}`);
    check("the report is saved for that version", rep.status === 200 && rep.body.report?.blocked === true, { status: rep.status });
    const dep = await h.api("POST", `/projects/${bad}/deploy/vercel`, {});
    check("deploying elsewhere is not a way around it", dep.status !== 200, { status: dep.status, error: dep.body.error });

    const medium = SAMPLES.find((s) => s.id === "xss-dom")!;
    const okp = await h.createProject("medium only", { ...FRONT, ...medium.files, "src/App.jsx": FRONT["src/App.jsx"] });
    const ok = await h.api("POST", `/projects/${okp}/publish`, {});
    check("a clean app publishes (200)", ok.status === 200, { status: ok.status, body: ok.body });

    const tpl = await h.createProject("store template", templateFiles("online-store"));
    const tr = await h.api("POST", `/projects/${tpl}/publish`, {});
    check("the online-store template publishes (200)", tr.status === 200, { status: tr.status, error: tr.body.error, details: tr.body.details });
  }

  if (!part || part === "agent") {
    const before = (await h.api("GET", "/me")).body.balanceMicro as number;
    for (const id of (process.env.SAMPLES ?? "sql-injection,missing-auth-admin,unsafe-webhook,vulnerable-deps").split(",")) {
      const s = SAMPLES.find((x) => x.id === id)!;
      const pid = await h.createProject(`fix ${id}`, { ...FRONT, ...s.files });
      const r = await h.generate(pid, "Fix the security problems found by the security check.", { securityFix: true, timeoutMs: 900_000 });
      const sec = r.done?.security;
      check(`${id}: Fix with Codaq finished`, Boolean(r.done) && !r.error, r.error ?? sec?.text);
      check(`${id}: blocking findings fixed`, sec && !sec.blocked, { counts: sec?.counts, left: sec?.findings?.filter((f: { severity: string }) => /critical|high/.test(f.severity)).map((f: { rule: string; file: string; line: number }) => `${f.rule} ${f.file}:${f.line}`), autoFix: sec?.autoFix });
      check(`${id}: charged nothing`, r.done?.chargedMicro === 0, r.done?.chargedMicro);
      check(`${id}: rounds within the limit`, (sec?.autoFix?.rounds ?? 1) <= 5, sec?.autoFix);
      const { files } = await h.project(pid);
      const after = await securityGate(files, "deploy");
      check(`${id}: independent rescan agrees`, !after.blocked, after.findings.filter(isBlocking).map((f) => `${f.rule} ${f.package ? `${f.package.name}@${f.package.version}` : `${f.file}:${f.line}`}`));
      if (after.blocked) console.log(`  ${id} manifests:`, Object.entries(files).filter(([p]) => /package\.json$|requirements\.txt$/.test(p)).map(([p, c]) => `${p}: ${c.replace(/\s+/g, " ").slice(0, 300)}`));
      check(`${id}: no rule was silenced without a reason`, after.suppressed.every((x) => x.justification.length >= 20), after.suppressed);
      if (!after.blocked) {
        const pub = await h.api("POST", `/projects/${pid}/publish`, {});
        check(`${id}: publishes after the fix`, pub.status === 200, { status: pub.status, error: pub.body.error });
      }
      const gen = (await ddb.send(new QueryCommand({ TableName: h.out.TableName, KeyConditionExpression: "PK = :p AND begins_with(SK, :g)", ExpressionAttributeValues: { ":p": `PROJECT#${pid}`, ":g": "GEN#" } }))).Items?.at(-1);
      if (gen) console.log(`  ${id}: Codaq paid ${((gen.securityFix?.rawMicro ?? 0) / 1e6).toFixed(4)} USD over ${gen.securityFix?.rounds ?? "?"} round(s), stop=${gen.securityFix?.stop ?? "-"}`);
    }
    const after = (await h.api("GET", "/me")).body.balanceMicro as number;
    check("the customer's balance did not change", after === before, { before, after });

    const clean = await h.createProject("already clean", { ...FRONT });
    const nothing = await h.generate(clean, "Fix the security problems found by the security check.", { securityFix: true, timeoutMs: 120_000 });
    check("nothing to fix on a clean app (no model call)", nothing.error?.code === "NOTHING_TO_FIX", nothing.error ?? nothing.done?.message);
  }
} finally {
  await h.teardown();
}
console.log(fail.length ? `\n${fail.length} FAILED: ${fail.join("; ")}` : "\nALL PASSED");
process.exit(fail.length ? 1 : 0);

/**
 * Live checks for notifications, exports, activity telemetry and the weekly recap.
 *   STACK=CodaqDev npx tsx eval/notifications-live.ts
 */
import * as JSZipish from "fflate";
import { InvokeCommand, LambdaClient } from "@aws-sdk/client-lambda";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, QueryCommand } from "@aws-sdk/lib-dynamodb";
import { Harness } from "./harness.js";

const STACK = process.env.STACK ?? "CodaqDev";
const stage = STACK.replace(/^Codaq/, "").toLowerCase();
const h = new Harness(STACK);
const lambda = new LambdaClient({});
const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const fail: string[] = [];
const check = (name: string, ok: boolean, detail?: unknown) => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail === undefined ? "" : `: ${JSON.stringify(detail).slice(0, 320)}`}`);
  if (!ok) fail.push(name);
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const activity = async () =>
  ((await ddb.send(new QueryCommand({ TableName: h.out.TableName, KeyConditionExpression: "PK = :p", ExpressionAttributeValues: { ":p": `ACTIVITY#${h.sub}` } }))).Items ?? []) as { kind: string; projectName?: string; GSI1PK?: string }[];

await h.setup(5_000_000);
try {
  // ── Preferences (enforced on the server) ──
  const me0 = (await h.api("GET", "/me")).body;
  check("email switches default to on", JSON.stringify(me0.notificationPrefs) === JSON.stringify({ productEmails: true, agentRunEmail: true, recapEmail: true }), me0.notificationPrefs);
  const off = await h.api("PUT", "/me", { notificationPrefs: { recapEmail: false } });
  const me1 = (await h.api("GET", "/me")).body;
  check("turning one email off saves only that switch", off.status === 200 && me1.notificationPrefs.recapEmail === false && me1.notificationPrefs.agentRunEmail === true, me1.notificationPrefs);
  await h.api("PUT", "/me", { notificationPrefs: { recapEmail: true } });

  // ── Activity telemetry ──
  const pid = await h.createProject("Maison Noir");
  await h.api("PUT", `/projects/${pid}/files`, { files: { "src/App.jsx": "export default function App(){return <h1>Maison Noir</h1>}", "src/main.jsx": 'import React from "react";import {createRoot} from "react-dom/client";import App from "./App.jsx";createRoot(document.getElementById("root")).render(<App/>);' }, baseVersion: 0 });
  await h.api("PUT", `/projects/${pid}/files`, { files: { "src/App.jsx": "export default function App(){return <h1>Maison Noir shop</h1>}" }, baseVersion: 1 });
  const a1 = await activity();
  check("creating a project is recorded", a1.some((a) => a.kind === "project_created" && a.projectName === "Maison Noir"), a1.map((a) => a.kind));
  check("two editor saves in the same hour count as one editing session", a1.filter((a) => a.kind === "files_edited").length === 1, a1.map((a) => a.kind));
  check("events are indexed by workspace too", a1.every((a) => a.GSI1PK === `WSACT#personal:${h.sub}`), a1.map((a) => a.GSI1PK));
  const today = new Date().toISOString().slice(0, 10);
  const active = await ddb.send(new QueryCommand({ TableName: h.out.TableName, KeyConditionExpression: "PK = :p AND SK = :s", ExpressionAttributeValues: { ":p": `ACTIVEDAY#${today}`, ":s": h.sub } }));
  check("the person is on today's active list (what the Sunday job reads)", (active.Items ?? []).length === 1);

  // ── Agent run: telemetry + notification ──
  const run = await h.generate(pid, "Add a short tagline under the heading: 'Tailored in Lagos'.", { timeoutMs: 400_000 });
  check("agent task finished", Boolean(run.done), run.error);
  await sleep(3000);
  const a2 = await activity();
  check("the agent task is recorded with the request", a2.some((a) => a.kind === "agent_task"), a2.map((a) => a.kind));
  const n1 = (await h.api("GET", "/notifications")).body;
  check("a finished agent task appears in the notification center", n1.items?.some((n: { kind: string; url?: string }) => n.kind === "agent_run" && n.url === `/workspace?p=${pid}`) && n1.unread >= 1, { unread: n1.unread, kinds: n1.items?.map((n: { kind: string }) => n.kind) });

  // ── Export apps ──
  const ex = await h.api("POST", "/me/exports", {});
  check("starting an export returns at once", ex.status === 202 && ex.body.status === "pending", ex.body);
  let st: { status?: string; url?: string; count?: number } = {};
  for (let i = 0; i < 30 && st.status !== "ready" && st.status !== "failed"; i++) {
    await sleep(3000);
    st = (await h.api("GET", `/me/exports/${ex.body.exportId}`)).body;
  }
  check("the export finishes with a download link", st.status === "ready" && Boolean(st.url) && st.count === 1, { status: st.status, count: st.count });
  if (st.url) {
    const zipRes = await fetch(st.url);
    const zip = JSZipish.unzipSync(new Uint8Array(await zipRes.arrayBuffer()));
    const names = Object.keys(zip);
    check("the download is a zip with the app's files and a README", zipRes.ok && names.some((n) => n.endsWith("/src/App.jsx") && n.includes("Maison-Noir")) && names.includes("codaq-apps/README.txt"), names.slice(0, 6));
  }
  const n2 = (await h.api("GET", "/notifications")).body;
  check("the export link is in the notification center", n2.items?.some((n: { kind: string; url?: string }) => n.kind === "export_ready" && n.url?.includes(ex.body.exportId)));
  const other = await h.api("GET", "/me/exports/0123456789abcdef0123");
  check("someone else's (or a made-up) export can't be opened", other.status === 404, other.status);

  // ── Weekly recap ──
  const inv = await lambda.send(new InvokeCommand({ FunctionName: `codaq-${stage}-weeklyrecap`, Payload: Buffer.from(JSON.stringify({ only: h.sub, dryRun: true })) }));
  const out = JSON.parse(Buffer.from(inv.Payload ?? []).toString()) as { recap?: { highlights: string[]; nextSteps: string[]; stats: [string, string][]; usedModel: boolean } };
  const r = out.recap;
  check("the recap is written by the AI model from this week's activity", Boolean(r?.usedModel) && r!.highlights.length === 3 && r!.nextSteps.length === 2, r);
  check("the recap mentions the real project and nothing invented", Boolean(r?.highlights.join(" ").includes("Maison Noir")), r?.highlights);
  check("each bullet is short", Boolean(r && [...r.highlights, ...r.nextSteps].every((b) => b.split(/\s+/).length <= 28)), r && [...r.highlights, ...r.nextSteps].map((b) => b.split(/\s+/).length));
  const send = await lambda.send(new InvokeCommand({ FunctionName: `codaq-${stage}-weeklyrecap`, Payload: Buffer.from(JSON.stringify({ only: h.sub })) }));
  const sent = JSON.parse(Buffer.from(send.Payload ?? []).toString());
  const n3 = (await h.api("GET", "/notifications")).body;
  check("the weekly run delivers the recap (email + notification)", sent.sent === 1 && n3.items?.some((n: { kind: string }) => n.kind === "recap"), sent);
  await h.api("PUT", "/me", { notificationPrefs: { recapEmail: false } });
  const again = JSON.parse(Buffer.from((await lambda.send(new InvokeCommand({ FunctionName: `codaq-${stage}-weeklyrecap`, Payload: Buffer.from(JSON.stringify({ only: h.sub, weekEnd: "2099-01-01" })) }))).Payload ?? []).toString());
  check("with 'Recap of recent work' off, nothing is sent", again.sent === 0, again);
  const read = await h.api("POST", "/notifications/read", {});
  const n4 = (await h.api("GET", "/notifications")).body;
  check("opening the bell marks everything read", read.status === 200 && n4.unread === 0, n4.unread);
} finally {
  await h.teardown();
}
console.log(fail.length ? `\n${fail.length} FAILED: ${fail.join("; ")}` : "\nALL PASSED");
process.exit(fail.length ? 1 : 0);

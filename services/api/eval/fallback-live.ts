/**
 * Live test on Lab of the phased-build quota fallback and the per-task credit cap.
 *  A. One full phase where Claude Sonnet 4.6 answers with the real daily-quota error (lab-only
 *     switch testThrottleModel on the test account's profile): the phase must switch to Claude
 *     Opus 4.6, finish, pass its tests, and charge no more than the credit it reserved.
 *  B. The next phase with only $3 of credit: the reservation is $3 and the phase must stop at its
 *     budget without charging more, keeping the working app from phase A.
 *
 *   STEP=A|B|report STACK=CodaqLab npx tsx eval/fallback-live.ts   (state in results/fallback-run.json)
 */
import { readFileSync, writeFileSync, mkdirSync, appendFileSync, existsSync } from "node:fs";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, GetCommand, QueryCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { CognitoIdentityProviderClient, ListUsersCommand, AdminConfirmSignUpCommand } from "@aws-sdk/client-cognito-identity-provider";
import { CloudWatchLogsClient, FilterLogEventsCommand } from "@aws-sdk/client-cloudwatch-logs";
import { parsePhases } from "@codaq/core";
import { buildApp } from "@codaq/core/preview";
import { Harness } from "./harness.js";

const STACK = process.env.STACK ?? "CodaqLab";
const STEP = process.env.STEP ?? "A";
const DIR = new URL("./results/", import.meta.url).pathname;
mkdirSync(DIR, { recursive: true });
const STATE = `${DIR}fallback-run.json`;
const LOG = `${DIR}fallback-evidence.txt`;
const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const h = new Harness(STACK);
const hh = h as unknown as { loadOutputs(): Promise<void>; login(): Promise<string>; email: string; password: string; sub: string; token: string };
const log = (s: string) => (console.log(s), appendFileSync(LOG, `${s}\n`));
const usd = (m: number) => `$${(m / 1e6).toFixed(2)}`;
type S = { email: string; password: string; sub: string; projectId: string; startedAt: string };

const SPEC = `# SPEC

## Goal
A patient register for a small private clinic: reception staff sign in and keep the list of patients.

## Phases
- [ ] 1. Foundation — a demo sign-in screen (email and password checked against one seeded staff account), the app layout with a sidebar (Dashboard, Patients) and a dashboard page with a welcome message; data kept in localStorage
- [ ] 2. Patients — a patients page: list, search by name, add a patient (name, phone, date of birth) with validation, edit and delete

## Database schema
staff(id, name, email, password_hash); patients(id, name, phone, date_of_birth, created_at) — kept in localStorage for now.

## Pages and routes
- #/login — sign in (Phase 1)
- #/ — dashboard (Phase 1)
- #/patients — patients list and form (Phase 2)

## Key decisions
- React with HashRouter and Tailwind; no backend yet.
- Demo staff account: reception@clinic.test / clinic123.

## Phase log
`;

async function account(s?: S): Promise<void> {
  await hh.loadOutputs();
  if (s) {
    Object.assign(hh, { email: s.email, password: s.password, sub: s.sub });
    hh.token = await hh.login();
    return;
  }
  hh.email = `kiro-fallback-${Date.now().toString(36)}@codaq-tests.dev`;
  const r = await h.api("POST", "/auth/signup", { email: hh.email, password: hh.password, name: "Fallback test" }, "");
  if (r.status !== 200) throw new Error(`signup failed: ${JSON.stringify(r.body)}`);
  const cg = new CognitoIdentityProviderClient({});
  const u = (await cg.send(new ListUsersCommand({ UserPoolId: h.out.UserPoolId, Filter: `email = "${hh.email}"` }))).Users![0]!;
  hh.sub = u.Attributes!.find((a) => a.Name === "sub")!.Value!;
  await cg.send(new AdminConfirmSignUpCommand({ UserPoolId: h.out.UserPoolId, Username: u.Username! }));
  hh.token = await hh.login();
}
const setProfile = (vals: Record<string, unknown>) =>
  ddb.send(new UpdateCommand({ TableName: h.out.TableName, Key: { PK: `USER#${hh.sub}`, SK: "PROFILE" }, UpdateExpression: `SET ${Object.keys(vals).map((k, i) => `#k${i} = :v${i}`).join(", ")}`, ExpressionAttributeNames: Object.fromEntries(Object.keys(vals).map((k, i) => [`#k${i}`, k])), ExpressionAttributeValues: Object.fromEntries(Object.values(vals).map((v, i) => [`:v${i}`, v])) }));
const balance = async () => Number((await ddb.send(new GetCommand({ TableName: h.out.TableName, Key: { PK: `USER#${hh.sub}`, SK: "PROFILE" }, ConsistentRead: true }))).Item?.balanceMicro ?? 0);

async function runPhase(projectId: string, run: number, timeoutMs = 1_500_000) {
  const ws = new WebSocket(`${h.out.WsUrl}?token=${hh.token}`);
  const got: any[] = [];
  const t0 = Date.now();
  await new Promise<void>((resolve, reject) => {
    const t = setTimeout(() => resolve(), timeoutMs);
    ws.onopen = () => ws.send(JSON.stringify({ action: "generate", projectId, model: "auto", autonomy: "auto", prompt: `Build Phase ${run}`, phase: { run, mode: "ask" } }));
    ws.onerror = () => (clearTimeout(t), reject(new Error("ws error")));
    ws.onmessage = (e) => {
      const m = JSON.parse(String(e.data));
      if (m.type !== "delta") got.push(m);
      if (m.type === "permission_request") ws.send(JSON.stringify({ action: "permission", generationId: m.generationId, requestId: m.requestId, decision: "approved" }));
      // A long phase continues in a fresh part: keep following until its last part ends.
      if ((m.type === "done" && !m.continues) || m.type === "error") (clearTimeout(t), resolve());
    };
  });
  try { ws.close(); } catch {}
  return { got, ms: Date.now() - t0 };
}

async function generations(projectId: string) {
  const r = await ddb.send(new QueryCommand({ TableName: h.out.TableName, KeyConditionExpression: "PK = :p AND begins_with(SK, :g)", ExpressionAttributeValues: { ":p": `PROJECT#${projectId}`, ":g": "GEN#" } }));
  return (r.Items ?? []) as any[];
}
async function reservationEvents(since: number, ids: string[]) {
  const cw = new CloudWatchLogsClient({});
  const out: string[] = [];
  for (const id of ids) {
    const r = await cw.send(new FilterLogEventsCommand({ logGroupName: "/aws/lambda/codaq-lab-worker", startTime: since, filterPattern: `"${id}"` })).catch(() => ({ events: [] as { message?: string }[] }));
    for (const e of r.events ?? []) if (/is unavailable right now|AGENT_MODEL_ERROR|PHASE_RESULT|budget|LONG_TASK/.test(e.message ?? "")) out.push(String(e.message).trim().slice(0, 300));
  }
  return out;
}

function report(label: string, gens: any[], before: number, after: number, reservedCap: number) {
  for (const g of gens) {
    const used = (g.modelsUsed ?? []) as string[];
    const charged = Number(g.chargedMicro ?? 0);
    const est = Number(g.estimateMicro ?? 0);
    log(`- ${label} ${g.generationId} part ${g.part ?? 1}: models used ${JSON.stringify(used)}, charged ${usd(charged)}, reserved ${usd(est)}, stopped ${g.stopped ?? "-"}, phase passed ${g.phase?.passed}`);
    log(`  tests: ${(g.phase?.tests ?? []).join(" · ") || "-"}`);
    log(`  CHECK charged <= reserved: ${charged <= est || est === 0 ? "yes" : "NO"}; reserved <= cap ${usd(reservedCap)}: ${est <= reservedCap ? "yes" : "NO"}`);
  }
  log(`- balance ${usd(before)} -> ${usd(after)} (spent ${usd(before - after)})`);
}

if (STEP === "A") {
  writeFileSync(LOG, `# Opus fallback and credit cap — ${STACK} — ${new Date().toISOString()}\n`);
  await account();
  const projectId = await h.createProject("Clinic register");
  await h.api("PUT", `/projects/${projectId}/files`, { files: { "SPEC.md": SPEC } });
  await setProfile({ plan: "SCALE", balanceMicro: 200_000_000, testThrottleModel: "claude-sonnet-4-6" });
  const s: S = { email: hh.email, password: hh.password, sub: hh.sub, projectId, startedAt: new Date().toISOString() };
  writeFileSync(STATE, JSON.stringify(s));
  log(`\n## A. Full phase with Sonnet 4.6 out of daily quota (simulated with the real error), project ${projectId}`);
  const before = await balance();
  const r = await runPhase(projectId, 1);
  const after = await balance();
  const notices = r.got.filter((m) => m.type === "notice" || m.type === "error").map((m) => m.message);
  const steps = r.got.filter((m) => m.type === "step" && m.step?.kind === "check").map((m) => m.step.text);
  log(`- ${Math.round(r.ms / 60000)} min; notices: ${JSON.stringify(notices).slice(0, 400)}`);
  log(`- model switch shown to the user: ${JSON.stringify(steps.filter((t: string) => /unavailable|continuing/.test(t)).slice(0, 2))}`);
  const gens = await generations(projectId);
  report("A", gens, before, after, 25_000_000);
  const files = (await h.project(projectId)).files;
  log(`- SPEC.md: ${parsePhases(files["SPEC.md"]).map((p) => `${p.done ? "[x]" : "[ ]"} ${p.n}.${p.title}`).join(" | ")}; preview build errors: ${buildApp(files, "preview").errors.length}; files: ${Object.keys(files).length}`);
  log(`- events: ${JSON.stringify(await reservationEvents(Date.parse(s.startedAt) - 60_000, gens.map((g) => g.generationId)))}`.slice(0, 2000));
}

if (STEP === "B") {
  const s: S = JSON.parse(readFileSync(STATE, "utf8"));
  await account(s);
  log(`\n## B. Next phase with only $3.00 of credit (the cap must hold)`);
  await setProfile({ balanceMicro: 3_000_000, testThrottleModel: "claude-sonnet-4-6" });
  const g0 = (await generations(s.projectId)).map((g) => g.generationId);
  const before = await balance();
  const r = await runPhase(s.projectId, 2, 1_200_000);
  const after = await balance();
  const gens = (await generations(s.projectId)).filter((g) => !g0.includes(g.generationId));
  log(`- ${Math.round(r.ms / 60000)} min; messages: ${JSON.stringify(r.got.filter((m) => m.type === "notice" || m.type === "error").map((m) => m.message)).slice(0, 500)}`);
  const done = r.got.filter((m) => m.type === "done").at(-1);
  log(`- reply: ${JSON.stringify((done?.message ?? "").slice(0, 500))}`);
  report("B", gens, before, after, 3_000_000);
  const total = gens.reduce((a, g) => a + Number(g.chargedMicro ?? 0), 0);
  log(`- CHECK total charged for the phase ${usd(total)} <= $3.00 starting credit: ${total <= 3_000_000 ? "yes" : "NO"}; balance never negative: ${after >= 0 ? "yes" : "NO"}`);
  const files = (await h.project(s.projectId)).files;
  log(`- app after B: SPEC ${parsePhases(files["SPEC.md"]).map((p) => `${p.done ? "[x]" : "[ ]"} ${p.n}`).join(" ")}; preview build errors: ${buildApp(files, "preview").errors.length}`);
  await setProfile({ testThrottleModel: "" });
}

if (STEP === "report" && existsSync(LOG)) console.log(readFileSync(LOG, "utf8"));

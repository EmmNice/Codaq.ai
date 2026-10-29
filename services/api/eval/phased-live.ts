/**
 * Acceptance test for phased building (capability phasedBuild), on a throwaway account.
 * Phases are queued by the server, so the test drives it in steps that can span several shells
 * (the account and lock are handed over with the harness snapshot):
 *
 *   STEP=plan    STACK=CodaqLab npx tsx eval/phased-live.ts   # size check + plan (SPEC.md)
 *   STEP=start   …                                            # start Phase 1, auto-continue
 *   STEP=status  …                                            # where it is (repeat)
 *   STEP=quota   CAP=1 …                                      # deliberate quota failure (platform cap), CAP=restore to undo
 *   STEP=final   …                                            # final checks + score, then cleanup
 */
import { readFileSync, writeFileSync, mkdirSync, appendFileSync } from "node:fs";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, GetCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { CloudWatchLogsClient, FilterLogEventsCommand } from "@aws-sdk/client-cloudwatch-logs";
import { buildApp } from "@codaq/core/preview";
import { parsePhases, PHASED_ANNOUNCE } from "@codaq/core";
import { Harness, type HarnessSnapshot } from "./harness.js";

const STACK = process.env.STACK ?? "CodaqLab";
const STEP = process.env.STEP ?? "status";
const DIR = new URL("./results/", import.meta.url).pathname;
mkdirSync(DIR, { recursive: true });
const STATE = `${DIR}phased-state.json`;
const LOG = `${DIR}phased-evidence.txt`;
const PROMPT = "Build a complete clinic management system with patients, appointments, billing, staff roles, and reports.";
const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const log = (s: string) => {
  console.log(s);
  appendFileSync(LOG, `${s}\n`);
};
type State = { snap: HarnessSnapshot; projectId: string; startedAt?: string; capBefore?: number | null };
const h = new Harness(STACK);

async function socketTask(projectId: string, msg: Record<string, unknown>, until: (m: any) => boolean, timeoutMs: number) {
  const token = (h as unknown as { token: string }).token;
  const ws = new WebSocket(`${h.out.WsUrl}?token=${token}`);
  const got: any[] = [];
  await new Promise<void>((resolve, reject) => {
    const t = setTimeout(() => resolve(), timeoutMs);
    ws.onopen = () => ws.send(JSON.stringify({ action: "generate", projectId, model: "auto", autonomy: "auto", ...msg }));
    ws.onerror = () => (clearTimeout(t), reject(new Error("ws error")));
    ws.onmessage = (e) => {
      const m = JSON.parse(String(e.data));
      if (m.type !== "delta" && m.type !== "step") got.push(m);
      if (m.type === "permission_request") ws.send(JSON.stringify({ action: "permission", generationId: m.generationId, requestId: m.requestId, decision: "approved" }));
      if (until(m)) (clearTimeout(t), resolve());
    };
  });
  try { ws.close(); } catch {}
  return got;
}

const gens = async (pid: string) => ((await h.api("GET", `/projects/${pid}/generations`)).body.generations ?? []) as any[];
const state = (): State => JSON.parse(readFileSync(STATE, "utf8"));
const phasedItem = async (pid: string) => (await ddb.send(new GetCommand({ TableName: h.out.TableName!, Key: { PK: `PROJECT#${pid}`, SK: "PHASED" } }))).Item;

async function workerEvents(sinceMs: number, pattern: string) {
  const cw = new CloudWatchLogsClient({});
  const stage = STACK === "CodaqLab" ? "lab" : STACK === "CodaqProd" ? "prod" : "dev";
  const out: string[] = [];
  let token: string | undefined;
  for (let i = 0; i < 10; i++) {
    const r = await cw.send(new FilterLogEventsCommand({ logGroupName: `/aws/lambda/codaq-${stage}-worker`, startTime: sinceMs, filterPattern: pattern, nextToken: token })).catch((e) => ({ events: [{ message: `logs unavailable: ${(e as Error).name}` }], nextToken: undefined }));
    for (const e of r.events ?? []) out.push(String(e.message).trim());
    token = r.nextToken;
    if (!token) break;
  }
  return out;
}

if (STEP === "plan") {
  writeFileSync(LOG, `# Phased build acceptance test — ${STACK} — ${new Date().toISOString()}\n`);
  await h.setup(250_000_000);
  await ddb.send(new UpdateCommand({ TableName: h.out.TableName, Key: { PK: `USER#${h.sub}`, SK: "PROFILE" }, UpdateExpression: "SET #p = :p", ExpressionAttributeNames: { "#p": "plan" }, ExpressionAttributeValues: { ":p": "SCALE" } }));
  const pid = await h.createProject("Clinic");
  writeFileSync(STATE, JSON.stringify({ snap: h.snapshot(), projectId: pid } satisfies State));
  const t0 = Date.now();
  const msgs = await socketTask(pid, { prompt: PROMPT }, (m) => m.type === "done" || m.type === "error", 600_000);
  const done = msgs.find((m) => m.type === "done");
  const notices = msgs.filter((m) => m.type === "notice").map((m) => m.message);
  const files = (await h.project(pid)).files;
  const phases = parsePhases(files["SPEC.md"]);
  log(`\n## 1. Size check and plan (${Math.round((Date.now() - t0) / 1000)}s)`);
  log(`- end: ${done ? "done" : JSON.stringify(msgs.find((m) => m.type === "error"))}; intent=${done?.intent}; charged=$${((done?.chargedMicro ?? 0) / 1e6).toFixed(2)}`);
  log(`- live notice: ${JSON.stringify(notices)}`);
  log(`- reply starts: ${JSON.stringify((done?.message ?? "").slice(0, 400))}`);
  log(`- SPEC.md saved: ${Boolean(files["SPEC.md"])}, ${phases.length} phases: ${phases.map((p) => `${p.n}.${p.title}`).join(" | ")}`);
  log(`- sections: ${["## Goal", "## Phases", "## Database schema", "## Pages and routes", "## Key decisions", "## Phase log"].map((s) => `${s.slice(3)}=${(files["SPEC.md"] ?? "").includes(s)}`).join(", ")}`);
  log(`- estimate: ${done?.phase?.estimate?.text ?? "-"}`);
  log(`- PASS announce: ${(done?.message ?? "").includes(PHASED_ANNOUNCE) || notices.includes(PHASED_ANNOUNCE)}; PASS plan-not-build: ${done?.intent === "phase-plan" && Object.keys(files).filter((f) => f !== "SPEC.md").length === 0}; PASS foundation-first: ${/foundation/i.test(phases[0]?.title ?? "")}`);
}

if (STEP === "start") {
  const s = state();
  await h.resume(s.snap);
  writeFileSync(STATE, JSON.stringify({ ...s, startedAt: new Date().toISOString() }));
  const msgs = await socketTask(s.projectId, { prompt: "Build Phase 1", phase: { run: 1, mode: "auto" } }, (m) => m.type === "notice" || m.type === "error", 90_000);
  log(`\n## 2. Start (auto-continue) ${new Date().toISOString()}`);
  log(`- first messages: ${JSON.stringify(msgs.slice(0, 4).map((m) => ({ type: m.type, message: m.message ?? m.stage })))}`);
}

if (STEP === "quota") {
  // Deliberate quota failure: lower the platform's daily cap (CONFIG/PLATFORM) below today's spend,
  // so the next phase hits "Codaq is at capacity" at its start; CAP=restore puts it back.
  const s = state();
  await h.resume(s.snap);
  const key = { PK: "CONFIG", SK: "PLATFORM" };
  if (process.env.CAP === "restore") {
    await ddb.send(new UpdateCommand({ TableName: h.out.TableName, Key: key, UpdateExpression: s.capBefore == null ? "REMOVE globalDailyRawCapUsd" : "SET globalDailyRawCapUsd = :v", ...(s.capBefore == null ? {} : { ExpressionAttributeValues: { ":v": s.capBefore } }) }));
    log(`- ${new Date().toISOString()} quota restored (globalDailyRawCapUsd=${s.capBefore ?? "default"})`);
  } else {
    const cur = (await ddb.send(new GetCommand({ TableName: h.out.TableName, Key: key }))).Item?.globalDailyRawCapUsd ?? null;
    writeFileSync(STATE, JSON.stringify({ ...s, capBefore: cur }));
    await ddb.send(new UpdateCommand({ TableName: h.out.TableName, Key: key, UpdateExpression: "SET globalDailyRawCapUsd = :v", ExpressionAttributeValues: { ":v": Number(process.env.CAP ?? 1) } }));
    log(`\n## 3. Deliberate quota failure ${new Date().toISOString()}: platform daily cap set to $${process.env.CAP ?? 1} (was ${cur ?? "default"})`);
  }
}

if (STEP === "status" || STEP === "final") {
  const s = state();
  await h.resume(s.snap);
  const g = await gens(s.projectId);
  const files = (await h.project(s.projectId)).files;
  const phases = parsePhases(files["SPEC.md"]);
  const item = await phasedItem(s.projectId);
  const phaseRuns = g.filter((x) => x.intent === "phase");
  console.log(`[${new Date().toISOString()}] ${phases.filter((p) => p.done).length}/${phases.length} phases done; state=${item?.status} current=${item?.current} mode=${item?.mode} total=$${((item?.totalMicro ?? 0) / 1e6).toFixed(2)}; phase runs=${phaseRuns.length}`);
  for (const r of phaseRuns) console.log(`  - ${r.prompt}: passed=${r.phase?.passed} tests=${JSON.stringify(r.phase?.tests ?? [])} cost=$${((r.phase?.costMicro ?? 0) / 1e6).toFixed(2)}`);
  if (STEP === "final") {
    const since = s.startedAt ? Date.parse(s.startedAt) - 60_000 : Date.now() - 6 * 3600_000;
    const ev = (await workerEvents(since, '?PHASE_RESULT ?PHASE_QUEUED ?PHASE_RETRY_SCHEDULED ?PHASE_RESUMED')).filter((l) => l.includes(s.projectId) || l.includes("PHASE_QUEUED") || l.includes("PHASE_RETRY"));
    const build = buildApp(files, "preview");
    log(`\n## 4. Phase runs (${phaseRuns.length})`);
    for (const r of phaseRuns) log(`- ${r.prompt} | passed=${r.phase?.passed} | ${(r.phase?.tests ?? []).join(" · ")} | cost $${((r.phase?.costMicro ?? 0) / 1e6).toFixed(2)} | status: ${r.phase?.status}`);
    log(`\n## 5. Server events`);
    for (const e of ev.slice(0, 60)) log(`- ${e.slice(0, 400)}`);
    log(`\n## 6. Final`);
    log(`- SPEC.md phases: ${phases.map((p) => `${p.done ? "[x]" : "[ ]"} ${p.n}.${p.title}`).join(" | ")}`);
    log(`- Phase log entries: ${(files["SPEC.md"] ?? "").match(/### Phase \d+/g)?.length ?? 0}`);
    log(`- files: ${Object.keys(files).length}; preview build errors: ${build.errors.length}${build.errors.length ? ` (${build.errors[0]!.file}: ${build.errors[0]!.message})` : ""}`);
    log(`- project cost: $${((item?.totalMicro ?? 0) / 1e6).toFixed(2)}; per phase: ${JSON.stringify(item?.costs ?? {})}`);
    const retried = ev.some((e) => e.includes("PHASE_RETRY_SCHEDULED"));
    const allDone = phases.length > 0 && phases.every((p) => p.done);
    const everyTested = phaseRuns.length > 0 && phaseRuns.every((r) => (r.phase?.tests ?? []).length > 0);
    const lastFeature = [...phaseRuns].reverse().find((r) => r.checks?.featureTest?.results?.length)?.checks?.featureTest?.results ?? [];
    log(`- PASS all phases done: ${allDone}; every phase shows test results: ${everyTested}; quota failure retried and resumed: ${retried}; final build clean: ${build.errors.length === 0}; last visitor test: ${lastFeature.filter((x: any) => x.works).length}/${lastFeature.length}`);
    await h.teardown();
  }
}

/**
 * Phased build acceptance test, small (3 phases), run end to end by one owner on CodaqLab:
 *   1. several phases complete, each tested before the next starts
 *   2. the user approves sensitive steps while it builds (an editor that answers like a person)
 *   3. database changes in later phases, with earlier work kept
 *   4. a deliberate failure (platform daily cap lowered to $1 at a phase boundary) and recovery
 *      (Codaq retries on its own; the cap goes back to $40; the phase runs and passes)
 *   5. every phase's completion message ("done") reaches the editor
 * Spending guard: stops at the Lab daily cap ($40 raw, never raised here) and at the first
 * "Too many tokens per day". Holds the Lab test lock for the whole run.
 *   STACK=CodaqLab npx tsx eval/phased-small-live.ts
 * Resumable: the phases run on the server, and this script can be run again (RUN_MINUTES per run,
 * default 26) to carry on with the same account, project, lock and log (state in state.json).
 * Use TEST_LOCK_LEASE_MS=2700000 so the lock outlives the gap between runs.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, GetCommand, QueryCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { CloudWatchLogsClient, FilterLogEventsCommand } from "@aws-sdk/client-cloudwatch-logs";
import { boardFromTimeline, parsePhases } from "@codaq/core";
import { buildApp } from "@codaq/core/preview";
import { Harness, type HarnessSnapshot } from "./harness.js";

const STACK = process.env.STACK ?? "CodaqLab";
// Production runs use FAILURE=stop: the user stops Phase 2 mid-build and says "continue". Production's
// platform caps are never touched (they'd affect real customers).
const PROD = STACK === "CodaqProd";
if (STACK !== "CodaqLab" && !PROD) throw new Error("Lab or Production only");
const FAILURE: "cap" | "stop" = PROD ? "stop" : process.env.FAILURE === "stop" ? "stop" : "cap";
// The owner's Lab cap (CAP_USD, default 40; raised for the acceptance runs with the owner's approval).
// This test lowers it for the failure step and puts it back, never above.
const CAP_USD = Number(process.env.CAP_USD ?? 40);
// A real database (not only the in-browser demo): each feature adds tables, so later phases change
// the schema Phase 1 created, which needs the user's approval (schema-change gate).
// CASE=clinic: the full clinic build (the customer's exact request, every planned phase kept),
// with the same checks, failure and recovery as the small inventory case.
const CLINIC = process.env.CASE === "clinic";
const PROMPT = CLINIC
  ? "Build a complete clinic management system with patients, appointments, billing, staff roles, and reports."
  : "Build a complete inventory system for a small shop with products, suppliers, stock movements, low-stock alerts and reports. Use a real PostgreSQL database on a Node/Express server: Phase 1 creates the schema (users and sessions), and each later phase adds its own tables (for example products, suppliers) with a SQL migration.";
const KEEP = CLINIC ? Infinity : 3; // phases kept from the plan (small: Foundation + 2 features)
const MAX_MS = Number(process.env.MAX_MINUTES ?? 150) * 60_000;
const DIR = new URL(`./results/artifacts/phased-${CLINIC ? "clinic" : "small"}/`, import.meta.url).pathname;
mkdirSync(DIR, { recursive: true });
const STATE = `${DIR}state.json`;
type St = {
  snap: HarnessSnapshot; pid: string; t0: number; stage: "plan" | "p1" | "fail" | "recover" | "rest" | "done";
  log: string; kept: { version: number; files: Record<string, string> } | null; capLoweredAt: number; startSpend: number;
  stoppedGen?: string; armedAt?: number; stopPhase?: number; resumed?: boolean; kept2?: { version: number; files: Record<string, string> }; approvals: { kind: string; title: string; at: number }[]; dones: { generationId: string; at: number; phase?: unknown }[]; reconnects: number; checks: { name: string; ok: boolean; detail?: unknown }[]; closes?: { at: number; code: number; reason: string }[];
};
let st: St | null = existsSync(STATE) ? (JSON.parse(readFileSync(STATE, "utf8")) as St) : null;
const saveSt = () => st && writeFileSync(STATE, JSON.stringify(st));
const LOG = st?.log ?? `${DIR}log-${new Date().toISOString().replace(/[:.]/g, "-")}.md`;
const RUN_UNTIL = Date.now() + Number(process.env.RUN_MINUTES ?? 26) * 60_000;
const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const cw = new CloudWatchLogsClient({});
const h = new Harness(STACK);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const t0 = st?.t0 ?? Date.now();
const at = () => `${new Date().toISOString().slice(11, 19)} +${Math.round((Date.now() - t0) / 60000)}m`;
const log = (s: string) => (console.log(s), appendFileSync(LOG, `${s}\n`));
const results: { name: string; ok: boolean; detail?: unknown }[] = st?.checks ?? [];
const check = (name: string, ok: boolean, detail?: unknown) => {
  results.push({ name, ok, detail });
  saveSt();
  log(`${ok ? "PASS" : "FAIL"}  ${name}${detail === undefined ? "" : `: ${JSON.stringify(detail).slice(0, 600)}`}`);
};
const PLATFORM = { PK: "CONFIG", SK: "PLATFORM" };
const setCap = (usd: number) => {
  if (PROD) return Promise.resolve(); // never on Production
  if (usd > CAP_USD) throw new Error(`refusing to raise the Lab cap above $${CAP_USD}`);
  return ddb.send(new UpdateCommand({ TableName: h.out.TableName, Key: PLATFORM, UpdateExpression: "SET globalDailyRawCapUsd = :v", ExpressionAttributeValues: { ":v": usd } }));
};
/** Today's Lab AI spend (raw AWS cost) as the platform counts it for the daily cap. */
const spentToday = async () => Number((await ddb.send(new GetCommand({ TableName: h.out.TableName, Key: { PK: "STATS", SK: `DAY#${new Date().toISOString().slice(0, 10)}` }, ConsistentRead: true }))).Item?.committedRawMicro ?? 0) / 1e6;
async function workerLog(sinceMs: number, pattern: string): Promise<string[]> {
  const out: string[] = [];
  let token: string | undefined;
  for (let i = 0; i < 20; i++) {
    const r = await cw.send(new FilterLogEventsCommand({ logGroupName: "/aws/lambda/codaq-lab-worker", startTime: sinceMs, filterPattern: pattern, nextToken: token }));
    for (const e of r.events ?? []) out.push(String(e.message));
    token = r.nextToken;
    if (!token) break;
  }
  return out;
}
const json = (l: string) => {
  try {
    return JSON.parse(l.slice(l.indexOf("{")));
  } catch {
    return null;
  }
};

// ── The editor: one socket, like the web app, answering approvals and questions ─────────────────
type Editor = { send: (m: object) => void; got: any[]; approvals: { kind: string; title: string; at: number }[]; dones: { generationId: string; at: number; phase?: unknown }[]; reconnects: number; closes: { at: number; code: number; reason: string }[]; close: () => void };
async function editor(projectId: string): Promise<Editor> {
  const ed: Editor = { send: () => undefined, got: [], approvals: st?.approvals ?? [], dones: st?.dones ?? [], reconnects: (st?.reconnects ?? 0) - 1, closes: st?.closes ?? [], close: () => undefined };
  let closed = false;
  const seen = new Set<string>();
  const open = () =>
    new Promise<void>((resolve) => {
      // The current token: a reconnect after an hour needs the refreshed one.
      const ws = new WebSocket(`${h.out.WsUrl}?token=${(h as unknown as { token: string }).token}`);
      ed.reconnects++;
      if (st) (st.reconnects = ed.reconnects), saveSt();
      ws.onopen = () => {
        ws.send(JSON.stringify({ action: "subscribe", projectId }));
        ed.send = (m) => ws.readyState === WebSocket.OPEN && ws.send(JSON.stringify(m));
        resolve();
      };
      ws.onmessage = (e) => {
        const m = JSON.parse(String(e.data));
        if (m.type !== "delta" && m.type !== "step") ed.got.push({ ...m, _at: Date.now() });
        // An editor that (re)opens gets what the task waits on in "resume": answer it like a fresh request.
        if (m.type === "resume") for (const r of m.pending ?? []) if (!seen.has(r.requestId)) ws.onmessage!({ data: JSON.stringify(r) } as MessageEvent);
        if ((m.type === "permission_request" || m.type === "question") && m.requestId) {
          if (seen.has(m.requestId)) return;
          seen.add(m.requestId);
        }
        if (m.type === "permission_request") {
          ed.approvals.push({ kind: m.kind, title: m.title, at: Date.now() });
          log(`- ${at()} approval asked (${m.kind}): ${m.title} → Approve`);
          ed.send({ action: "permission", generationId: m.generationId, requestId: m.requestId, decision: "approved" });
          saveSt();
        }
        if (m.type === "question") {
          const answer = (m.options ?? [])[0] ?? "Use the sensible default.";
          log(`- ${at()} question: ${m.question} → ${answer}`);
          ed.send({ action: "steer", generationId: m.generationId, clientId: `q${Date.now()}`, text: answer });
        }
        if (m.type === "secret_request") ed.send({ action: "secret", generationId: m.generationId, requestId: m.requestId, value: null });
        if (m.type === "notice" && /retry Phase|at capacity|couldn't start/i.test(m.message ?? "")) log(`- ${at()} notice: ${m.message}`);
        if (m.type === "done") {
          ed.dones.push({ generationId: m.generationId, at: Date.now(), phase: m.phase });
          log(`- ${at()} done reached the editor: ${m.generationId}${m.phase ? ` (phase ${JSON.stringify({ n: m.phase.n, passed: m.phase.passed })})` : ""}`);
          saveSt();
        }
      };
      // A real editor reconnects and re-subscribes (the server answers with resume or idle).
      ws.onclose = (e) => {
        if (closed) return;
        ed.closes.push({ at: Date.now(), code: e.code, reason: String(e.reason ?? "") });
        if (st) (st.closes = ed.closes), saveSt();
        log(`- ${at()} editor connection closed (code ${e.code}${e.reason ? `, ${e.reason}` : ""}); reconnecting`);
        setTimeout(() => void open(), 1_000);
      };
      ed.close = () => {
        closed = true;
        ws.close();
      };
    });
  await open();
  return ed;
}

const phasedItem = async (pid: string) => (await ddb.send(new GetCommand({ TableName: h.out.TableName, Key: { PK: `PROJECT#${pid}`, SK: "PHASED" }, ConsistentRead: true }))).Item;
// Every run of the project, oldest first. The editor's GET /generations returns only the latest 30
// (chat history); a clinic build has more phase runs than that (live 2026-10-31: 31 runs, so Phases
// 1-3, the approvals and the post-failure retry were missing from the results).
const gens = async (pid: string) => {
  const out: any[] = [];
  let start: Record<string, unknown> | undefined;
  do {
    const r = await ddb.send(new QueryCommand({ TableName: h.out.TableName, KeyConditionExpression: "PK = :p AND begins_with(SK, :g)", ExpressionAttributeValues: { ":p": `PROJECT#${pid}`, ":g": "GEN#" }, ExclusiveStartKey: start }));
    out.push(...(r.Items ?? []));
    start = r.LastEvaluatedKey;
  } while (start);
  return out;
};
const sqlOf = (files: Record<string, string>) => Object.entries(files).filter(([k]) => /\.sql$|schema\.(prisma|ts|js)$|migrations?\//.test(k)).map(([k, v]) => `-- ${k}\n${v}`).join("\n");

let ed: Editor | null = null;
let stopReason = "";
let finished = false;
try {
  if (st) {
    await h.resume(st.snap);
    log(`\n- ${at()} resumed (stage ${st.stage})`);
  }
  if (!st) {
  // ── Before starting ──
  log(`# Phased build acceptance (small) — ${STACK} — ${new Date().toISOString()}\n`);
  // The shared Lab test lock (one live run at a time), held and renewed for the whole run, and a
  // fresh test account; both released at teardown.
  await h.setup(1_000_000, { lockWaitMs: Number(process.env.LOCK_WAIT_MS ?? 60_000) });
  const cap = (await ddb.send(new GetCommand({ TableName: h.out.TableName, Key: PLATFORM }))).Item?.globalDailyRawCapUsd;
  const spent0 = await spentToday();
  log(`- ${at()} Lab cap $${cap}, spent today $${spent0.toFixed(2)}, lock held`);
  if (!PROD && Number(cap) !== CAP_USD) throw new Error(`Lab cap is $${cap}, expected $${CAP_USD}: not starting`);
  if (!PROD && spent0 > CAP_USD - 25) throw new Error(`only $${(CAP_USD - spent0).toFixed(2)} of today's $${CAP_USD} left: not enough for 3 phases, not starting`);
  if ((await workerLog(Date.now() - 3600_000, '"Too many tokens per day"')).length) throw new Error("daily token limit hit in the last hour: not starting");

  // A fresh paid account (balance for the phases).
  const hh = h as unknown as { email: string; login(): Promise<string>; token: string; sub: string };
  await ddb.send(new UpdateCommand({ TableName: h.out.TableName, Key: { PK: `USER#${hh.sub}`, SK: "PROFILE" }, UpdateExpression: "SET balanceMicro = :b, #p = :p", ExpressionAttributeNames: { "#p": "plan" }, ExpressionAttributeValues: { ":b": 200_000_000, ":p": "SCALE" } }));
  const pid = await h.createProject(CLINIC ? "Clinic management" : "Shop inventory");
  st = { snap: h.snapshot(), pid, t0, stage: "plan", log: LOG, kept: null, capLoweredAt: 0, startSpend: 0, approvals: [], dones: [], reconnects: 0, checks: results };
  saveSt();
  ed = await editor(pid);

  // ── 1. Plan ──
  const planStart = Date.now();
  ed.send({ action: "generate", projectId: pid, model: "auto", prompt: PROMPT, autonomy: "ask", board: true });
  while (!ed.dones.length && Date.now() - planStart < 600_000) await sleep(2_000);
  let files = (await h.project(pid)).files as Record<string, string>;
  const planned = parsePhases(files["SPEC.md"]);
  log(`\n## Plan (${Math.round((Date.now() - planStart) / 1000)}s): ${planned.length} phases: ${planned.map((p) => `${p.n}.${p.title}`).join(" | ")}`);
  check("plan: a large request is planned in phases (SPEC.md, foundation first)", planned.length >= 3 && /foundation/i.test(planned[0]!.title), planned.map((p) => p.title));
  if (planned.length < 3) throw new Error("no phase plan");
  // Keep the first three phases (the user edits SPEC.md, as they may).
  const lines = files["SPEC.md"]!.split("\n");
  const keep = new Set(planned.slice(0, KEEP).map((p) => p.n));
  const trimmed = lines.filter((l) => {
    const m = l.match(/^\s*[-*]\s+\[( |x|X)\]\s+(\d+)[.)]/);
    return !m || keep.has(Number(m[2]));
  });
  await h.api("PUT", `/projects/${pid}/files`, { files: { ...files, "SPEC.md": trimmed.join("\n") } });
  const phases = parsePhases(trimmed.join("\n"));
  log(`- kept ${phases.length}: ${phases.map((p) => `${p.n}.${p.title} (${p.detail})`).join(" | ")}`);

  // ── 2. Phase 1, then pause at the boundary ("ask" after each phase) ──
  st.startSpend = await spentToday();
  ed.send({ action: "generate", projectId: pid, model: "auto", prompt: "Build Phase 1", phase: { run: 1, mode: "ask" }, autonomy: "ask", board: true });
  st.stage = "p1";
  saveSt();
  }
  const pid = st.pid;
  ed ??= await editor(pid);
  let files = (await h.project(pid)).files as Record<string, string>;
  let kept = st.kept;
  let stage = st.stage;
  let capLoweredAt = st.capLoweredAt;
  const startSpend = st.startSpend;
  const save = () => (Object.assign(st!, { kept, stage, capLoweredAt }), saveSt());
  let last = "";
  while (Date.now() - t0 < MAX_MS && Date.now() < RUN_UNTIL && (stage as string) !== "done") {
    await sleep(20_000);
    // Guards: the Lab cap (outside the deliberate failure) and Bedrock's daily token limit.
    const spent = await spentToday();
    if (!PROD && stage !== "fail" && spent >= CAP_USD) {
      stopReason = `Lab daily cap reached ($${spent.toFixed(2)} of $${CAP_USD})`;
      break;
    }
    const daily = (await workerLog(Date.now() - 120_000, '"Too many tokens per day"'))[0];
    if (daily) {
      stopReason = `Bedrock daily token limit: ${daily.slice(0, 200)}`;
      break;
    }
    files = (await h.project(pid)).files;
    const ph = parsePhases(files["SPEC.md"]);
    const item = await phasedItem(pid);
    const doneN = ph.filter((p) => p.done).length;
    const line = `${doneN}/${ph.length} phases done; state=${item?.status} current=${item?.current} mode=${item?.mode}; spent today $${spent.toFixed(2)}`;
    if (line !== last) log(`- ${at()} ${line}`);
    last = line;
    if (ph.length && doneN === ph.length) {
      stage = "done";
      break;
    }
    if (FAILURE === "stop" && stage === "p1" && doneN >= 1 && item?.status === "paused") {
      const p = await h.project(pid);
      kept = { version: p.version, files: p.files };
      log(`\n## Deliberate failure ${at()}: Phase 1 done and paused (version ${p.version}, ${Object.keys(p.files).length} files). "continue", then Stop Phase 2 after 2 minutes`);
      ed.send({ action: "phase_mode", projectId: pid, mode: "auto" });
      ed.got.length = 0;
      ed.send({ action: "generate", projectId: pid, model: "auto", prompt: "continue", autonomy: "ask", board: true });
      capLoweredAt = Date.now();
      stage = "fail";
      save();
    } else if (FAILURE === "stop" && stage === "fail" && capLoweredAt > 0 && Date.now() - capLoweredAt > 120_000 && !st!.stoppedGen) {
      const gen = [...ed.got].reverse().find((m) => m.generationId && m.type !== "done" && m.type !== "error")?.generationId;
      log(`- ${at()} user taps Stop on Phase 2 (${gen ?? "no running task seen"})`);
      if (gen) ed.send({ action: "stop", generationId: gen });
      st!.stoppedGen = gen ?? "none";
      save();
    } else if (FAILURE === "stop" && stage === "fail" && st!.stoppedGen && item?.status === "paused") {
      const p = await h.project(pid);
      check("failure: after Stop, the working app stayed as Phase 1 left it", Boolean(kept) && p.version === kept!.version && Object.keys(kept!.files).every((f) => p.files[f] === kept!.files[f]), { version: p.version, was: kept?.version });
      check("failure: the stopped phase's work was kept as a draft", Boolean(item?.draftId), { draftId: item?.draftId ?? null });
      log(`- ${at()} user says "continue"`);
      ed.send({ action: "generate", projectId: pid, model: "auto", prompt: "continue", autonomy: "ask", board: true });
      stage = "recover";
      save();
    } else if (stage === "p1" && doneN >= 1 && item?.status === "paused") {
      const p = await h.project(pid);
      kept = { version: p.version, files: p.files };
      log(`\n## Deliberate failure ${at()}: Phase 1 done and paused (version ${p.version}, ${Object.keys(p.files).length} files). Lab cap → $1, then "continue"`);
      await setCap(1);
      capLoweredAt = Date.now();
      save();
      ed.send({ action: "phase_mode", projectId: pid, mode: "auto" });
      ed.send({ action: "generate", projectId: pid, model: "auto", prompt: "continue", autonomy: "ask", board: true });
      stage = "fail";
      save();
    } else if (FAILURE === "stop" && stage !== "fail" && doneN >= 2 && doneN < ph.length && !st!.stoppedGen && item?.status === "running") {
      // Stop and recovery on a later phase (a run whose Phase 2 already started without one).
      if (!st!.armedAt) {
        const p = await h.project(pid);
        st!.armedAt = Date.now();
        st!.kept2 = { version: p.version, files: p.files };
        log(`\n## Deliberate failure ${at()}: Phases 1-${doneN} done (version ${p.version}). Stop Phase ${doneN + 1} after 2 minutes, then "continue"`);
        save();
      } else if (Date.now() - st!.armedAt > 120_000) {
        const gen = [...ed.got].reverse().find((m) => m.generationId && m.type !== "done" && m.type !== "error")?.generationId;
        log(`- ${at()} user taps Stop on Phase ${doneN + 1} (${gen ?? "no running task seen"})`);
        if (gen) ed.send({ action: "stop", generationId: gen });
        st!.stoppedGen = gen ?? "none";
        st!.stopPhase = doneN + 1;
        save();
      }
    } else if (FAILURE === "stop" && st!.stopPhase && !st!.resumed && item?.status === "paused") {
      const p = await h.project(pid);
      const k = st!.kept2!;
      check(`failure: after Stop, the working app stayed as Phases 1-${st!.stopPhase - 1} left it`, p.version === k.version && Object.keys(k.files).every((f) => p.files[f] === k.files[f]), { version: p.version, was: k.version });
      check("failure: the stopped phase's work was kept as a draft", Boolean(item?.draftId), { draftId: item?.draftId ?? null });
      log(`- ${at()} user says "continue"`);
      ed.send({ action: "generate", projectId: pid, model: "auto", prompt: "continue", autonomy: "ask", board: true });
      st!.resumed = true;
      save();
    } else if (FAILURE === "cap" && stage === "fail" && Date.now() - capLoweredAt > 100_000) {
      const p = await h.project(pid);
      check("failure: while Codaq couldn't build, the working app stayed as Phase 1 left it", Boolean(kept) && p.version === kept!.version && Object.keys(kept!.files).every((f) => f in p.files), { version: p.version, was: kept?.version });
      // While the cap was down, no AI work may have run for this project (no tool steps, no model calls).
      const during = (await workerLog(capLoweredAt, '"step"')).map(json).filter((e) => e && Date.now() > 0);
      const mine = new Set((await gens(pid)).map((g) => g.generationId));
      const worked = during.filter((e) => mine.has(e.generationId));
      check("4. no AI work ran while the spending limit was reached", worked.length === 0, worked.slice(0, 5).map((e) => `${e.generationId?.slice(0, 6)} ${e.step}`));
      await setCap(CAP_USD);
      log(`- ${at()} Lab cap back to $${CAP_USD}; waiting for Codaq's own retry`);
      stage = "recover";
      save();
    } else if (stage === "recover" && doneN >= 2) {
      stage = "rest";
      save();
    }
  }
  save();
  if (!stopReason && stage !== "done" && Date.now() - t0 < MAX_MS) {
    // This run's time is up; the phases carry on on the server. Run the script again to continue.
    log(`- ${at()} pausing the driver at stage ${stage} (run again to continue)`);
    if (stage === "fail") log("- (the Lab cap is still lowered for the deliberate failure; the next run restores it)");
    process.exit(0);
  }
  if (stage === "fail") await setCap(CAP_USD); // never leave the cap lowered
  finished = true;
  if (!stopReason && stage !== "done") stopReason = `time limit (${MAX_MS / 60000} min) reached at stage ${stage}`;
  if (stopReason) log(`\n**STOPPED: ${stopReason}**`);
  await sleep(15_000);

  // ── Results ──
  const all = await gens(pid);
  const runs = all.filter((g) => g.intent === "phase");
  files = (await h.project(pid)).files;
  const ph = parsePhases(files["SPEC.md"]);
  const item = await phasedItem(pid);
  const spentEnd = await spentToday();
  log(`\n## Results (${Math.round((Date.now() - t0) / 60000)} min)`);
  for (const r of runs) log(`- ${r.createdAt.slice(11, 19)} ${r.prompt}: passed=${r.phase?.passed} stopped=${r.stopped ?? "-"} cost=$${((r.phase?.costMicro ?? r.chargedMicro ?? 0) / 1e6).toFixed(2)} | ${(r.phase?.tests ?? []).join(" · ").slice(0, 300)}`);
  check("1. all phases completed", ph.length > 0 && (CLINIC || ph.length === KEEP) && ph.every((p) => p.done), ph.map((p) => `${p.done ? "[x]" : "[ ]"} ${p.n}.${p.title}`));
  const passed = runs.filter((r) => r.phase?.passed);
  const visitor = (r: any) => ((r.phase?.tests ?? []).find((t: string) => /Tested like a visitor/.test(t)) ?? "").match(/(\d+) of (\d+) features work/);
  check("1. each completed phase was tested in the app, all features working", passed.length >= ph.filter((p) => p.done).length && passed.every((r) => { const m = visitor(r); return Boolean(m && m[1] === m[2]); }), passed.map((r) => (r.phase?.tests ?? []).find((t: string) => /visitor/.test(t))));
  check("1. phases ran in order, each after the previous passed", passed.map((r) => r.phase?.n).join(",") === [...new Set(passed.map((r) => r.phase?.n))].sort().join(","), passed.map((r) => r.phase?.n));

  const boardApprovals = runs.flatMap((r) => boardFromTimeline(r.timeline ?? [])?.events.filter((e) => e.type === "approval_request") ?? []);
  check("2. Codaq asked the user to approve a sensitive step while building", ed.approvals.length > 0, ed.approvals);
  check("2. each approval shows on the Build Board as approved", boardApprovals.length > 0 && boardApprovals.every((e) => e.details?.approval?.decision === "approved"), boardApprovals.map((e) => ({ t: e.title, d: e.details?.approval?.decision })));
  check("2. every phase kept the Build Board", runs.length > 0 && runs.every((r) => Boolean(boardFromTimeline(r.timeline ?? []))), runs.map((r) => Boolean(boardFromTimeline(r.timeline ?? []))));

  const sql = sqlOf(files);
  const tables = [...sql.matchAll(/create\s+table\s+(?:if\s+not\s+exists\s+)?["`]?(\w+)/gi)].map((m) => m[1]!.toLowerCase());
  writeFileSync(`${DIR}schema.sql`, sql);
  check("3. later phases changed the database (more tables than after Phase 1)", tables.length >= 2 && Boolean(kept) && tables.length > [...sqlOf(kept!.files).matchAll(/create\s+table/gi)].length, { tables, afterPhase1: kept ? [...sqlOf(kept.files).matchAll(/create\s+table\s+(?:if\s+not\s+exists\s+)?["`]?(\w+)/gi)].map((m) => m[1]) : null });
  const lost = kept ? Object.keys(kept.files).filter((f) => !(f in files) && f !== "SPEC.md") : ["(no Phase 1 snapshot)"];
  check("3. nothing from Phase 1 was lost", lost.length === 0, lost.slice(0, 10));
  const keptTables = kept ? [...sqlOf(kept.files).matchAll(/create\s+table\s+(?:if\s+not\s+exists\s+)?["`]?(\w+)/gi)].map((m) => m[1]!.toLowerCase()) : [];
  check("3. Phase 1's tables are still in the schema", keptTables.every((t) => tables.includes(t)), { keptTables, tables });
  const build = buildApp(files, "preview");
  check("3. the final app builds", build.errors.length === 0, build.errors.slice(0, 2));

  const ev = (await workerLog(t0 - 60_000, '?PHASE_RETRY_SCHEDULED ?PHASE_RESULT')).map(json).filter((e) => e?.projectId === pid);
  const retries = ev.filter((e) => e.event === "PHASE_RETRY_SCHEDULED");
  if (FAILURE === "cap") check("4. the deliberate failure was retried automatically", retries.length > 0, retries.map((e) => `${e.phase}/${e.attempt} ${e.reason}`));
  check(FAILURE === "cap" ? "4. after the cap was restored, the failed phase ran and passed" : "4. after Stop and \"continue\", Phase 2 ran and passed", passed.some((r) => r.phase?.n === (FAILURE === "stop" ? (st?.stopPhase ?? 2) : 2)), passed.map((r) => r.phase?.n));

  const finals = (await workerLog(t0 - 60_000, '"WS_FINAL"')).map(json).filter((e) => e && runs.some((r) => r.generationId === e.generationId));
  const gone = (await workerLog(t0 - 60_000, '"WS_GONE"')).map(json).filter((e) => e && runs.some((r) => r.generationId === e.generationId));
  const finishedRuns = runs.filter((r) => !r.stopped || r.phase?.passed);
  const notReached = finishedRuns.filter((r) => !ed!.dones.some((d) => d.generationId === r.generationId)).map((r) => r.generationId);
  check("5. every phase's completion message reached the editor", finishedRuns.length > 0 && notReached.length === 0, { notReached, reconnects: ed.reconnects });
  check("5. the server logged each completion as delivered", finals.length > 0 && finals.every((e) => e.delivered >= 1), finals.map((e) => `${e.generationId.slice(0, 6)} ${e.delivered}/${e.targets}`));
  // A "gone" for a connection the editor still had open is the server bug (one 410 used to cut the editor
  // off). After a real close the old connection is gone and the editor reconnects: that's checked by the
  // two checks above (every completion reached the editor), and reported here.
  const goneAt = (l: string) => Date.parse(l.match(/^(\d{4}-\d\d-\d\dT[\d:.]+Z)/)?.[1] ?? "") || 0;
  const goneRaw = (await workerLog(t0 - 60_000, '"WS_GONE"')).filter((l) => runs.some((r) => l.includes(r.generationId)));
  const firstClose = ed.closes[0]?.at ?? Infinity;
  const falseGone = goneRaw.filter((l) => goneAt(l) < firstClose - 5_000).map(json);
  check("5. no open editor connection was treated as gone", falseGone.length === 0, falseGone);
  if (ed.closes.length) log(`- editor connection closed ${ed.closes.length}x (${ed.closes.map((c) => `${new Date(c.at).toISOString().slice(11, 19)} code ${c.code}`).join(", ")}), reconnected; ${gone.length} sends to the closed connection logged as gone`);

  log(`\n## Cost and time`);
  log(`- Lab AI spend for this test (raw AWS cost): $${(spentEnd - startSpend).toFixed(2)} (today $${spentEnd.toFixed(2)} of $${CAP_USD})`);
  log(`- charged to the test account: $${(all.reduce((s, g) => s + (g.chargedMicro ?? 0), 0) / 1e6).toFixed(2)}; per phase: ${JSON.stringify(Object.fromEntries(Object.entries(item?.costs ?? {}).map(([k, v]) => [k, `$${(Number(v) / 1e6).toFixed(2)}`])))}`);
  log(`- duration: ${Math.round((Date.now() - t0) / 60000)} min; editor reconnects: ${ed.reconnects}`);
} catch (e) {
  stopReason ||= (e as Error).message;
  finished = true;
  check("ran without an unexpected error", false, (e as Error).stack?.slice(0, 800));
} finally {
  ed?.close();
  if (finished) {
    await setCap(CAP_USD).catch(() => undefined);
    await h.teardown().catch(() => undefined);
    if (existsSync(STATE)) rmSync(STATE);
  }
}
const failed = results.filter((r) => !r.ok);
writeFileSync(`${DIR}results.json`, JSON.stringify({ stopReason, results }, null, 2));
log(failed.length ? `\nFAILED ${failed.length}/${results.length}${stopReason ? ` (stopped: ${stopReason})` : ""}` : `\nALL ${results.length} CHECKS PASSED`);
process.exit(failed.length ? 1 : 0);

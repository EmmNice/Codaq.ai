import { createHash } from "node:crypto";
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
import { TestLock } from "./test-lock.js";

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

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const PLATFORM = { PK: "CONFIG", SK: "PLATFORM" };
const setCap = (v: number | null) =>
  ddb.send(new UpdateCommand({ TableName: h.out.TableName, Key: PLATFORM, UpdateExpression: v == null ? "REMOVE globalDailyRawCapUsd" : "SET globalDailyRawCapUsd = :v", ...(v == null ? {} : { ExpressionAttributeValues: { ":v": v } }) }));
const phaseMode = async (projectId: string, mode: "auto" | "ask") => {
  const token = (h as unknown as { token: string }).token;
  const ws = new WebSocket(`${h.out.WsUrl}?token=${token}`);
  await new Promise<void>((res) => (ws.onopen = () => (ws.send(JSON.stringify({ action: "phase_mode", projectId, mode })), setTimeout(res, 3000))));
  ws.close();
};

/**
 * The acceptance test as a resumable state machine (STEP=run, repeat until done; each call runs
 * up to RUN_MINUTES). It uses its own non-simulator test account, so it neither needs nor
 * disturbs the shared test-account lock another suite may hold; it deletes only that account.
 * plan → start Phase 1 (auto) → during Phase 2: "Pause after this phase" → deliberate quota
 * failure (platform cap $1) → "continue" → retries with backoff → quota restored → resumes the
 * next phase → auto to the end → STEP=final.
 */
type Run = State & { capBefore: number | null; stage: string; waitingSince?: number; retriedPhase?: number; notes?: string[]; lockOwner?: string; stoppedOn?: string; kept?: { version: number; files: Record<string, string> }; recovery?: string[] };
const digest = (f: Record<string, string>) => createHash("sha256").update(JSON.stringify(Object.keys(f).sort().map((k) => [k, f[k]]))).digest("hex").slice(0, 12);
const RUN_STATE = `${DIR}phased-run.json`;
const save = (r: Run) => writeFileSync(RUN_STATE, JSON.stringify(r));
async function ownAccount(snap?: HarnessSnapshot): Promise<HarnessSnapshot> {
  const hh = h as unknown as { loadOutputs(): Promise<void>; login(): Promise<string>; email: string; password: string; sub: string; token: string };
  await hh.loadOutputs();
  if (snap) {
    Object.assign(hh, { email: snap.email, password: snap.password, sub: snap.sub });
    hh.token = await hh.login();
    return snap;
  }
  hh.email = `kiro-phased-${Date.now().toString(36)}@codaq-tests.dev`;
  const r = await h.api("POST", "/auth/signup", { email: hh.email, password: hh.password, name: "Phased test" }, "");
  if (r.status !== 200) throw new Error(`signup failed: ${JSON.stringify(r.body)}`);
  const { CognitoIdentityProviderClient, ListUsersCommand, AdminConfirmSignUpCommand } = await import("@aws-sdk/client-cognito-identity-provider");
  const cg = new CognitoIdentityProviderClient({});
  const u = (await cg.send(new ListUsersCommand({ UserPoolId: h.out.UserPoolId, Filter: `email = "${hh.email}"` }))).Users![0]!;
  hh.sub = u.Attributes!.find((a) => a.Name === "sub")!.Value!;
  await cg.send(new AdminConfirmSignUpCommand({ UserPoolId: h.out.UserPoolId, Username: u.Username! }));
  hh.token = await hh.login();
  await ddb.send(new UpdateCommand({ TableName: h.out.TableName, Key: { PK: `USER#${hh.sub}`, SK: "PROFILE" }, UpdateExpression: "SET balanceMicro = :b, #p = :p", ExpressionAttributeNames: { "#p": "plan" }, ExpressionAttributeValues: { ":b": 300_000_000, ":p": "SCALE" } }));
  return { email: hh.email, password: hh.password, sub: hh.sub, lockOwner: "" };
}

if (STEP === "run") {
  const RUN_MS = Number(process.env.RUN_MINUTES ?? 25) * 60_000;
  const until = Date.now() + RUN_MS;
  let r: Run;
  try {
    r = JSON.parse(readFileSync(RUN_STATE, "utf8"));
    await ownAccount(r.snap);
  } catch {
    writeFileSync(LOG, `# Phased build acceptance test — ${STACK} — ${new Date().toISOString()}\n`);
    const snap = await ownAccount();
    const capBefore = ((await ddb.send(new GetCommand({ TableName: h.out.TableName, Key: PLATFORM }))).Item?.globalDailyRawCapUsd as number | undefined) ?? null;
    const pid = await h.createProject("Clinic");
    r = { snap, projectId: pid, startedAt: new Date().toISOString(), capBefore, stage: "plan" };
    save(r);
    log(`- test account ready ${new Date().toISOString()} (project ${pid})`);
  }
  const pid = r.projectId;
  // One live run on Lab at a time (docs/COORDINATION.md): the lock is held across rounds (a 45-minute
  // lease, renewed every minute while a round runs) and released by STEP=final.
  const lock = new TestLock(h.out.TableName!, "phased-clinic", r.lockOwner);
  await lock.acquire(Number(process.env.LOCK_WAIT_MS ?? 60_000));
  if (r.lockOwner !== lock.owner) {
    r.lockOwner = lock.owner;
    save(r);
  }
  const roundStart = Date.now();
  while (Date.now() < until && r.stage !== "done" && r.stage !== "stopped") {
    // Stop at the first "Too many tokens per day" (docs/COORDINATION.md).
    const daily = (await workerEvents(roundStart - 60_000, '"per day"')).find((l) => /too many tokens per day/i.test(l));
    if (daily) {
      r.stoppedOn = daily.slice(0, 300);
      r.stage = "stopped";
      log(`- ${new Date().toISOString()} STOPPED: Bedrock daily token limit reached: ${r.stoppedOn}`);
      save(r);
      break;
    }
    if (r.stage === "plan") {
      const t0 = Date.now();
      const msgs = await socketTask(pid, { prompt: PROMPT }, (m) => m.type === "done" || m.type === "error", 600_000);
      const done = msgs.find((m) => m.type === "done");
      const notices = msgs.filter((m) => m.type === "notice").map((m) => m.message);
      const files = (await h.project(pid)).files;
      const phases = parsePhases(files["SPEC.md"]);
      log(`\n## 1. Size check and plan (${Math.round((Date.now() - t0) / 1000)}s, $${((done?.chargedMicro ?? 0) / 1e6).toFixed(2)})`);
      log(`- end: ${done ? "done" : JSON.stringify(msgs.find((m) => m.type === "error"))}; intent=${done?.intent}`);
      log(`- live notice: ${JSON.stringify(notices)}`);
      log(`- reply: ${JSON.stringify((done?.message ?? "").slice(0, 600))}`);
      log(`- SPEC.md: ${phases.length} phases: ${phases.map((p) => `${p.n}.${p.title} (${p.detail})`).join(" | ")}`);
      log(`- sections: ${["## Goal", "## Phases", "## Database schema", "## Pages and routes", "## Key decisions", "## Phase log"].map((x) => `${x.slice(3)}=${(files["SPEC.md"] ?? "").includes(x)}`).join(", ")}`);
      log(`- estimate: ${done?.phase?.estimate?.text ?? "-"}`);
      log(`- CHECK announce=${(done?.message ?? "").includes(PHASED_ANNOUNCE) || notices.includes(PHASED_ANNOUNCE)} planOnly=${done?.intent === "phase-plan" && Object.keys(files).every((f) => f === "SPEC.md")} foundationFirst=${/foundation/i.test(phases[0]?.title ?? "")}`);
      if (!phases.length) throw new Error("no phases planned");
      writeFileSync(`${DIR}phased-SPEC-plan.md`, files["SPEC.md"] ?? "");
      r.stage = "start";
      save(r);
      continue;
    }
    if (r.stage === "start") {
      log(`\n## 2. Start Phase 1 (auto-continue) ${new Date().toISOString()}`);
      const first = await socketTask(pid, { prompt: "Build Phase 1", phase: { run: 1, mode: "auto" } }, (m) => m.type === "notice" || m.type === "error", 120_000);
      log(`- first message: ${JSON.stringify(first.filter((m) => m.type === "notice" || m.type === "error").map((m) => m.message).slice(0, 2))}`);
      r.stage = "watch";
      save(r);
      continue;
    }
    // watch: poll, and play the user's part at the right moments.
    await sleep(30_000);
    const files = (await h.project(pid)).files;
    const phases = parsePhases(files["SPEC.md"]);
    const item = await phasedItem(pid);
    const doneN = phases.filter((p) => p.done).length;
    const line = `${doneN}/${phases.length} done; state=${item?.status} current=${item?.current} mode=${item?.mode} project=$${((item?.totalMicro ?? 0) / 1e6).toFixed(2)}`;
    const last = r.notes?.at(-1);
    if (line !== last) {
      log(`- ${new Date().toISOString()} ${line}`);
      r.notes = [...(r.notes ?? []), line];
    }
    if (phases.length && doneN === phases.length) {
      r.stage = "done";
    } else if (r.stage === "watch" && item?.current === 2 && item?.status === "running") {
      await phaseMode(pid, "ask");
      log(`\n## 3. User control ${new Date().toISOString()}: "Pause after this phase" (mode -> ask) while Phase 2 runs`);
      r.stage = "pausing";
    } else if (r.stage === "pausing" && item?.status === "running" && item?.mode !== "ask") {
      // The pause request was overwritten (bug fixed 2026-10-29): ask again, as the user would.
      await phaseMode(pid, "ask");
      log(`- ${new Date().toISOString()} BUG seen: Codaq went on to Phase ${item?.current} although the user asked to pause; asked again (mode -> ask)`);
    } else if (r.stage === "pausing" && doneN >= 2 && item?.status === "paused") {
      log(`- ${new Date().toISOString()} paused at the phase boundary after Phase 2, as asked (app keeps Phases 1-2)`);
      const kept = await h.project(pid);
      r.kept = { version: kept.version, files: kept.files };
      log(`- working app before the failure: version ${kept.version}, ${Object.keys(kept.files).length} files, digest ${digest(kept.files)}`);
      await setCap(1);
      log(`\n## 4. Deliberate quota failure ${new Date().toISOString()}: platform daily cap set to $1 (today's spend is far above it)`);
      await phaseMode(pid, "auto");
      const cont = await socketTask(pid, { prompt: "continue" }, (m) => (m.type === "notice" && /retry Phase/i.test(m.message ?? "")) || m.type === "error", 120_000);
      log(`- user: "continue" (and back to auto) -> ${JSON.stringify(cont.filter((m) => m.type === "notice" || m.type === "error").map((m) => m.message).slice(0, 3))}`);
      r.waitingSince = Date.now();
      r.stage = "quota";
    } else if (r.stage === "quota" && r.waitingSince && Date.now() - r.waitingSince > 80_000) {
      await setCap(r.capBefore);
      log(`- ${new Date().toISOString()} quota restored (cap ${r.capBefore ?? "default"}); the scheduled retry should run Phase ${doneN + 1}`);
      r.stage = "after-quota";
    } else if (r.stage === "after-quota" && item?.status === "paused") {
      const g = await gens(pid);
      const lastGen = g.at(-1);
      if (lastGen?.phase?.passed === false && r.kept && !(r.recovery ?? []).some((x) => x.startsWith(`Phase ${lastGen.phase.n} failed`))) {
        const now = await h.project(pid);
        const same = now.version === r.kept.version && digest(now.files) === digest(r.kept.files);
        const lost = Object.keys(r.kept.files).filter((f) => !(f in now.files));
        const line = `Phase ${lastGen.phase.n} failed (${lastGen.phase.status ?? ""}); working app: version ${now.version} (was ${r.kept.version}), digest ${digest(now.files)} (was ${digest(r.kept.files)}), files lost: ${lost.length}; unchanged=${same}; held draft=${Boolean(item?.draftId)}`;
        r.recovery = [...(r.recovery ?? []), line];
        log(`- ${new Date().toISOString()} RECOVERY CHECK: ${line}`);
      }
      if (lastGen?.phase?.passed === false && r.retriedPhase !== lastGen.phase.n) {
        log(`- ${new Date().toISOString()} Phase ${lastGen.phase.n} didn't pass (${(lastGen.phase.tests ?? []).join(" · ")}); user taps Retry`);
        r.retriedPhase = lastGen.phase.n;
        await socketTask(pid, { prompt: `Build Phase ${lastGen.phase.n}`, phase: { run: lastGen.phase.n, mode: "auto" } }, (m) => m.type === "notice" || m.type === "error", 60_000);
      }
    }
    save(r);
  }
  if (r.stage !== "quota") await setCap(r.capBefore).catch(() => undefined);
  console.log(`STAGE=${r.stage}`);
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

if (STEP === "abandon") {
  // Stops the current run's phase chain (a user Stop never retries) so a fresh run can start.
  const s: Run = JSON.parse(readFileSync(RUN_STATE, "utf8"));
  await ownAccount(s.snap);
  await phaseMode(s.projectId, "ask");
  const token = (h as unknown as { token: string }).token;
  const ws = new WebSocket(`${h.out.WsUrl}?token=${token}`);
  await new Promise<void>((res) => (ws.onopen = () => (ws.send(JSON.stringify({ action: "stop", generationId: process.env.GEN })), setTimeout(res, 3000))));
  ws.close();
  console.log(`stop sent for ${process.env.GEN}`);
}

if (STEP === "status" || STEP === "final") {
  const s: Run = JSON.parse(readFileSync(RUN_STATE, "utf8"));
  await ownAccount(s.snap);
  const g = await gens(s.projectId);
  const files = (await h.project(s.projectId)).files;
  const phases = parsePhases(files["SPEC.md"]);
  const item = await phasedItem(s.projectId);
  const phaseRuns = g.filter((x) => x.intent === "phase");
  console.log(`[${new Date().toISOString()}] ${phases.filter((p) => p.done).length}/${phases.length} phases done; state=${item?.status} current=${item?.current} mode=${item?.mode} total=$${((item?.totalMicro ?? 0) / 1e6).toFixed(2)}; phase runs=${phaseRuns.length}`);
  for (const r of phaseRuns) console.log(`  - ${r.prompt}: passed=${r.phase?.passed} tests=${JSON.stringify(r.phase?.tests ?? [])} cost=$${((r.phase?.costMicro ?? 0) / 1e6).toFixed(2)}`);
  if (process.env.FT) for (const r of phaseRuns.slice(-Number(process.env.FT))) console.log(`  # ${r.createdAt} ${JSON.stringify(r.checks?.featureTest ?? null).slice(0, 2500)}`);
  if (process.env.VERBOSE) for (const r of g.slice(-6)) console.log(`  * ${r.createdAt} ${r.intent} ${r.status ?? ""} ${String(r.message ?? r.error ?? "").replace(/\s+/g, " ").slice(0, 500)}`);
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
    // Every phase that was marked done must have had a visitor feature test with every feature working.
    const passedRuns = phaseRuns.filter((r) => r.phase?.passed);
    const featureLine = (r: any) => (r.phase?.tests ?? []).find((t: string) => /^Tested like a visitor/.test(t)) ?? "";
    const strict = passedRuns.map((r) => { const m = featureLine(r).match(/(\d+) of (\d+) features work/); return { n: r.phase?.n, ok: Boolean(m && m[1] === m[2] && Number(m[2]) > 0), line: featureLine(r) || "NO VISITOR TEST" }; });
    log(`\n## 7. Feature test on every completed phase`);
    for (const x of strict) log(`- Phase ${x.n}: ${x.ok ? "PASS" : "FAIL"} — ${x.line}`);
    const distinctDone = new Set(strict.filter((x) => x.ok).map((x) => x.n));
    log(`- PASS every completed phase feature-tested with all features working: ${strict.length > 0 && strict.every((x) => x.ok)} (${distinctDone.size}/${phases.length} phases)`);
    log(`\n## 8. Recovery after a failed phase`);
    for (const x of s.recovery ?? []) log(`- ${x}`);
    if (s.kept) {
      const lost = Object.keys(s.kept.files).filter((f) => !(f in files));
      log(`- final app still has every file from Phases 1-2: ${lost.length === 0}${lost.length ? ` (missing: ${lost.slice(0, 5).join(", ")})` : ""}; final version ${(await h.project(s.projectId)).version} > ${s.kept.version}`);
    }
    log(`- PASS all phases done: ${allDone}; every phase shows test results: ${everyTested}; quota failure retried and resumed: ${retried}; final build clean: ${build.errors.length === 0}; last visitor test: ${lastFeature.filter((x: any) => x.works).length}/${lastFeature.length}`);
    writeFileSync(`${DIR}phased-SPEC-final.md`, files["SPEC.md"] ?? "");
    await new TestLock(h.out.TableName!, "phased-clinic", s.lockOwner).release();
    if (process.env.CLEANUP === "1") await (h as unknown as { cleanupOwnAccount(): Promise<void> }).cleanupOwnAccount();
  }
}

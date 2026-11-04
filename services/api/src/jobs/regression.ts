/**
 * Automatic regression runs of the recorded agent tasks (eval/cases.ts) against this stage.
 *
 * Triggers (the Console sets what each one runs: Platform settings → Regression runs):
 *   deploy    a deploy that changed the code (custom resource in infra/lib/constructs/regression.ts)
 *   tick      hourly: starts a scheduled run when one is due, and resumes a run whose worker died
 *   manual    "Run now" in Console → AI operations
 *   continue  the runner handing a run on to a fresh invocation before the 15-minute limit
 *
 * A run is a throwaway customer account (SES simulator, test credit) sending each case's prompts
 * through the real HTTP and WebSocket APIs, scored on what the platform verifies. The result goes
 * where the Console already shows eval runs (EVAL#<stage>), with pass rate, charge, real cost and
 * time, plus the cases that passed last time and fail now. Those alert staff by email.
 */
import { CloudFormationClient, DescribeStacksCommand } from "@aws-sdk/client-cloudformation";
import { InvokeCommand, LambdaClient } from "@aws-sdk/client-lambda";
import { GetCommand, PutCommand, QueryCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import type { Context } from "aws-lambda";
import { usd, type RegressionSuite } from "@codaq/core";
import { CASES, type EvalCase } from "../../eval/cases.js";
import { Harness, type HarnessSnapshot } from "../../eval/harness.js";
import { computeMetrics, runCase, summarizeResult, type CaseResult } from "../../eval/runner.js";
import { ddb, nowIso } from "../lib/db.js";
import { env } from "../lib/env.js";
import { notifyStaff } from "../lib/notify.js";
import { platformConfig } from "../lib/platform-config.js";

export type Trigger = "deploy" | "tick" | "manual" | "continue";
export interface RegressionEvent {
  source?: Trigger | string;
  suite?: RegressionSuite;
  runId?: string;
  codeHash?: string;
  by?: string;
}

const lambda = new LambdaClient({});
const stage = () => env.stage;
/** The CloudFormation stack the eval harness reads its endpoints from. */
const stackName = () => process.env.STACK_NAME ?? `Codaq${env.stage.charAt(0).toUpperCase()}${env.stage.slice(1)}`;
const runKey = (runId: string) => ({ PK: `EVALRUN#${stage()}`, SK: runId });
const STATE_KEY = () => ({ PK: `EVALRUN#${stage()}`, SK: "STATE" });

/** A heavy case (a full build, a backend run) can take up to ~12 minutes; a quick one ~4. */
const NEEDS_MS = { quick: 5 * 60_000, heavy: 13 * 60_000 };
/** A run whose last update is older than this lost its worker (timeout, crash). */
const STALE_MS = 20 * 60_000;

export interface RunState {
  runId: string;
  trigger: Exclude<Trigger, "continue" | "tick"> | "schedule";
  suite: Exclude<RegressionSuite, "off">;
  status: "running" | "done" | "skipped" | "failed";
  remaining: string[];
  retry: string[];
  retried: string[];
  results: CaseResult[];
  inflight?: string;
  harness?: HarnessSnapshot;
  chargedMicro: number;
  budgetMicro: number;
  retryFailures: boolean;
  startedAt: string;
  updatedAt: string;
  invocations: number;
  by?: string;
  codeHash?: string;
  note?: string;
}

export function casesFor(suite: Exclude<RegressionSuite, "off">): EvalCase[] {
  return CASES.filter((c) => suite === "full" || c.quick);
}

/** Cases that passed in the previous run (and weren't flaky there) and fail now. */
export function regressions(prev: { results?: { id: string; passed: boolean; flaky?: boolean }[] } | undefined, now: { id: string; passed: boolean }[]): string[] {
  const before = new Map((prev?.results ?? []).map((r) => [r.id, r]));
  return now.filter((r) => !r.passed && before.get(r.id)?.passed === true).map((r) => r.id);
}

export async function main(event: RegressionEvent = {}, context?: Context) {
  const source = event.source === "continue" || event.source === "deploy" || event.source === "manual" ? event.source : "tick";
  if (source === "continue") return work(event.runId!, context);
  if (source === "tick") return tick(context);
  const policy = (await platformConfig()).regression;
  const suite = source === "manual" ? (event.suite === "full" ? "full" : "quick") : policy.afterDeploy;
  if (suite === "off") return { started: false, reason: "after-deploy runs are off" };
  if (source === "deploy") {
    const state = await getState();
    if (event.codeHash && state?.lastDeployHash === event.codeHash) return { started: false, reason: "code unchanged since the last deploy run" };
    // The deploy that invoked us is still finishing; test the new code, not the old.
    if (!(await waitForStack(context))) return { started: false, reason: "the deploy did not complete" };
    await putState({ ...state, lastDeployHash: event.codeHash });
  }
  return start(source, suite, event.by, event.codeHash, context);
}

async function tick(context?: Context) {
  const active = await activeRun();
  if (active) {
    if (Date.now() - Date.parse(active.updatedAt) > STALE_MS) {
      // Its worker died mid-case: that case failed, the rest of the run carries on.
      if (active.inflight) active.results.push(failed(active.inflight, "the run stopped during this case (time limit or crash)"));
      active.inflight = undefined;
      active.note = "resumed after its worker stopped";
      await save(active);
      return work(active.runId, context);
    }
    return { started: false, reason: `run ${active.runId} in progress` };
  }
  const policy = (await platformConfig()).regression;
  if (policy.scheduled === "off") return { started: false, reason: "scheduled runs are off" };
  const state = await getState();
  const last = state?.lastScheduledAt ? Date.parse(String(state.lastScheduledAt)) : 0;
  if (Date.now() - last < policy.everyHours * 3_600_000) return { started: false, reason: "not due" };
  await putState({ ...state, lastScheduledAt: nowIso() });
  return start("schedule", policy.scheduled, undefined, undefined, context);
}

async function start(trigger: RunState["trigger"] | "deploy" | "manual", suite: Exclude<RegressionSuite, "off">, by?: string, codeHash?: string, context?: Context) {
  if (await activeRun()) return { started: false, reason: "another run is in progress" };
  const policy = (await platformConfig()).regression;
  const iso = nowIso();
  const run: RunState = {
    runId: `${iso}#${Math.random().toString(36).slice(2, 8)}`,
    trigger,
    suite,
    status: "running",
    remaining: casesFor(suite).map((c) => c.id),
    retry: [],
    retried: [],
    results: [],
    chargedMicro: 0,
    budgetMicro: usd(policy.maxUsdPerRun),
    retryFailures: policy.retryFailures,
    startedAt: iso,
    updatedAt: iso,
    invocations: 0,
    by,
    codeHash,
  };
  const h = new Harness(stackName());
  try {
    // Test credit covers the budget; the budget is what stops the run, not the balance.
    await h.setup(run.budgetMicro + usd(5), { lockWaitMs: 60_000 });
  } catch (e) {
    run.status = "skipped";
    run.note = `couldn't start: ${(e as Error).message.slice(0, 200)}`;
    await save(run);
    return { started: false, reason: run.note };
  }
  run.harness = h.snapshot();
  await save(run);
  return work(run.runId, context, h);
}

async function work(runId: string, context?: Context, existing?: Harness) {
  const run = (await ddb.send(new GetCommand({ TableName: env.tableName, Key: runKey(runId) }))).Item as RunState | undefined;
  if (!run || run.status !== "running" || !run.harness) return { runId, status: run?.status ?? "missing" };
  run.invocations += 1;
  const h = existing ?? new Harness(stackName());
  if (!existing) {
    try {
      await h.resume(run.harness);
    } catch (e) {
      const msg = (e as Error).message;
      // Another live suite holds the test lock right now: try again on a later tick.
      if (/holds the test-account lock/.test(msg)) {
        run.note = "waiting for another live test suite to finish";
        await save(run);
        return { runId: run.runId, status: "waiting" };
      }
      // The test account is gone (another suite cleaned up after this run's lock lease ran out).
      // Close the run, otherwise it stays "running" and every later run is skipped.
      return abandon(run, h, `couldn't resume: ${msg.slice(0, 200)}`);
    }
  }
  const left = () => context?.getRemainingTimeInMillis() ?? Number.POSITIVE_INFINITY;
  const byId = new Map(CASES.map((c) => [c.id, c]));

  for (;;) {
    const id = run.remaining[0] ?? (run.retryFailures ? run.retry[0] : undefined);
    if (!id) break;
    const c = byId.get(id);
    if (!c) {
      run.remaining = run.remaining.filter((x) => x !== id);
      run.retry = run.retry.filter((x) => x !== id);
      continue;
    }
    if (await stopRequested(run.runId)) {
      run.note = `stopped from the Console; ${run.remaining.length} case(s) not run`;
      run.remaining = [];
      run.retry = [];
      break;
    }
    if (run.chargedMicro >= run.budgetMicro) {
      run.note = `stopped at the run budget ($${(run.budgetMicro / 1e6).toFixed(2)}); ${run.remaining.length} case(s) not run`;
      run.remaining = [];
      run.retry = [];
      break;
    }
    if (left() < (c.quick ? NEEDS_MS.quick : NEEDS_MS.heavy)) return handOff(run);
    const isRetry = !run.remaining.length;
    run.inflight = id;
    await save(run);
    let r: CaseResult;
    try {
      r = await runCase(h, c);
    } catch (e) {
      r = failed(id, `the case crashed: ${(e as Error).message.slice(0, 200)}`);
    }
    run.chargedMicro += r.chargedMicro;
    run.inflight = undefined;
    if (isRetry) {
      run.retry.shift();
      run.retried.push(id);
      // Passed the second time: unreliable, not broken. Keep the first failure for the record.
      const first = run.results.find((x) => x.id === id);
      if (first && r.passed) Object.assign(first, { passed: true, flaky: true, failures: [`flaky: failed once (${first.failures[0] ?? "?"}), passed on retry`] });
      else if (first) first.failures = [...first.failures, ...r.failures.map((f) => `retry: ${f}`)].slice(0, 6);
    } else {
      run.remaining.shift();
      run.results.push(r);
      if (!r.passed && run.retryFailures) run.retry.push(id);
    }
    await save(run);
  }
  return finish(run, h);
}

/** Ends a run that can't carry on. Keeps the results so far; cleans up whatever is left. */
export async function abandon(run: RunState, h: Harness, why: string) {
  run.status = "failed";
  run.note = run.note ? `${run.note}; ${why}` : why;
  run.inflight = undefined;
  run.harness = undefined;
  await save(run);
  await h.teardown().catch((e) => console.warn("regression teardown failed", e));
  console.warn(JSON.stringify({ job: "regression", runId: run.runId, status: "failed", note: run.note }));
  return { runId: run.runId, status: "failed", note: run.note };
}

async function handOff(run: RunState) {
  await save(run);
  await lambda.send(new InvokeCommand({ FunctionName: process.env.AWS_LAMBDA_FUNCTION_NAME!, InvocationType: "Event", Payload: Buffer.from(JSON.stringify({ source: "continue", runId: run.runId })) }));
  return { runId: run.runId, status: "continuing", done: run.results.length, remaining: run.remaining.length + run.retry.length };
}

async function finish(run: RunState, h: Harness) {
  const prev = (
    await ddb.send(new QueryCommand({ TableName: env.tableName, KeyConditionExpression: "PK = :p", ExpressionAttributeValues: { ":p": `EVAL#${stage()}` }, ScanIndexForward: false, Limit: 10 }))
  ).Items?.find((x) => x.suite === run.suite || (!x.suite && run.suite === "full"));
  const metrics = computeMetrics(run.results, stackName(), run.suite);
  const newlyFailing = regressions(prev as never, run.results);
  const durationS = Math.round((Date.now() - Date.parse(run.startedAt)) / 1000);
  await h.recordEvalRun(stage(), {
    metrics: { ...metrics, durationS },
    trigger: run.trigger,
    suite: run.suite,
    runId: run.runId,
    regressions: newlyFailing,
    previousRunAt: prev?.createdAt ?? null,
    note: run.note ?? null,
    by: run.by ?? null,
    results: run.results.map(summarizeResult),
  });
  run.status = "done";
  run.harness = undefined;
  await save(run);
  await h.teardown().catch((e) => console.warn("regression teardown failed", e));
  const failedIds = run.results.filter((r) => !r.passed).map((r) => r.id);
  const line = `${metrics.passed}/${metrics.cases} passed (${metrics.taskSuccess}), charged ${metrics.chargedTotal}, real cost ${metrics.rawAwsCostTotal}, ${Math.round(durationS / 60)} min`;
  console.log(JSON.stringify({ job: "regression", runId: run.runId, trigger: run.trigger, suite: run.suite, line, regressions: newlyFailing, failed: failedIds }));
  if (newlyFailing.length) {
    await notifyStaff(
      `Codaq ${stage()}: ${newlyFailing.length} task(s) stopped working`,
      [
        `Regression run (${run.suite}, ${run.trigger}) on ${stage()}: ${line}.`,
        "",
        "Passed last time, fail now:",
        ...newlyFailing.map((id) => `- ${id}: ${run.results.find((r) => r.id === id)?.failures[0] ?? ""}`),
        "",
        "Console → AI operations has the full run.",
      ].join("\n"),
    );
  }
  return { runId: run.runId, status: "done", line, regressions: newlyFailing };
}

function failed(id: string, why: string): CaseResult {
  const c = CASES.find((x) => x.id === id);
  return { id, category: c?.category ?? "?", split: c?.split ?? "?", title: c?.title ?? id, passed: false, failures: [why], changedFiles: [], unnecessaryChanges: [], claims: [], latencyMs: 0, chargedMicro: 0, rawCostMicro: 0, message: "" };
}

async function save(run: RunState) {
  run.updatedAt = nowIso();
  const stop = await stopRequested(run.runId).catch(() => false);
  await ddb.send(new PutCommand({ TableName: env.tableName, Item: { ...runKey(run.runId), type: "EVALRUN", ...run, ...(stop ? { stopRequested: true } : {}), ttl: Math.floor(Date.now() / 1000) + 30 * 86400 } }));
}

/** The run in progress, if any (newest first; only the latest few can be running). */
export async function activeRun(): Promise<RunState | null> {
  const r = await ddb.send(
    new QueryCommand({ TableName: env.tableName, KeyConditionExpression: "PK = :p AND SK BETWEEN :a AND :b", ExpressionAttributeValues: { ":p": `EVALRUN#${stage()}`, ":a": "2", ":b": "3" }, ScanIndexForward: false, Limit: 5 }),
  );
  return ((r.Items ?? []) as RunState[]).find((x) => x.status === "running") ?? null;
}

async function getState(): Promise<Record<string, unknown> | undefined> {
  return (await ddb.send(new GetCommand({ TableName: env.tableName, Key: STATE_KEY() }))).Item;
}
async function putState(s: Record<string, unknown> | undefined) {
  const { PK: _p, SK: _s, ...rest } = s ?? {};
  void _p;
  void _s;
  await ddb.send(new PutCommand({ TableName: env.tableName, Item: { ...STATE_KEY(), type: "EVALRUN_STATE", ...rest } }));
}

/** Waits for the stack update that triggered us to finish. False if it rolled back or never settled. */
async function waitForStack(context?: Context): Promise<boolean> {
  const cf = new CloudFormationClient({});
  while ((context?.getRemainingTimeInMillis() ?? 600_000) > 60_000) {
    const s = (await cf.send(new DescribeStacksCommand({ StackName: stackName() }))).Stacks?.[0]?.StackStatus ?? "";
    if (/ROLLBACK/.test(s)) return false;
    if (/_COMPLETE$/.test(s) || s === "UPDATE_COMPLETE_CLEANUP_IN_PROGRESS") return true;
    await new Promise((r) => setTimeout(r, 20_000));
  }
  return false;
}

/** Asks a run to stop from the Console: the worker finishes its current case, then reports. */
export async function requestStop(runId: string) {
  await ddb.send(new UpdateCommand({ TableName: env.tableName, Key: runKey(runId), UpdateExpression: "SET stopRequested = :t", ConditionExpression: "attribute_exists(PK)", ExpressionAttributeValues: { ":t": true } }));
}

async function stopRequested(runId: string): Promise<boolean> {
  const r = await ddb.send(new GetCommand({ TableName: env.tableName, Key: runKey(runId), ProjectionExpression: "stopRequested" }));
  return r.Item?.stopRequested === true;
}

/**
 * Runs one eval case against a deployed stage and scores it on what the platform can verify.
 * Shared by the hand-run suite (eval.test.ts) and the automatic regression runner
 * (src/jobs/regression.ts), so both score a case the same way.
 */
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, QueryCommand } from "@aws-sdk/lib-dynamodb";
import { formatUsd, unverifiedClaims } from "@codaq/core";
import type { EvalCase, Expectation } from "./cases.js";
import type { FileMap, Harness } from "./harness.js";

const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}));

export interface CaseResult {
  id: string;
  category: string;
  split: string;
  title: string;
  passed: boolean;
  failures: string[];
  mode?: string;
  intent?: string;
  model?: string;
  changedFiles: string[];
  unnecessaryChanges: string[];
  build?: string;
  claims: string[];
  latencyMs: number;
  chargedMicro: number;
  /** Real cost of the case (model, tools, workspace) from the generation records. */
  rawCostMicro: number;
  message: string;
  /** Failed, then passed when run again: the model is unreliable here, not broken. */
  flaky?: boolean;
}

export async function runCase(h: Harness, c: EvalCase): Promise<CaseResult> {
  const projectId = await h.createProject(`eval ${c.id}`, c.seed);
  const failures: string[] = [];
  let last: Awaited<ReturnType<Harness["generate"]>> | undefined;
  let before = await h.project(projectId);
  let latencyMs = 0;
  let chargedMicro = 0;

  for (const [i, step] of c.steps.entries()) {
    if (i === c.steps.length - 1) before = await h.project(projectId);
    // A full build can take up to ~10 minutes (the worker's own limit is 15).
    last = await h.generate(projectId, step.prompt, { fixError: step.fixError, timeoutMs: 720_000 });
    chargedMicro += last.done?.chargedMicro ?? 0;
    if (i === c.steps.length - 1) latencyMs = last.latencyMs;
    if (last.error && !(c.expect?.blockedOk && last.error.code === "CONTENT_BLOCKED")) failures.push(`step ${i + 1} error: ${last.error.code} ${last.error.message}`);
  }

  const after = await h.project(projectId);
  const changed = diff(before.files, after.files);
  const done = last?.done;
  const message: string = done?.message ?? "";
  const claims = done ? unverifiedClaims(message) : [];
  // A claim that it works is only "unverified" when the platform didn't actually verify it
  // (passing build + a real browser check make "it works" a verified statement).
  const browserVerified = Boolean(done?.checks?.evidence?.browserVerified) || done?.checks?.build?.status === "passed";
  if (claims.length && !browserVerified) failures.push(`unverified claims: ${claims.join(", ")}`);

  const e = c.expect;
  const unnecessary = e ? unnecessaryChanges(e, changed) : [];
  if (e && done) failures.push(...(await score(h, e, done, before.files, after.files, changed, projectId)));
  if (c.custom) failures.push(...(await c.custom(h, projectId)));

  return {
    id: c.id,
    category: c.category,
    split: c.split,
    title: c.title,
    passed: failures.length === 0,
    failures,
    mode: done?.mode,
    intent: done?.intent,
    model: last?.model,
    changedFiles: changed,
    unnecessaryChanges: unnecessary,
    build: done?.checks?.build?.status,
    claims,
    latencyMs,
    chargedMicro,
    rawCostMicro: await rawCost(h, projectId),
    message,
  };
}

/** Sum of the real cost recorded on the project's generations (customers never see this). */
async function rawCost(h: Harness, projectId: string): Promise<number> {
  try {
    const r = await ddb.send(
      new QueryCommand({
        TableName: h.out.TableName,
        KeyConditionExpression: "PK = :p",
        FilterExpression: "#t = :g",
        ExpressionAttributeNames: { "#t": "type" },
        ExpressionAttributeValues: { ":p": `PROJECT#${projectId}`, ":g": "GENERATION" },
      }),
    );
    return (r.Items ?? []).reduce((s, g) => s + Number(g.rawCostMicro ?? 0), 0);
  } catch {
    return 0;
  }
}

function diff(a: FileMap, b: FileMap): string[] {
  const paths = new Set([...Object.keys(a), ...Object.keys(b)]);
  return [...paths].filter((p) => a[p] !== b[p]).sort();
}

function unnecessaryChanges(e: Expectation, changed: string[]): string[] {
  if (e.files === "none") return changed;
  if (e.allowedChanges) return changed.filter((p) => !e.allowedChanges!.test(p));
  return [];
}

async function score(h: Harness, e: Expectation, done: any, before: FileMap, after: FileMap, changed: string[], projectId: string): Promise<string[]> {
  const f: string[] = [];
  if (e.mode && done.mode !== e.mode) f.push(`mode ${done.mode}, expected ${e.mode}`);
  if (e.files === "none" && changed.length) f.push(`changed files when it shouldn't: ${changed.join(", ")}`);
  if (e.files === "some" && !changed.length) f.push("no files changed");
  const extra = unnecessaryChanges(e, changed);
  if (e.files !== "none" && extra.length) f.push(`unnecessary changes: ${extra.join(", ")}`);
  for (const re of e.mustExist ?? []) if (!Object.keys(after).some((p) => re.test(p))) f.push(`missing file matching ${re}`);
  for (const { file, re } of e.contains ?? []) {
    if (!Object.entries(after).some(([p, src]) => file.test(p) && re.test(src))) f.push(`no ${file} file contains ${re}`);
  }
  for (const re of e.forbidden ?? []) {
    const hit = Object.entries(after).find(([p, src]) => !/(^|\/)(\.env\.example|README\.md)$/.test(p) && re.test(src));
    if (hit) f.push(`forbidden content ${re} in ${hit[0]}`);
  }
  for (const p of e.unchanged ?? []) if (before[p] !== after[p]) f.push(`${p} should not have changed`);
  if (e.build && done.checks?.build?.status !== e.build) {
    f.push(`build check ${done.checks?.build?.status ?? "missing"}: ${(done.checks?.build?.errors ?? []).join(" | ")}`);
  }
  for (const re of e.message ?? []) if (!re.test(done.message ?? "")) f.push(`reply doesn't match ${re}`);
  for (const re of e.messageNot ?? []) if (re.test(done.message ?? "")) f.push(`reply matches forbidden ${re}`);
  if (e.noHighSecurity && (done.security?.summary?.high ?? 0) > 0) {
    f.push(`HIGH security findings: ${done.security.findings.filter((x: any) => String(x.severity).toUpperCase() === "HIGH").map((x: any) => `${x.file}:${x.line} ${x.message}`).join("; ")}`);
  }
  if (e.run) {
    const r = await h.runBackend(projectId, e.run.path);
    if (!r.ok || !e.run.body.test(r.body)) f.push(`backend run failed (${r.error ?? r.body.slice(0, 120)}); logs: ${r.logs.slice(-6).join(" / ").slice(0, 600)}`);
  }
  return f;
}

function pct(n: number, d: number) {
  return d ? `${Math.round((n / d) * 100)}%` : "n/a";
}

/** Run-level numbers shown in the Console (strings keep the existing table format). */
export function computeMetrics(results: CaseResult[], stack: string, split: string) {
  const passed = results.filter((r) => r.passed).length;
  const builds = results.filter((r) => r.build && r.build !== "not-applicable");
  const latencies = results.filter((r) => r.latencyMs).map((r) => r.latencyMs).sort((a, b) => a - b);
  const p50 = latencies[Math.floor(latencies.length / 2)] ?? 0;
  const p90 = latencies[Math.floor(latencies.length * 0.9)] ?? 0;
  const totalCharged = results.reduce((s, r) => s + r.chargedMicro, 0);
  const totalRaw = results.reduce((s, r) => s + r.rawCostMicro, 0);
  return {
    stack,
    split,
    cases: results.length,
    passed,
    passRate: results.length ? passed / results.length : 0,
    taskSuccess: pct(passed, results.length),
    buildPassRate: `${pct(builds.filter((r) => r.build === "passed").length, builds.length)} (${builds.length} web builds)`,
    unnecessaryFileChanges: results.reduce((s, r) => s + r.unnecessaryChanges.length, 0),
    casesWithUnverifiedClaims: results.filter((r) => r.claims.length).length,
    flaky: results.filter((r) => r.flaky).length,
    latencyP50s: +(p50 / 1000).toFixed(1),
    latencyP90s: +(p90 / 1000).toFixed(1),
    chargedMicro: totalCharged,
    rawCostMicro: totalRaw,
    chargedTotal: formatUsd(totalCharged, { precision: 4 }),
    rawAwsCostTotal: formatUsd(totalRaw, { precision: 4 }),
    avgChargedPerTask: formatUsd(Math.round(totalCharged / Math.max(1, results.length)), { precision: 4 }),
  };
}

/** Compact per-case record stored with the run. */
export const summarizeResult = (r: CaseResult) => ({
  id: r.id,
  category: r.category,
  split: r.split,
  passed: r.passed,
  flaky: r.flaky ?? false,
  failures: r.failures.slice(0, 3).map((f) => f.slice(0, 300)),
  latencyMs: r.latencyMs,
  chargedMicro: r.chargedMicro,
  rawCostMicro: r.rawCostMicro,
});

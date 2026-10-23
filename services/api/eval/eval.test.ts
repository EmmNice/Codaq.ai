/**
 * Codaq agent evaluation suite, run against a DEPLOYED stage:
 *
 *   STACK=CodaqDev npx vitest --run --config eval/vitest.config.ts
 *   EVAL_SPLIT=holdout ...        only the held-out cases
 *   EVAL_ONLY=new-tip,inc-green   specific cases
 *
 * Writes eval/results/<stack>-<timestamp>.json and a Markdown summary, and prints the metrics:
 * task success, unnecessary file changes, build pass rate, unverified claims, latency, cost.
 * Run it whenever prompts, models, routing or tools change, and compare with the last report.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { formatUsd, unverifiedClaims, usd } from "@codaq/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CASES, type EvalCase, type Expectation } from "./cases.js";
import { type FileMap, Harness } from "./harness.js";

const STACK = process.env.STACK ?? "CodaqDev";
const SPLIT = process.env.EVAL_SPLIT; // "dev" | "holdout" | undefined (all)
const ONLY = process.env.EVAL_ONLY?.split(",").map((s) => s.trim());
const selected = CASES.filter((c) => (!SPLIT || c.split === SPLIT) && (!ONLY || ONLY.includes(c.id)));

interface CaseResult {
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
  message: string;
}

const h = new Harness(STACK);
const results: CaseResult[] = [];

beforeAll(async () => {
  await h.setup(usd(25));
}, 50 * 60_000); // may wait for another live suite (eval/test-lock.ts)

afterAll(async () => {
  const metrics = writeReport();
  if (metrics) {
    await h
      .recordEvalRun(STACK.replace(/^Codaq/, "").toLowerCase(), {
        metrics,
        results: results.map((r) => ({ id: r.id, category: r.category, split: r.split, passed: r.passed, failures: r.failures.slice(0, 3), latencyMs: r.latencyMs, chargedMicro: r.chargedMicro })),
      })
      .catch((e) => console.warn("could not record eval run", e));
  }
  await h.teardown();
}, 120_000);

describe(`Codaq agent eval (${STACK}, ${SPLIT ?? "all"} split, ${selected.length} cases)`, () => {
  for (const c of selected) {
    it(`${c.id}: ${c.title}`, async () => {
      const r = await runCase(c);
      results.push(r);
      expect(r.failures, `${c.id}\n${r.message.slice(0, 600)}`).toEqual([]);
    }, 600_000);
  }
});

async function runCase(c: EvalCase): Promise<CaseResult> {
  const projectId = await h.createProject(`eval ${c.id}`, c.seed);
  const failures: string[] = [];
  let last: Awaited<ReturnType<Harness["generate"]>> | undefined;
  let before = await h.project(projectId);
  let latencyMs = 0;
  let chargedMicro = 0;

  for (const [i, step] of c.steps.entries()) {
    if (i === c.steps.length - 1) before = await h.project(projectId);
    last = await h.generate(projectId, step.prompt, { fixError: step.fixError });
    chargedMicro += last.done?.chargedMicro ?? 0;
    if (i === c.steps.length - 1) latencyMs = last.latencyMs;
    if (last.error) failures.push(`step ${i + 1} error: ${last.error.code} ${last.error.message}`);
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
  if (e && done) failures.push(...(await score(e, done, before.files, after.files, changed, projectId)));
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
    message,
  };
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

async function score(e: Expectation, done: any, before: FileMap, after: FileMap, changed: string[], projectId: string): Promise<string[]> {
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
    f.push(`HIGH security findings: ${done.security.findings.filter((x: any) => x.severity === "HIGH").map((x: any) => `${x.file}:${x.line} ${x.message}`).join("; ")}`);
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

function writeReport() {
  if (!results.length) return null;
  const dir = join(dirname(fileURLToPath(import.meta.url)), "results");
  mkdirSync(dir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const passed = results.filter((r) => r.passed).length;
  const builds = results.filter((r) => r.build && r.build !== "not-applicable");
  const latencies = results.filter((r) => r.latencyMs).map((r) => r.latencyMs).sort((a, b) => a - b);
  const p50 = latencies[Math.floor(latencies.length / 2)] ?? 0;
  const p90 = latencies[Math.floor(latencies.length * 0.9)] ?? 0;
  const totalCharged = results.reduce((s, r) => s + r.chargedMicro, 0);
  const metrics = {
    stack: STACK,
    split: SPLIT ?? "all",
    cases: results.length,
    taskSuccess: pct(passed, results.length),
    buildPassRate: `${pct(builds.filter((r) => r.build === "passed").length, builds.length)} (${builds.length} web builds)`,
    unnecessaryFileChanges: results.reduce((s, r) => s + r.unnecessaryChanges.length, 0),
    casesWithUnverifiedClaims: results.filter((r) => r.claims.length).length,
    latencyP50s: +(p50 / 1000).toFixed(1),
    latencyP90s: +(p90 / 1000).toFixed(1),
    chargedTotal: formatUsd(totalCharged, { precision: 4 }),
    rawAwsCostTotal: formatUsd(Math.round(totalCharged / 3), { precision: 4 }),
    avgChargedPerTask: formatUsd(Math.round(totalCharged / results.length), { precision: 4 }),
  };
  writeFileSync(join(dir, `${STACK}-${stamp}.json`), JSON.stringify({ metrics, results }, null, 2));

  const rows = results.map(
    (r) =>
      `| ${r.passed ? "✅" : "❌"} | ${r.id} | ${r.category} | ${r.split} | ${r.mode ?? "-"}/${r.intent ?? "-"} | ${r.changedFiles.length} | ${r.build ?? "-"} | ${(r.latencyMs / 1000).toFixed(1)}s | ${formatUsd(r.chargedMicro, { precision: 4 })} | ${r.failures.join("; ").replace(/\|/g, "\\|").slice(0, 220)} |`,
  );
  const md = [
    `# Agent eval: ${STACK}, ${metrics.split} split (${new Date().toISOString()})`,
    "",
    ...Object.entries(metrics).map(([k, v]) => `- **${k}**: ${v}`),
    "",
    "| | Case | Category | Split | Mode/intent | Files changed | Build | Latency | Charged | Failures |",
    "|---|---|---|---|---|---|---|---|---|---|",
    ...rows,
    "",
  ].join("\n");
  writeFileSync(join(dir, `${STACK}-${stamp}.md`), md);
  writeFileSync(join(dir, `latest-${STACK}.md`), md);
  console.log(`\n${md}`);
  return metrics;
}

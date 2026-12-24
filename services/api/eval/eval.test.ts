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
import { formatUsd, usd } from "@codaq/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CASES } from "./cases.js";
import { Harness } from "./harness.js";
import { type CaseResult, computeMetrics, runCase, summarizeResult } from "./runner.js";

const STACK = process.env.STACK ?? "CodaqDev";
const SPLIT = process.env.EVAL_SPLIT; // "dev" | "holdout" | undefined (all)
const ONLY = process.env.EVAL_ONLY?.split(",").map((s) => s.trim());
const selected = CASES.filter((c) => (!SPLIT || c.split === SPLIT) && (!ONLY || ONLY.includes(c.id)));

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
        trigger: "manual",
        results: results.map(summarizeResult),
      })
      .catch((e) => console.warn("could not record eval run", e));
  }
  await h.teardown();
}, 120_000);

describe(`Codaq agent eval (${STACK}, ${SPLIT ?? "all"} split, ${selected.length} cases)`, () => {
  for (const c of selected) {
    it(`${c.id}: ${c.title}`, async () => {
      const r = await runCase(h, c);
      results.push(r);
      expect(r.failures, `${c.id}\n${r.message.slice(0, 600)}`).toEqual([]);
    }, 600_000);
  }
});

function writeReport() {
  if (!results.length) return null;
  const dir = join(dirname(fileURLToPath(import.meta.url)), "results");
  mkdirSync(dir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const metrics = computeMetrics(results, STACK, SPLIT ?? "all");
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

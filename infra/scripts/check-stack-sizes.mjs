#!/usr/bin/env node
/**
 * Fails when any synthesized stack (parent or nested) gets close to CloudFormation's 500-resource
 * limit, which AWS doesn't raise, or has non-ASCII text (CloudFormation stores it as "?"). Run after `cdk synth`: node scripts/check-stack-sizes.mjs [cdk.out]
 * Put new resources in a nested stack (ApiRoutes for routes, JobAlarms for alarms…) instead.
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

const dir = process.argv[2] ?? "cdk.out";
const WARN = 450;
const LIMIT = 500;
let failed = false;
const rows = readdirSync(dir)
  .filter((f) => f.endsWith(".template.json"))
  .map((f) => ({ f, n: Object.keys(JSON.parse(readFileSync(path.join(dir, f), "utf8")).Resources ?? {}).length }))
  .sort((a, b) => b.n - a.n);
// CloudFormation stores templates with non-ASCII characters replaced by "?", so a template that
// has any never matches what is deployed, and stack refactors are refused ("Modify").
for (const f of readdirSync(dir).filter((x) => x.endsWith(".template.json"))) {
  const text = readFileSync(path.join(dir, f), "utf8");
  const bad = text.match(/.{0,40}[^\x00-\x7f].{0,20}/g);
  if (bad) {
    failed = true;
    console.log(`✗ ${f}: non-ASCII text in the template (use plain ASCII in descriptions):`, [...new Set(bad)].slice(0, 3));
  }
}
for (const { f, n } of rows) {
  const over = n > WARN;
  failed ||= over;
  if (over || n > 300) console.log(`${over ? "✗" : " "} ${String(n).padStart(3)} / ${LIMIT}  ${f}`);
}
console.log(failed ? `A stack has more than ${WARN} resources: move new resources into a nested stack (docs/audit/STACK_LIMIT_PLAN.md).` : `All ${rows.length} templates are under ${WARN} resources.`);
process.exit(failed ? 1 : 0);

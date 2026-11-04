/**
 * Re-runs the functional flow of saved quality-eval builds (eval/results/quality/<tag>/<id>.files.json)
 * without rebuilding. Usage: npx tsx eval/flow-rerun.ts <tag> [ids…]
 */
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { InvokeCommand, LambdaClient } from "@aws-sdk/client-lambda";
import { QUALITY_CASES } from "./quality-cases.js";
import { artifact } from "./artifacts.js";

const [tag = "after", ...ids] = process.argv.slice(2);
const dir = new URL(`./results/quality/${tag}/`, import.meta.url).pathname;
const lambda = new LambdaClient({});
const BROWSER_FN = `codaq-${(process.env.STACK ?? "CodaqLab").replace(/^Codaq/, "").toLowerCase()}-browser-check`;
for (const c of QUALITY_CASES.filter((x) => x.flow && (!ids.length || ids.includes(x.id)))) {
  const filesPath = `${dir}${c.id}.files.json`;
  if (!existsSync(filesPath)) continue;
  const files = JSON.parse(readFileSync(filesPath, "utf8"));
  const res = await lambda.send(new InvokeCommand({ FunctionName: BROWSER_FN, Payload: Buffer.from(JSON.stringify({ files, viewport: { width: 1280, height: 800 }, waitMs: 2500, actions: c.flow!.actions, screenshot: true })) }));
  const fr = JSON.parse(Buffer.from(res.Payload ?? []).toString());
  const matched = new RegExp(c.flow!.expect, "i").test((fr.visibleText ?? fr.text)) && !(c.flow!.reject && new RegExp(c.flow!.reject, "i").test(fr.visibleText ?? fr.text));
  const flow = { ok: fr.actionErrors.length === 0 && fr.pageErrors.length === 0 && matched, actionErrors: fr.actionErrors.slice(0, 3), matched, route: fr.route };
  if (fr.screenshot) writeFileSync(artifact(`screenshots/quality/${tag}/${c.id}-flow.png`), Buffer.from(fr.screenshot, "base64"));
  const rp = `${dir}${c.id}.json`;
  const r = JSON.parse(readFileSync(rp, "utf8"));
  r.flow = flow;
  writeFileSync(rp, JSON.stringify(r, null, 2));
  console.log(c.id.padEnd(20), JSON.stringify(flow));
}

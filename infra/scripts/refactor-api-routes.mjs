#!/usr/bin/env node
/**
 * Step 2 of the ApiRoutes migration (docs/audit/STACK_LIMIT_PLAN.md): moves the customer HTTP API's
 * routes and integrations from the parent stack into the Platform/ApiRoutes nested stack with a
 * CloudFormation stack refactor. Resources keep their physical identity (no create, no delete).
 *
 *   node scripts/refactor-api-routes.mjs <Stack> <cdk out dir of the FINAL phase> [--execute]
 *
 * Without --execute it only creates the refactor and prints its preview. It refuses to execute
 * unless every action is a MOVE of one of the expected resources.
 *
 * Templates come from what is DEPLOYED (after step 1), not from local code, so nothing else can
 * change: the parent loses exactly the routes and integrations, and the nested stack gains them as
 * the final-phase synth defines them (the same properties, with references to parent resources
 * turned into the nested stack's existing parameters).
 */
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync, writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const [stack, outDir, flag] = process.argv.slice(2);
if (!stack || !outDir) {
  console.error("usage: refactor-api-routes.mjs <Stack> <cdk.out of final phase> [--execute]");
  process.exit(2);
}
const execute = flag === "--execute";
const region = process.env.AWS_REGION ?? "us-east-1";
const aws = (...args) => JSON.parse(execFileSync("aws", [...args, "--region", region, "--output", "json"], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }) || "null");
const strip = (v) => {
  const c = structuredClone(v);
  delete c.Metadata;
  return c;
};
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// ── Local final-phase templates ──────────────────────────────────────────────
const finalParent = JSON.parse(readFileSync(path.join(outDir, `${stack}.template.json`), "utf8"));
const nestedFile = readdirSync(outDir).find((f) => f.startsWith(`${stack}PlatformApiRoutes`) && f.endsWith(".nested.template.json"));
if (!nestedFile) throw new Error("no ApiRoutes nested template in " + outDir);
const finalNested = JSON.parse(readFileSync(path.join(outDir, nestedFile), "utf8"));
const stackRes = Object.keys(finalParent.Resources).find((k) => k.startsWith("PlatformApiRoutesNestedStack") && finalParent.Resources[k].Type === "AWS::CloudFormation::Stack");
if (!stackRes) throw new Error("no ApiRoutes nested stack resource in the final template");

// ── Deployed templates (after step 1) ────────────────────────────────────────
const deployedParent = aws("cloudformation", "get-template", "--stack-name", stack, "--template-stage", "Original").TemplateBody;
const parentTpl = typeof deployedParent === "string" ? JSON.parse(deployedParent) : deployedParent;
if (!parentTpl.Resources[stackRes]) throw new Error(`${stack} has no ${stackRes}: deploy step 1 (-c apiRoutesPhase=prepare) first`);
const nestedArn = aws("cloudformation", "describe-stack-resource", "--stack-name", stack, "--logical-resource-id", stackRes).StackResourceDetail.PhysicalResourceId;
const nestedName = nestedArn.split("/")[1];
const deployedNested = aws("cloudformation", "get-template", "--stack-name", nestedArn, "--template-stage", "Original").TemplateBody;
const nestedTpl = typeof deployedNested === "string" ? JSON.parse(deployedNested) : deployedNested;

// ── What moves: parent routes/integrations under Platform/Http ↔ final nested ids, by construct path
const moving = (tpl, prefix) =>
  Object.fromEntries(
    Object.entries(tpl.Resources)
      .filter(([, v]) => (v.Type === "AWS::ApiGatewayV2::Route" || v.Type === "AWS::ApiGatewayV2::Integration") && String(v.Metadata?.["aws:cdk:path"] ?? "").startsWith(prefix))
      .map(([k, v]) => [v.Metadata["aws:cdk:path"].slice(prefix.length), k]),
  );
const src = moving(parentTpl, `${stack}/Platform/Http/`);
const dst = moving(finalNested, `${stack}/Platform/ApiRoutes/`);
const srcPaths = Object.keys(src).sort();
const dstPaths = Object.keys(dst).sort();
if (!srcPaths.length) throw new Error("nothing to move: are the routes already in the nested stack?");
if (!same(srcPaths, dstPaths)) {
  console.error("route sets differ between the deployed parent and the final synth:");
  console.error(" only deployed:", srcPaths.filter((p) => !dst[p]));
  console.error(" only final:", dstPaths.filter((p) => !src[p]));
  process.exit(1);
}
const idMap = Object.fromEntries(srcPaths.map((p) => [src[p], dst[p]]));

// The moved definitions must be the same as deployed, once parent references become parameters.
const paramOf = new Map(Object.entries(parentTpl.Resources[stackRes].Properties.Parameters ?? {}).map(([name, expr]) => [JSON.stringify(expr), name]));
const translate = (o) => {
  if (Array.isArray(o)) return o.map(translate);
  if (o && typeof o === "object") {
    const keys = Object.keys(o);
    if (keys.length === 1 && (keys[0] === "Ref" || keys[0] === "Fn::GetAtt")) {
      const p = paramOf.get(JSON.stringify(o));
      if (p) return { Ref: p };
      if (o.Ref && idMap[o.Ref]) return { Ref: idMap[o.Ref] };
      if (o["Fn::GetAtt"] && idMap[o["Fn::GetAtt"][0]]) return { "Fn::GetAtt": [idMap[o["Fn::GetAtt"][0]], ...o["Fn::GetAtt"].slice(1)] };
      if (o.Ref && !String(o.Ref).startsWith("AWS::")) throw new Error(`moved resource references ${o.Ref}, which isn't passed to the nested stack`);
    }
    return Object.fromEntries(keys.map((k) => [k, translate(o[k])]));
  }
  return o;
};
const mismatched = srcPaths.filter((p) => !same(translate(strip(parentTpl.Resources[src[p]])), strip(finalNested.Resources[dst[p]])));
if (mismatched.length) {
  console.error("moved resources would change (a refactor can't change resources):", mismatched.slice(0, 5));
  process.exit(1);
}

// ── Refactored templates ─────────────────────────────────────────────────────
const newParent = structuredClone(parentTpl);
for (const id of Object.keys(idMap)) delete newParent.Resources[id];
// Nothing left in the parent may point at a moved resource.
const left = JSON.stringify(newParent);
const dangling = Object.keys(idMap).filter((id) => left.includes(`"${id}"`));
if (dangling.length) throw new Error("parent still references moved resources: " + dangling.slice(0, 5).join(", "));

const newNested = structuredClone(nestedTpl);
for (const p of srcPaths) newNested.Resources[dst[p]] = finalNested.Resources[dst[p]];
for (const k of Object.keys(nestedTpl.Resources)) if (!same(strip(nestedTpl.Resources[k]), strip(newNested.Resources[k]))) throw new Error("existing nested resource would change: " + k);

const parentCount = Object.keys(newParent.Resources).length;
const nestedCount = Object.keys(newNested.Resources).length;
console.log(`${stack}: moving ${srcPaths.length} resources → ${nestedName}`);
console.log(`  parent ${Object.keys(parentTpl.Resources).length} → ${parentCount}, nested ${Object.keys(nestedTpl.Resources).length} → ${nestedCount}`);

// ── Upload, create the refactor, check the preview ───────────────────────────
const account = aws("sts", "get-caller-identity").Account;
const bucket = `cdk-hnb659fds-assets-${account}-${region}`;
const dir = mkdtempSync(path.join(tmpdir(), "refactor-"));
const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const upload = (name, tpl) => {
  const file = path.join(dir, name);
  writeFileSync(file, JSON.stringify(tpl));
  const key = `stack-refactor/${stack}/${stamp}/${name}`;
  execFileSync("aws", ["s3", "cp", file, `s3://${bucket}/${key}`, "--region", region, "--only-show-errors"]);
  return `https://${bucket}.s3.${region}.amazonaws.com/${key}`;
};
const parentUrl = upload("parent.json", newParent);
const nestedUrl = upload("nested.json", newNested);
const mappings = Object.entries(idMap).map(([from, to]) => ({ Source: { StackName: stack, LogicalResourceId: from }, Destination: { StackName: nestedName, LogicalResourceId: to } }));
const mapFile = path.join(dir, "mappings.json");
writeFileSync(mapFile, JSON.stringify(mappings));
const defsFile = path.join(dir, "defs.json");
writeFileSync(defsFile, JSON.stringify([{ StackName: stack, TemplateURL: parentUrl }, { StackName: nestedName, TemplateURL: nestedUrl }]));

const { StackRefactorId: id } = aws("cloudformation", "create-stack-refactor", "--description", `Move ${stack} HTTP API routes into ApiRoutes`, "--stack-definitions", `file://${defsFile}`, "--resource-mappings", `file://${mapFile}`);
console.log("refactor", id);
const sleep = (s) => execFileSync("sleep", [String(s)]);
let d;
for (;;) {
  d = aws("cloudformation", "describe-stack-refactor", "--stack-refactor-id", id);
  if (!d.Status.endsWith("IN_PROGRESS")) break;
  sleep(5);
}
console.log("validation:", d.Status, d.StatusReason ?? "");
if (d.Status !== "CREATE_COMPLETE") process.exit(1);

const actions = [];
let token;
do {
  const r = aws("cloudformation", "list-stack-refactor-actions", "--stack-refactor-id", id, ...(token ? ["--next-token", token] : []));
  actions.push(...r.StackRefactorActions);
  token = r.NextToken;
} while (token);
const byAction = actions.reduce((m, a) => ((m[`${a.Action}/${a.Entity}`] = (m[`${a.Action}/${a.Entity}`] ?? 0) + 1), m), {});
console.log("actions:", byAction);
const expected = new Set(Object.keys(idMap));
const unexpected = actions.filter((a) => a.Entity === "RESOURCE" && (a.Action !== "MOVE" || !expected.has(a.ResourceMapping?.Source?.LogicalResourceId)));
const stackLevel = actions.filter((a) => a.Entity !== "RESOURCE");
const moves = actions.filter((a) => a.Entity === "RESOURCE" && a.Action === "MOVE");
for (const a of [...unexpected, ...stackLevel]) console.log("  !", a.Action, a.Entity, a.PhysicalResourceId ?? "", a.Description ?? "");
const notes = [...new Set(moves.map((a) => a.Description))];
console.log("move notes:", notes);
writeFileSync(path.join(dir, "actions.json"), JSON.stringify(actions, null, 2));
console.log("preview saved in", dir);
const ok = !unexpected.length && moves.length === expected.size;
console.log(ok ? `OK: ${moves.length} MOVE actions, nothing created or deleted.` : "NOT OK: refusing to execute.");
if (!ok || !execute) process.exit(ok ? 0 : 1);

aws("cloudformation", "execute-stack-refactor", "--stack-refactor-id", id);
for (;;) {
  d = aws("cloudformation", "describe-stack-refactor", "--stack-refactor-id", id);
  if (!String(d.ExecutionStatus).endsWith("IN_PROGRESS")) break;
  sleep(5);
}
console.log("execution:", d.ExecutionStatus, d.ExecutionStatusReason ?? "");
process.exit(d.ExecutionStatus === "EXECUTE_COMPLETE" || d.ExecutionStatus === "SUCCEEDED" ? 0 : 1);

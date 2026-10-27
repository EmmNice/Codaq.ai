#!/usr/bin/env node
/**
 * Step 2 of the ApiRoutes migration, by retain-and-import (docs/audit/STACK_LIMIT_PLAN.md). Use it
 * where CloudFormation stack refactoring refuses the move. The routes and integrations themselves
 * are never changed or recreated:
 *
 *   retain   Marks the parent's routes and integrations DeletionPolicy/UpdateReplacePolicy Retain
 *            (a template-only change: no resource is updated).
 *   detach   Removes them from the parent template. Retained, they keep serving traffic exactly
 *            as before; CloudFormation just stops managing them.
 *   import   Imports them into the ApiRoutes nested stack (an IMPORT change set with only those
 *            resources), with the definitions of the final-phase synth.
 *
 *   node scripts/import-api-routes.mjs <Stack> <cdk.out of final phase> <retain|detach|import> [--execute]
 *
 * Every step creates a change set, prints it and refuses to execute unless it has exactly the
 * expected changes. Templates come from what is deployed, so nothing else can change. After
 * `import`, a normal deploy (final phase) only changes the deletion policies back.
 */
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync, writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const [stack, outDir, step, flag] = process.argv.slice(2);
if (!stack || !outDir || !["retain", "detach", "import"].includes(step)) {
  console.error("usage: import-api-routes.mjs <Stack> <cdk.out final> retain|detach|import [--execute]");
  process.exit(2);
}
const execute = flag === "--execute";
const region = process.env.AWS_REGION ?? "us-east-1";
const awsRaw = (...a) => execFileSync("aws", [...a, "--region", region, "--output", "json"], { encoding: "utf8", maxBuffer: 64 << 20 });
const aws = (...a) => {
  const o = awsRaw(...a);
  return o.trim() ? JSON.parse(o) : null;
};
const sleep = (s) => execFileSync("sleep", [String(s)]);
const tplOf = (name) => {
  const b = aws("cloudformation", "get-template", "--stack-name", name, "--template-stage", "Original").TemplateBody;
  return typeof b === "string" ? JSON.parse(b) : b;
};
const strip = (v) => {
  const c = structuredClone(v);
  delete c.Metadata;
  delete c.DeletionPolicy;
  delete c.UpdateReplacePolicy;
  return c;
};
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

const finalParent = JSON.parse(readFileSync(path.join(outDir, `${stack}.template.json`), "utf8"));
const nestedFile = readdirSync(outDir).find((f) => f.startsWith(`${stack}PlatformApiRoutes`) && f.endsWith(".nested.template.json"));
const finalNested = JSON.parse(readFileSync(path.join(outDir, nestedFile), "utf8"));
const stackRes = Object.keys(finalParent.Resources).find((k) => k.startsWith("PlatformApiRoutesNestedStack") && finalParent.Resources[k].Type === "AWS::CloudFormation::Stack");
const parent = tplOf(stack);
if (!parent.Resources[stackRes]) throw new Error(`${stack} has no ApiRoutes nested stack: deploy step 1 (-c apiRoutesPhase=prepare) first`);
const nestedArn = aws("cloudformation", "describe-stack-resource", "--stack-name", stack, "--logical-resource-id", stackRes).StackResourceDetail.PhysicalResourceId;
const nested = tplOf(nestedArn);

const isMoving = (v, prefix) => (v.Type === "AWS::ApiGatewayV2::Route" || v.Type === "AWS::ApiGatewayV2::Integration") && String(v.Metadata?.["aws:cdk:path"] ?? "").startsWith(prefix);
const byPath = (tpl, prefix) => Object.fromEntries(Object.entries(tpl.Resources).filter(([, v]) => isMoving(v, prefix)).map(([k, v]) => [v.Metadata["aws:cdk:path"].slice(prefix.length), k]));
const dst = byPath(finalNested, `${stack}/Platform/ApiRoutes/`);

// The record of what moves (kept between steps: after `detach` the parent no longer has them).
const recordFile = path.join(outDir, `${stack}.api-routes-move.json`);
let record;
if (step === "import") {
  record = JSON.parse(readFileSync(recordFile, "utf8"));
} else {
  const src = byPath(parent, `${stack}/Platform/Http/`);
  if (!Object.keys(src).length) throw new Error("nothing to move in the parent");
  if (!same(Object.keys(src).sort(), Object.keys(dst).sort())) throw new Error("route sets differ between the deployed parent and the final synth");
  // Physical ids: API id, route ids and integration ids.
  const phys = new Map();
  let token;
  do {
    const r = aws("cloudformation", "list-stack-resources", "--stack-name", stack, ...(token ? ["--next-token", token] : []));
    for (const s of r.StackResourceSummaries) phys.set(s.LogicalResourceId, s.PhysicalResourceId);
    token = r.NextToken;
  } while (token);
  record = {
    stack,
    apiId: phys.get(parent.Resources[src[Object.keys(src)[0]]].Properties.ApiId.Ref),
    items: Object.keys(src).map((p) => ({ path: p, from: src[p], to: dst[p], type: parent.Resources[src[p]].Type, physicalId: phys.get(src[p]), definition: parent.Resources[src[p]] })),
  };
  writeFileSync(recordFile, JSON.stringify(record, null, 2));
}
const items = record.items;

// Same definitions once parent references become the nested stack's parameters.
const paramOf = new Map(Object.entries(parent.Resources[stackRes].Properties.Parameters ?? {}).map(([n, e]) => [JSON.stringify(e), n]));
const idMap = Object.fromEntries(items.map((i) => [i.from, i.to]));
const translate = (o) => {
  if (Array.isArray(o)) return o.map(translate);
  if (o && typeof o === "object") {
    const keys = Object.keys(o);
    if (keys.length === 1 && (keys[0] === "Ref" || keys[0] === "Fn::GetAtt")) {
      const p = paramOf.get(JSON.stringify(o));
      if (p) return { Ref: p };
      if (o.Ref && idMap[o.Ref]) return { Ref: idMap[o.Ref] };
    }
    return Object.fromEntries(keys.map((k) => [k, translate(o[k])]));
  }
  return o;
};
const mismatch = items.filter((i) => !same(translate(strip(i.definition)), strip(finalNested.Resources[i.to])));
if (mismatch.length) throw new Error("definitions differ from the final synth: " + mismatch.slice(0, 3).map((i) => i.path).join(", "));

// ── Change set helpers ───────────────────────────────────────────────────────
const account = aws("sts", "get-caller-identity").Account;
const bucket = `cdk-hnb659fds-assets-${account}-${region}`;
const dir = mkdtempSync(path.join(tmpdir(), "import-"));
const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const upload = (name, tpl) => {
  const file = path.join(dir, name);
  writeFileSync(file, JSON.stringify(tpl));
  const key = `stack-import/${stack}/${stamp}/${name}`;
  execFileSync("aws", ["s3", "cp", file, `s3://${bucket}/${key}`, "--region", region, "--only-show-errors"]);
  return `https://${bucket}.s3.${region}.amazonaws.com/${key}`;
};
const changeSet = (target, url, type, extra = []) => {
  const name = `apiroutes-${step}-${Date.now()}`;
  const params = (aws("cloudformation", "describe-stacks", "--stack-name", target).Stacks[0].Parameters ?? []).map((p) => `ParameterKey=${p.ParameterKey},UsePreviousValue=true`);
  aws("cloudformation", "create-change-set", "--stack-name", target, "--change-set-name", name, "--change-set-type", type, "--template-url", url, "--capabilities", "CAPABILITY_IAM", "CAPABILITY_NAMED_IAM", "CAPABILITY_AUTO_EXPAND", ...(params.length ? ["--parameters", ...params] : []), ...extra);
  let d;
  for (;;) {
    d = aws("cloudformation", "describe-change-set", "--stack-name", target, "--change-set-name", name);
    if (!d.Status.endsWith("IN_PROGRESS") && d.Status !== "CREATE_PENDING") break;
    sleep(5);
  }
  const changes = [...(d.Changes ?? [])];
  let token = d.NextToken;
  while (token) {
    const r = aws("cloudformation", "describe-change-set", "--stack-name", target, "--change-set-name", name, "--next-token", token);
    changes.push(...(r.Changes ?? []));
    token = r.NextToken;
  }
  return { name, status: d.Status, reason: d.StatusReason, changes: changes.map((c) => c.ResourceChange) };
};
const summary = (cs) => {
  const m = {};
  for (const c of cs.changes) m[`${c.Action} ${c.ResourceType} ${c.Replacement ? "replace=" + c.Replacement : ""}`.trim()] = (m[`${c.Action} ${c.ResourceType} ${c.Replacement ? "replace=" + c.Replacement : ""}`.trim()] ?? 0) + 1;
  return m;
};
const run = (target, cs, expectOk) => {
  console.log(`change set ${cs.name} on ${target.split("/")[1] ?? target}: ${cs.status} ${cs.reason ?? ""}`);
  console.log("  ", summary(cs));
  const ok = cs.status === "CREATE_COMPLETE" && expectOk(cs.changes);
  console.log(ok ? "OK: only the expected changes." : "NOT OK: refusing to execute.");
  if (!ok || !execute) process.exit(ok ? 0 : 1);
  aws("cloudformation", "execute-change-set", "--stack-name", target, "--change-set-name", cs.name);
  for (;;) {
    const s = aws("cloudformation", "describe-stacks", "--stack-name", target).Stacks[0].StackStatus;
    if (!s.endsWith("IN_PROGRESS")) {
      console.log("stack:", s);
      process.exit(s.endsWith("COMPLETE") && !s.includes("ROLLBACK") ? 0 : 1);
    }
    sleep(10);
  }
};
const moved = new Set(items.map((i) => i.from));

if (step === "retain") {
  const t = structuredClone(parent);
  for (const i of items) Object.assign(t.Resources[i.from], { DeletionPolicy: "Retain", UpdateReplacePolicy: "Retain" });
  const cs = changeSet(stack, upload("parent-retain.json", t), "UPDATE");
  // A policy-only change: CloudFormation lists the resources as Modify with no replacement (or
  // reports no changes at all). Nothing else may appear.
  run(stack, cs, (ch) => ch.every((c) => c.Action === "Modify" && c.Replacement === "False" && (moved.has(c.LogicalResourceId) || c.ResourceType === "AWS::CloudFormation::Stack")));
}
if (step === "detach") {
  for (const i of items) if (parent.Resources[i.from].DeletionPolicy !== "Retain") throw new Error(`${i.from} isn't Retain yet: run the retain step first`);
  const t = structuredClone(parent);
  for (const i of items) delete t.Resources[i.from];
  const left = JSON.stringify(t);
  const dangling = items.filter((i) => left.includes(`"${i.from}"`));
  if (dangling.length) throw new Error("parent still references moved resources");
  const cs = changeSet(stack, upload("parent-detach.json", t), "UPDATE");
  // Nested stack resources are listed as Modify (CloudFormation re-reads their templates; they
  // don't change).
  const removes = (ch) => ch.filter((c) => c.Action === "Remove");
  run(stack, cs, (ch) => removes(ch).length === items.length && removes(ch).every((c) => moved.has(c.LogicalResourceId)) && ch.every((c) => c.Action === "Remove" || (c.ResourceType === "AWS::CloudFormation::Stack" && c.Action === "Modify" && c.Replacement === "False")));
}
if (step === "import") {
  const t = structuredClone(nested);
  for (const i of items) t.Resources[i.to] = { ...finalNested.Resources[i.to], DeletionPolicy: "Retain", UpdateReplacePolicy: "Retain" };
  // Integrations first (routes point at them).
  const ordered = [...items].sort((a, b) => (a.type === b.type ? 0 : a.type.endsWith("Integration") ? -1 : 1));
  const toImport = ordered.map((i) => ({
    ResourceType: i.type,
    LogicalResourceId: i.to,
    ResourceIdentifier: i.type.endsWith("Integration") ? { ApiId: record.apiId, IntegrationId: i.physicalId } : { ApiId: record.apiId, RouteId: i.physicalId },
  }));
  const file = path.join(dir, "import.json");
  writeFileSync(file, JSON.stringify(toImport));
  const cs = changeSet(nestedArn, upload("nested-import.json", t), "IMPORT", ["--resources-to-import", `file://${file}`]);
  const expected = new Set(items.map((i) => i.to));
  run(nestedArn, cs, (ch) => ch.length === items.length && ch.every((c) => c.Action === "Import" && expected.has(c.LogicalResourceId)));
}

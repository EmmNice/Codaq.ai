#!/usr/bin/env node
/**
 * Snapshot and live probe of a stage's customer HTTP API (for the ApiRoutes migration).
 *
 *   node scripts/check-api-routes.mjs <stage: dev|prod|lab> snapshot <file>   save routes
 *   node scripts/check-api-routes.mjs <stage> compare <file>                   same routes? + probe
 *
 * Compare checks every route keeps its id, key, target integration and authorization, and that
 * each integration keeps its id and Lambda. The probe calls every route without signing in:
 * signed-in routes must answer 401 (API Gateway's authorizer), public routes must reach their
 * function (not 404, and not the 500 API Gateway returns when it may not invoke the Lambda).
 */
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";

const [stage, mode, file] = process.argv.slice(2);
if (!stage || !["snapshot", "compare"].includes(mode) || !file) {
  console.error("usage: check-api-routes.mjs <stage> snapshot|compare <file>");
  process.exit(2);
}
const region = process.env.AWS_REGION ?? "us-east-1";
const aws = (...a) => JSON.parse(execFileSync("aws", [...a, "--region", region, "--output", "json"], { encoding: "utf8", maxBuffer: 32 << 20 }));
const api = aws("apigatewayv2", "get-apis").Items.find((a) => a.Name === `codaq-${stage}-http`);
if (!api) throw new Error(`no codaq-${stage}-http API`);
const all = (cmd) => {
  const out = [];
  let token;
  do {
    const r = aws("apigatewayv2", cmd, "--api-id", api.ApiId, ...(token ? ["--next-token", token] : []));
    out.push(...r.Items);
    token = r.NextToken;
  } while (token);
  return out;
};
const snap = () => ({
  apiId: api.ApiId,
  endpoint: api.ApiEndpoint,
  routes: Object.fromEntries(all("get-routes").map((r) => [r.RouteKey, { id: r.RouteId, target: r.Target, auth: r.AuthorizationType, authorizerId: r.AuthorizerId ?? null }])),
  integrations: Object.fromEntries(all("get-integrations").map((i) => [i.IntegrationId, { uri: i.IntegrationUri, type: i.IntegrationType, payload: i.PayloadFormatVersion }])),
});

const now = snap();
if (mode === "snapshot") {
  writeFileSync(file, JSON.stringify(now, null, 2));
  console.log(`saved ${Object.keys(now.routes).length} routes, ${Object.keys(now.integrations).length} integrations of ${api.ApiId}`);
  process.exit(0);
}

const before = JSON.parse(readFileSync(file, "utf8"));
const problems = [];
if (before.apiId !== now.apiId || before.endpoint !== now.endpoint) problems.push(`API identity changed: ${before.apiId} → ${now.apiId}`);
for (const [key, r] of Object.entries(before.routes)) {
  const n = now.routes[key];
  if (!n) problems.push(`route missing: ${key}`);
  else if (JSON.stringify(n) !== JSON.stringify(r)) problems.push(`route changed: ${key} ${JSON.stringify(r)} → ${JSON.stringify(n)}`);
}
for (const key of Object.keys(now.routes)) if (!before.routes[key]) problems.push(`new route: ${key}`);
for (const [id, i] of Object.entries(before.integrations)) {
  const n = now.integrations[id];
  if (!n) problems.push(`integration missing: ${id}`);
  else if (JSON.stringify(n) !== JSON.stringify(i)) problems.push(`integration changed: ${id}`);
}
console.log(`identity: ${Object.keys(now.routes).length} routes, ${Object.keys(now.integrations).length} integrations; ${problems.length ? problems.length + " problem(s)" : "all unchanged"}`);

// Live probe. Path parameters get harmless placeholder values; bodies are empty JSON objects, which
// every handler rejects as invalid before doing anything.
const fill = (p) => p.replace(/\{[^}]+\+\}/g, "probe/x").replace(/\{[^}]+\}/g, "probe-0000");
let probed = 0;
const results = await Promise.all(
  Object.entries(now.routes)
    .filter(([key]) => key !== "$default")
    .map(async ([key, r]) => {
      const [method, path] = key.split(" ");
      const res = await fetch(now.endpoint + fill(path), { method, headers: { "content-type": "application/json" }, body: method === "GET" || method === "DELETE" ? undefined : "{}" }).catch((e) => ({ status: 0, text: async () => String(e) }));
      probed++;
      const status = res.status;
      const body = (await res.text()).slice(0, 120);
      const authed = r.auth === "JWT";
      const bad = authed ? status !== 401 : status === 404 || status === 0 || (status >= 500 && /Internal Server Error/.test(body));
      return { key, status, body, bad, authed };
    }),
);
for (const r of results.filter((x) => x.bad)) problems.push(`probe ${r.key}: ${r.status} ${r.body}`);
const pub = results.filter((r) => !r.authed);
console.log(`probe: ${probed} routes (${results.length - pub.length} signed-in → 401, ${pub.length} public reached: ${pub.map((r) => `${r.status}`).join(",")})`);
for (const p of problems) console.log("  ✗", p);
console.log(problems.length ? "FAILED" : "PASSED");
process.exit(problems.length ? 1 : 0);

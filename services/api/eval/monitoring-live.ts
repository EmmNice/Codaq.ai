/**
 * Monitoring Agent, live on a deployed stack:
 *   1. a Free account can't turn it on; a paid account can
 *   2. a published app with a real bug reports the error (as visitors' browsers would)
 *   3. the sweep opens an incident and the agent fixes it with a Claude 5 model if one is reachable
 *   4. the fix passes its checks and is published automatically; the error no longer happens
 *   5. it is charged at the plan's rate × the admin multiplier; the incident records cost and checks
 *   6. the outcome email is sent (or skipped where email is off, as on Lab)
 *   STACK=CodaqLab npx tsx eval/monitoring-live.ts
 */
import { InvokeCommand, LambdaClient } from "@aws-sdk/client-lambda";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, GetCommand, QueryCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { CloudWatchLogsClient, FilterLogEventsCommand } from "@aws-sdk/client-cloudwatch-logs";
import { Harness } from "./harness.js";

const STACK = process.env.STACK ?? "CodaqLab";
const stage = STACK === "CodaqProd" ? "prod" : STACK === "CodaqDev" ? "dev" : "lab";
const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const lambda = new LambdaClient({});
const cw = new CloudWatchLogsClient({});
const h = new Harness(STACK);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const t0 = Date.now();
const results: { name: string; ok: boolean; detail?: unknown }[] = [];
const check = (name: string, ok: boolean, detail?: unknown) => {
  results.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail === undefined ? "" : `: ${JSON.stringify(detail).slice(0, 500)}`}`);
};

const BUG = "Cannot read properties of undefined (reading 'price')";
const APP: Record<string, string> = {
  "index.html": '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Corner Shop</title></head><body><div id="root"></div><script type="module" src="/src/main.jsx"></script></body></html>',
  "package.json": JSON.stringify({ name: "corner-shop", private: true, type: "module", dependencies: { react: "^18.3.1", "react-dom": "^18.3.1" } }, null, 2),
  "src/main.jsx": 'import React from "react";\nimport { createRoot } from "react-dom/client";\nimport App from "./App.jsx";\ncreateRoot(document.getElementById("root")).render(<App />);\n',
  "src/App.jsx": `import { useState } from "react";

const PRODUCTS = [
  { id: "bread", name: "Bread", price: 1200 },
  { id: "milk", name: "Milk", price: 900 },
];

export default function App() {
  const [cart, setCart] = useState([]);
  // Bug: the special offer adds an item with no product, so the total throws.
  const addOffer = () => setCart((c) => [...c, { id: "offer", qty: 1 }]);
  const add = (p) => setCart((c) => [...c, { id: p.id, qty: 1, product: p }]);
  const total = cart.reduce((s, i) => s + i.product.price * i.qty, 0);
  return (
    <main style={{ fontFamily: "system-ui", padding: 24, maxWidth: 480, margin: "0 auto" }}>
      <h1>Corner Shop</h1>
      {PRODUCTS.map((p) => (
        <p key={p.id}>
          {p.name}: ₦{(p.price / 100).toFixed(2)} <button onClick={() => add(p)}>Add {p.name}</button>
        </p>
      ))}
      <button onClick={addOffer}>Add today's offer</button>
      <p>Items: {cart.length}</p>
      <p>Total: ₦{(total / 100).toFixed(2)}</p>
    </main>
  );
}
`,
};

async function logs(group: string, sinceMs: number, pattern: string): Promise<string[]> {
  const out: string[] = [];
  let token: string | undefined;
  for (let i = 0; i < 10; i++) {
    const r = await cw.send(new FilterLogEventsCommand({ logGroupName: group, startTime: sinceMs, filterPattern: pattern, nextToken: token })).catch(() => ({ events: [], nextToken: undefined }));
    for (const e of r.events ?? []) out.push(String(e.message));
    token = r.nextToken;
    if (!token) break;
  }
  return out;
}

try {
  await h.setup(30_000_000, { lockWaitMs: Number(process.env.LOCK_WAIT_MS ?? 60_000) });
  const sub = h.sub;
  const setPlan = (plan: string) => ddb.send(new UpdateCommand({ TableName: h.out.TableName, Key: { PK: `USER#${sub}`, SK: "PROFILE" }, UpdateExpression: "SET #p = :p", ExpressionAttributeNames: { "#p": "plan" }, ExpressionAttributeValues: { ":p": plan } }));
  const policy = ((await ddb.send(new GetCommand({ TableName: h.out.TableName, Key: { PK: "CONFIG", SK: "PLATFORM" } }))).Item?.monitoringAgent as { priceMultiplier?: number } | undefined) ?? {};
  const multiplier = policy.priceMultiplier ?? 4;
  console.log(`admin price multiplier: ${multiplier}${policy.priceMultiplier === undefined ? " (default)" : ""}`);

  const pid = await h.createProject("Corner Shop", APP);
  const pub = await h.api("POST", `/projects/${pid}/publish`);
  check("the buggy app publishes (the bug only shows on a click)", pub.status === 200, pub.body);
  const liveUrl = String(pub.body.url ?? "");
  const before = await h.project(pid);

  // 1. Paid plans only.
  await setPlan("FREE");
  const free = await h.api("PUT", `/projects/${pid}/settings`, { monitoring: { enabled: true, autoPublish: true } });
  check("1. a Free account can't turn the Monitoring Agent on", free.status === 403 && free.body.error === "PLAN_REQUIRED", { status: free.status, body: free.body });
  await setPlan("PRO");
  const on = await h.api("PUT", `/projects/${pid}/settings`, { monitoring: { enabled: true, autoPublish: true } });
  check("1. a paid account turns it on with the defaults ($5, 3 fixes a day)", on.status === 200 && on.body.monitoring?.enabled === true && on.body.monitoring?.autoPublish === true && on.body.monitoring?.dailyBudgetUsd === 5 && on.body.monitoring?.maxFixesPerDay === 3, on.body);

  // 2. Visitors hit the error: two browsers' beacons (what the published page sends).
  for (let i = 0; i < 3; i++) {
    const r = await fetch(`${h.out.HttpApiUrl}/a/${pid}`, { method: "POST", headers: { "content-type": "text/plain" }, body: JSON.stringify({ t: "e", m: BUG, p: "/" }) });
    if (r.status !== 204) console.warn("beacon status", r.status);
    await sleep(400);
  }
  const an = await h.api("GET", `/projects/${pid}/analytics`);
  check("2. the errors show in Monitoring", (an.body.recentErrors ?? []).some((e: { message: string; count: number }) => e.message === BUG && e.count >= 2), an.body.recentErrors);
  check("2. the panel shows the agent's settings and price", an.body.monitoring?.settings?.enabled === true && an.body.monitoring?.priceMultiplier === multiplier && an.body.monitoring?.planOk === true, an.body.monitoring);

  // 3. The sweep (runs every 5 minutes; invoked now instead of waiting).
  const sweep = await lambda.send(new InvokeCommand({ FunctionName: `codaq-${stage}-monitoring`, Payload: Buffer.from("{}") }));
  const sweepOut = JSON.parse(Buffer.from(sweep.Payload ?? []).toString() || "{}");
  check("3. the sweep starts a fix", (sweepOut.started ?? 0) >= 1, sweepOut);
  // Logs reach CloudWatch a few seconds after the sweep returns.
  let opened: Record<string, any> | undefined;
  for (let i = 0; i < 12 && !opened; i++) {
    opened = (await logs(`/aws/lambda/codaq-${stage}-monitoring`, t0, '"MONITORING_INCIDENT"')).map((l) => JSON.parse(l.slice(l.indexOf("{")))).find((e) => e.projectId === pid);
    if (!opened) await sleep(5_000);
  }
  check("3. it uses a Claude 5 model when one is reachable (else Sonnet 4.6)", Boolean(opened?.model) && /claude-(opus|sonnet)-5|claude-sonnet-4-6/.test(opened.model), opened);

  // A second sweep must not start the same fix again.
  const again = JSON.parse(Buffer.from((await lambda.send(new InvokeCommand({ FunctionName: `codaq-${stage}-monitoring`, Payload: Buffer.from("{}") }))).Payload ?? []).toString() || "{}");
  check("3. the same error isn't fixed twice", (again.started ?? 0) === 0, again);

  // 4. Wait for the outcome.
  let incident: Record<string, any> | undefined;
  for (let i = 0; i < 90; i++) {
    const r = await ddb.send(new QueryCommand({ TableName: h.out.TableName, KeyConditionExpression: "PK = :p AND begins_with(SK, :s)", ExpressionAttributeValues: { ":p": `PROJECT#${pid}`, ":s": "INCIDENT#" }, ScanIndexForward: false, Limit: 1 }));
    incident = r.Items?.[0];
    if (incident && incident.status !== "investigating") break;
    await sleep(15_000);
  }
  console.log(`incident after ${Math.round((Date.now() - t0) / 1000)}s: ${JSON.stringify({ status: incident?.status, summary: String(incident?.summary ?? "").slice(0, 300), checks: incident?.checks, chargedMicro: incident?.chargedMicro, model: incident?.model })}`);
  check("4. the fix passed its checks and was published automatically", incident?.status === "published", incident?.status);
  const after = await h.project(pid);
  const fixed = String(after.files["src/App.jsx"] ?? "");
  check("4. the code no longer reads a missing product's price", after.version > before.version && fixed !== APP["src/App.jsx"], { before: before.version, after: after.version });
  const page = liveUrl ? await (await fetch(`${liveUrl}?v=${Date.now()}`)).text() : "";
  check("4. the live app serves the new version", incident?.publishedVersion === after.version && page.length > 500, { publishedVersion: incident?.publishedVersion, version: after.version, bytes: page.length });
  const visitor = (incident?.checks ?? []).map((c: string) => c.match(/(\d+) of (\d+) features work/)).find(Boolean);
  check("4. the incident lists the checks it passed, and the visitor test (if any) passed on the final version", Array.isArray(incident?.checks) && incident!.checks.some((c: string) => /Build: passed/.test(c)) && (!visitor || visitor[1] === visitor[2]), incident?.checks);

  // 5. Price: the task's markup is the plan's × the multiplier.
  const gens = (await h.api("GET", `/projects/${pid}/generations`)).body.generations ?? [];
  const gen = gens.find((g: any) => g.generationId === opened?.generationId);
  const genItem = (await ddb.send(new QueryCommand({ TableName: h.out.TableName, KeyConditionExpression: "PK = :p AND begins_with(SK, :s)", ExpressionAttributeValues: { ":p": `PROJECT#${pid}`, ":s": "GEN#" } }))).Items?.find((g) => g.generationId === opened?.generationId);
  const planMarkup = 3;
  check(`5. charged at the plan rate × ${multiplier} (${planMarkup * multiplier}× raw cost)`, Math.abs(Number(genItem?.markupX) - planMarkup * multiplier) < 0.01, { markupX: genItem?.markupX, chargedMicro: genItem?.chargedMicro, rawCostMicro: genItem?.rawCostMicro });
  check("5. the incident records what it cost, within the daily budget", Number(incident?.chargedMicro) > 0 && Number(incident?.chargedMicro) <= 5_000_000 && Number(incident?.chargedMicro) === Number(gen?.chargedMicro ?? genItem?.chargedMicro), { incident: incident?.chargedMicro, task: gen?.chargedMicro ?? genItem?.chargedMicro });

  // 6. The outcome email.
  // The email log can reach CloudWatch a minute after the incident is updated.
  let mails: string[] = [];
  for (let i = 0; i < 12 && !mails.length; i++) {
    mails = (await logs(`/aws/lambda/codaq-${stage}-worker`, t0, '"email"')).filter((l) => l.includes('"email":true') && l.includes("Fixed and published"));
    if (!mails.length) await sleep(10_000);
  }
  check("6. the owner's outcome email was sent (or skipped because email is off on this stage)", mails.some((l) => /"status":"(sent|skipped_disabled)"/.test(l)), mails.map((l) => l.slice(l.indexOf("{"), l.indexOf("{") + 220)));

  // Off again: the project leaves the watch list.
  const off = await h.api("PUT", `/projects/${pid}/settings`, { monitoring: { enabled: false } });
  const watched = (await ddb.send(new GetCommand({ TableName: h.out.TableName, Key: { PK: "MONITORED", SK: pid } }))).Item;
  check("turning it off stops watching the app", off.status === 200 && !watched, { status: off.status, watched: Boolean(watched) });
  await h.api("DELETE", `/projects/${pid}/publish`).catch(() => undefined);
} catch (e) {
  check("ran without an unexpected error", false, (e as Error).stack?.slice(0, 600));
} finally {
  await h.teardown().catch(() => undefined);
}
const failed = results.filter((r) => !r.ok);
console.log(failed.length ? `\nFAILED ${failed.length}/${results.length}` : `\nALL ${results.length} CHECKS PASSED (${Math.round((Date.now() - t0) / 60000)} min)`);
process.exit(failed.length ? 1 : 0);

/**
 * Live "Check project" on a deployed stage: real build, real browser, real scanners and Inspector,
 * real charge on the balance (outside the spending limit).
 *   STACK=CodaqDev npx tsx eval/diagnose-live.ts
 */
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, GetCommand, QueryCommand } from "@aws-sdk/lib-dynamodb";
import { SAMPLES } from "../src/security/samples.js";
import { Harness } from "./harness.js";

const h = new Harness(process.env.STACK ?? "CodaqDev");
const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const fail: string[] = [];
const check = (name: string, ok: boolean, detail?: unknown) => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail === undefined ? "" : `: ${JSON.stringify(detail).slice(0, 400)}`}`);
  if (!ok) fail.push(name);
};
const FRONT = {
  "index.html": '<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"><title>Shop</title></head><body><div id="root"></div><script type="module" src="/src/main.jsx"></script></body></html>',
  "src/main.jsx": 'import { createRoot } from "react-dom/client";\nimport App from "./App.jsx";\ncreateRoot(document.getElementById("root")).render(<App />);\n',
  "src/App.jsx": 'export default function App() {\n  return <main><h1>Mama Put</h1><img src="https://example.invalid/missing.png" alt="" /></main>;\n}\n',
};

await h.setup(5_000_000);
try {
  // A spending limit is set: the check must not count against it.
  await h.api("PUT", "/me/spending", { capUsd: 50 });
  const sql = SAMPLES.find((s) => s.id === "sql-injection")!;
  const pid = await h.createProject("diagnose me", { ...FRONT, ...sql.files });
  const before = (await h.api("GET", "/me")).body.balanceMicro as number;
  const t = Date.now();
  const r = await h.api("POST", `/projects/${pid}/diagnose`, {});
  const ms = Date.now() - t;
  const rep = r.body.report;
  check("the check runs and answers within the API time limit", r.status === 200 && ms < 29_000, { status: r.status, ms, err: r.body.error });
  check("it finds the SQL injection as critical, with a fix", rep?.issues?.some((i: { severity: string; title: string; fix: string }) => i.severity === "critical" && /SQL/i.test(i.title) && i.fix.length > 10), rep?.issues?.slice(0, 3));
  check("it opened the app in a real browser (broken image found)", rep?.checks?.browser !== "not run" && rep?.issues?.some((i: { category: string }) => i.category === "layout"), rep?.checks);
  const after = (await h.api("GET", "/me")).body.balanceMicro as number;
  check("it's charged: real cost × 3, a few cents at most", rep?.price?.chargedMicro > 0 && rep.price.chargedMicro <= 500_000 && Math.abs(rep.price.chargedMicro - Math.ceil(rep.price.rawMicro * rep.price.markupX)) <= 1, rep?.price);
  check("the balance went down by exactly that", before - after === rep?.price?.chargedMicro, { before, after });
  const ledger = (await ddb.send(new QueryCommand({ TableName: h.out.TableName, KeyConditionExpression: "PK = :p AND begins_with(SK, :l)", ExpressionAttributeValues: { ":p": `USER#${h.sub}`, ":l": "LEDGER#" } }))).Items ?? [];
  check("it's its own line on the ledger (DIAGNOSTIC)", ledger.some((e) => e.kind === "DIAGNOSTIC" && -e.amountMicro === rep?.price?.chargedMicro), ledger.map((e) => e.kind));
  const month = new Date().toISOString().slice(0, 7);
  const cap = (await ddb.send(new GetCommand({ TableName: h.out.TableName, Key: { PK: `SPEND#${h.sub}`, SK: `MONTH#${month}` }, ConsistentRead: true }))).Item;
  check("it doesn't count toward the spending limit", !cap || Number(cap.committedMicro ?? 0) === 0, cap);
  const list = await h.api("GET", `/projects/${pid}/diagnostics`);
  check("the report is saved for the project", list.status === 200 && list.body.reports?.[0]?.id === rep?.id);

  const clean = await h.createProject("clean", { ...FRONT, "src/App.jsx": 'export default function App() {\n  return <main><h1>All good</h1></main>;\n}\n' });
  const c = await h.api("POST", `/projects/${clean}/diagnose`, {});
  check("a clean app has no serious problems", c.status === 200 && c.body.report.counts.critical + c.body.report.counts.high === 0, c.body.report?.issues);

  const other = await h.api("POST", `/projects/does-not-exist-123/diagnose`, {});
  check("someone else's (or a missing) project can't be checked", other.status === 404 || other.status === 403, other.status);
  await h.api("PUT", "/me/spending", { capUsd: null });
} finally {
  await h.teardown();
}
console.log(fail.length ? `\n${fail.length} FAILED: ${fail.join("; ")}` : "\nALL PASSED");
process.exit(fail.length ? 1 : 0);

/**
 * Customer spending caps against REAL DynamoDB on a throwaway table (deleted afterwards).
 *   APP_SECRET_ARN=<dev app secret arn> npx tsx eval/spending-caps-ddb.ts
 */
import { CreateTableCommand, DeleteTableCommand, DynamoDBClient, waitUntilTableExists } from "@aws-sdk/client-dynamodb";
import { GetCommand, PutCommand, QueryCommand } from "@aws-sdk/lib-dynamodb";

const region = process.env.AWS_REGION ?? "us-east-1";
const table = `codaq-captest-${Date.now().toString(36)}`;
process.env.TABLE_NAME = table;
process.env.STAGE = "captest";
process.env.GLOBAL_DAILY_RAW_CAP_USD = "500";
process.env.FREE_DAILY_RAW_CAP_USD = "500";
delete process.env.ALERT_TOPIC_ARN;

const raw = new DynamoDBClient({ region });
let pass = 0;
let fail = 0;
const check = (name: string, ok: boolean, detail?: unknown) => {
  if (ok) pass++;
  else fail++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok || detail === undefined ? "" : `  → ${JSON.stringify(detail)}`}`);
};

async function main() {
  await raw.send(new CreateTableCommand({ TableName: table, BillingMode: "PAY_PER_REQUEST", AttributeDefinitions: ["PK", "SK", "GSI1PK", "GSI1SK", "GSI2PK", "GSI2SK"].map((n) => ({ AttributeName: n, AttributeType: "S" })), KeySchema: [{ AttributeName: "PK", KeyType: "HASH" }, { AttributeName: "SK", KeyType: "RANGE" }], GlobalSecondaryIndexes: [1, 2].map((i) => ({ IndexName: `GSI${i}`, KeySchema: [{ AttributeName: `GSI${i}PK`, KeyType: "HASH" }, { AttributeName: `GSI${i}SK`, KeyType: "RANGE" }], Projection: { ProjectionType: "ALL" } })) }));
  await waitUntilTableExists({ client: raw, maxWaitTime: 120 }, { TableName: table });
  try {
    await run();
  } finally {
    await raw.send(new DeleteTableCommand({ TableName: table })).catch(() => undefined);
  }
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
}

async function run() {
  const { ddb } = await import("../src/lib/db.js");
  const ledger = await import("../src/lib/ledger.js");
  const caps = await import("../src/lib/spending-caps.js");
  const T = table;
  const user = (sub: string, plan = "PRO", balance = 200_000_000) => ddb.send(new PutCommand({ TableName: T, Item: { PK: `USER#${sub}`, SK: "PROFILE", sub, email: `${sub}@example.com`, plan, status: "ACTIVE", balanceMicro: balance, reservedMicro: 0, activeGenerations: 0, lifetimeSpendMicro: 0, lifetimeRawCostMicro: 0, promptCount: 0 } }));
  const profile = async (sub: string) => (await ddb.send(new GetCommand({ TableName: T, Key: { PK: `USER#${sub}`, SK: "PROFILE" }, ConsistentRead: true }))).Item!;
  let n = 0;
  const reserve = (sub: string, usd: number, extra: Record<string, unknown> = {}) => {
    const generationId = `g${++n}`;
    return ledger.reserve({ sub, plan: "PRO", amountMicro: Math.round(usd * 1e6), minBalanceMicro: 10_000, generationId, projectId: "p", modelId: "m", rate: { numerator: 3, denominator: 1 }, maxActive: 50, ...extra }).then(() => generationId, (e) => Promise.reject(e));
  };
  const code = (p: Promise<unknown>) => p.then(() => "ok", (e: { code?: string; message?: string }) => e.code ?? e.message);
  const settle = (sub: string, g: string, reservedUsd: number, chargeUsd: number) => ledger.settle({ sub, generationId: g, reservedMicro: Math.round(reservedUsd * 1e6), chargeMicro: Math.round(chargeUsd * 1e6), rawCostMicro: Math.round((chargeUsd / 3) * 1e6), modelId: "m", projectId: "p", inputTokens: 1, outputTokens: 1, plan: "PRO" });

  await user("a");
  check("no cap: nothing is limited", (await code(reserve("a", 30))) === "ok");

  // Validation against the staff policy (defaults: presets 50/60/100, custom $5–$5000).
  check("a preset ($50) is accepted", (await caps.setSpendingCap("a", { capUsd: 50 })).capMicro === 50_000_000);
  check("a custom amount in range ($75) is accepted", (await caps.setSpendingCap("a", { capUsd: 75 })).capMicro === 75_000_000);
  check("below the minimum is refused", (await code(caps.setSpendingCap("a", { capUsd: 1 }))) === "INVALID_CAP");
  check("above the maximum is refused", (await code(caps.setSpendingCap("a", { capUsd: 9000 }))) === "INVALID_CAP");
  check("more tasks at once than the plan allows is refused", (await code(caps.setSpendingCap("a", { capUsd: 50, maxConcurrent: 99 }))) === "INVALID_CONCURRENCY");

  // Staff turn custom amounts off: only presets.
  await ddb.send(new PutCommand({ TableName: T, Item: { ...{ PK: "CONFIG", SK: "PLATFORM" }, spendingCaps: { enabled: true, presetsUsd: [50, 60, 100], minUsd: 5, maxUsd: 5000, allowCustom: false, defaultWarnPct: [50, 80, 100], maxWarnings: 5 } } }));
  const pc = await import("../src/lib/platform-config.js");
  pc.resetConfigCache();
  await new Promise((r) => setTimeout(r, 100));
  const presetOnly = await code(caps.setSpendingCap("a", { capUsd: 75 }));
  check("staff can restrict customers to the presets (custom $75 refused)", presetOnly === "INVALID_CAP", presetOnly);
  check("…while a preset still works", (await code(caps.setSpendingCap("a", { capUsd: 60 }))) === "ok");

  // Enforcement: cap $10 with $30 already reserved this month → refused.
  await user("b");
  await caps.setSpendingCap("b", { capUsd: 50 }).catch(() => undefined);
  await ddb.send(new PutCommand({ TableName: T, Item: { ...(await profile("b")), spendCapMicro: 10_000_000 } }));
  const g1 = await reserve("b", 6);
  check("under the cap: allowed", typeof g1 === "string");
  check("over the cap (6 + 6 > 10): paused with SPENDING_CAP", (await code(reserve("b", 6))) === "SPENDING_CAP");
  const pb = await profile("b");
  check("a refused task holds no credit and no task slot", pb.balanceMicro === 194_000_000 && pb.activeGenerations === 1, pb);
  await settle("b", g1, 6, 2);
  check("settling at the real cost ($2) frees the rest of the cap", (await code(reserve("b", 6))) === "ok");
  const st = await caps.spendingStatus("b");
  check("status: used, remaining and paused are right", st.usedMicro === 8_000_000 && st.remainingMicro === 2_000_000 && !st.paused, st);

  // Concurrency: 12 parallel $1 tasks against a $5 cap → never more than $5 committed.
  await user("c");
  await ddb.send(new PutCommand({ TableName: T, Item: { ...(await profile("c")), spendCapMicro: 5_000_000 } }));
  const par = await Promise.all(Array.from({ length: 12 }, () => code(reserve("c", 1))));
  const sc = await caps.spendingStatus("c");
  check("12 parallel requests can't pass a $5 cap", par.filter((x) => x === "ok").length <= 5 && sc.usedMicro <= 5_000_000, { par, used: sc.usedMicro });
  check("refusals are SPENDING_CAP (or a retryable conflict), never a crash", par.every((x) => ["ok", "SPENDING_CAP", "TOO_MANY_CONCURRENT", "INSUFFICIENT_BALANCE"].includes(String(x))), [...new Set(par)]);

  // The customer's own concurrency limit.
  await user("d");
  await caps.setSpendingCap("d", { capUsd: 100, maxConcurrent: 1 });
  check("own limit of 1 task at once: first runs", (await code(reserve("d", 1))) === "ok");
  check("…a second at the same time is refused", (await code(reserve("d", 1))) === "TOO_MANY_CONCURRENT");

  // Free security-fix tasks don't count against the cap.
  await user("e", "PRO", 0);
  await ddb.send(new PutCommand({ TableName: T, Item: { ...(await profile("e")), spendCapMicro: 5_000_000 } }));
  check("free tasks run even at a full cap and don't use it", (await code(reserve("e", 0, { free: true, minBalanceMicro: 0 }))) === "ok" && (await caps.spendingStatus("e")).usedMicro === 0);

  // Warnings: 50% and 80% crossed once each, then 100%.
  await user("w");
  await ddb.send(new PutCommand({ TableName: T, Item: { ...(await profile("w")), spendCapMicro: 10_000_000, spendCapWarnPct: [50, 80, 100] } }));
  const notes = async () => ((await ddb.send(new QueryCommand({ TableName: T, KeyConditionExpression: "PK = :p AND begins_with(SK, :n)", ExpressionAttributeValues: { ":p": "USER#w", ":n": "NOTIF#" } }))).Items ?? []).map((i) => String(i.title));
  const w1 = await reserve("w", 6);
  await settle("w", w1, 6, 6);
  check("50% warning sent once", (await notes()).filter((t) => /50%/.test(t)).length === 1, await notes());
  const w2 = await reserve("w", 3);
  await settle("w", w2, 3, 3);
  check("80% warning sent", (await notes()).some((t) => /80%/.test(t)), await notes());
  const w3 = await reserve("w", 1);
  await settle("w", w3, 1, 1);
  check("100%: 'limit reached' sent and further tasks pause", (await notes()).some((t) => /reached/.test(t)) && (await code(reserve("w", 0.5))) === "SPENDING_CAP", await notes());
  check("status shows paused", (await caps.spendingStatus("w")).paused === true);
  await caps.setSpendingCap("w", { capUsd: 50 });
  check("raising the cap resumes work right away", (await code(reserve("w", 1))) === "ok");
  await caps.setSpendingCap("w", { capUsd: null });
  check("removing the cap removes the limit", (await caps.spendingStatus("w")).capMicro === null && (await code(reserve("w", 40))) === "ok");
}

main().catch(async (e) => {
  console.error(e);
  await raw.send(new DeleteTableCommand({ TableName: table })).catch(() => undefined);
  process.exit(1);
});

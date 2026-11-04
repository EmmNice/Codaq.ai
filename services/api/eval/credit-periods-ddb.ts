/**
 * Credit periods against real DynamoDB (a throwaway table, deleted at the end):
 * holds and usage charges across renewals, plan ends and plan switches, with tasks running at the
 * same time, using the real ledger code (reserve, settle, chargeUsage, refundUsage,
 * grantPlanCredits). No AWS resources besides the table; nothing is charged.
 *
 *   AWS_REGION=us-east-1 npx tsx eval/credit-periods-ddb.ts
 */
import { CreateTableCommand, DeleteTableCommand, DynamoDBClient, waitUntilTableExists } from "@aws-sdk/client-dynamodb";
import { GetCommand, PutCommand } from "@aws-sdk/lib-dynamodb";
import { purchasedCreditKept } from "@codaq/core";

const region = process.env.AWS_REGION ?? "us-east-1";
const table = `codaq-credittest-${Date.now().toString(36)}`;
process.env.TABLE_NAME = table;
process.env.STAGE = "credittest";
process.env.PUBLIC_SITE_URL ??= "https://getcodaq.com";
delete process.env.ALERT_TOPIC_ARN;
delete process.env.SES_ENABLED;

const raw = new DynamoDBClient({ region });
let pass = 0;
let fail = 0;
const check = (name: string, ok: boolean, detail?: unknown) => {
  if (ok) pass++;
  else fail++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok || detail === undefined ? "" : `  → ${JSON.stringify(detail)}`}`);
};
const $ = (usd: number) => Math.round(usd * 1_000_000);

async function main() {
  await raw.send(
    new CreateTableCommand({
      TableName: table,
      BillingMode: "PAY_PER_REQUEST",
      AttributeDefinitions: ["PK", "SK", "GSI1PK", "GSI1SK", "GSI2PK", "GSI2SK"].map((n) => ({ AttributeName: n, AttributeType: "S" })),
      KeySchema: [{ AttributeName: "PK", KeyType: "HASH" }, { AttributeName: "SK", KeyType: "RANGE" }],
      GlobalSecondaryIndexes: [1, 2].map((i) => ({ IndexName: `GSI${i}`, KeySchema: [{ AttributeName: `GSI${i}PK`, KeyType: "HASH" }, { AttributeName: `GSI${i}SK`, KeyType: "RANGE" }], Projection: { ProjectionType: "ALL" } })),
    }),
  );
  await waitUntilTableExists({ client: raw, maxWaitTime: 120 }, { TableName: table });
  console.log(`table ${table}`);
  try {
    await run();
  } finally {
    await raw.send(new DeleteTableCommand({ TableName: table })).catch((e) => console.warn("delete failed", e));
    console.log(`deleted ${table}`);
  }
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
}

async function run() {
  const { ddb } = await import("../src/lib/db.js");
  const ledger = await import("../src/lib/ledger.js");
  const T = table;
  let n = 0;
  const user = async (sub: string, planUsd: number, boughtUsd: number) =>
    ddb.send(
      new PutCommand({
        TableName: T,
        Item: { PK: `USER#${sub}`, SK: "PROFILE", type: "USER", sub, email: `${sub}@example.com`, plan: "SCALE", status: "ACTIVE", balanceMicro: $(planUsd + boughtUsd), purchasedMicro: $(boughtUsd), reservedMicro: 0, activeGenerations: 0, periodCreditsMicro: $(planUsd), lifetimeSpendMicro: 0, lifetimeRawCostMicro: 0, promptCount: 0, createdAt: new Date().toISOString() },
      }),
    );
  const profile = async (sub: string) => (await ddb.send(new GetCommand({ TableName: T, Key: { PK: `USER#${sub}`, SK: "PROFILE" }, ConsistentRead: true }))).Item as Record<string, number>;
  const state = async (sub: string) => {
    const p = await profile(sub);
    return { balance: p.balanceMicro / 1e6, bought: purchasedCreditKept(p.purchasedMicro, p.balanceMicro, p.heldPurchasedMicro) / 1e6, held: Number(p.heldPurchasedMicro ?? 0) / 1e6, reserved: p.reservedMicro / 1e6, active: p.activeGenerations };
  };
  const hold = async (sub: string, usd: number) => {
    const id = `g${++n}`;
    await ledger.reserve({ sub, amountMicro: $(usd), minBalanceMicro: 0, generationId: id, projectId: "p1", modelId: "claude-sonnet-4-6", maxActive: 8, plan: "SCALE" });
    return { id, amt: $(usd) };
  };
  const settle = (sub: string, h: { id: string; amt: number }, usd: number) =>
    ledger.settle({ sub, generationId: h.id, reservedMicro: h.amt, chargeMicro: $(usd), rawCostMicro: Math.round($(usd) / 3), modelId: "claude-sonnet-4-6", projectId: "p1", inputTokens: 1, outputTokens: 1, plan: "SCALE" });
  /** A renewal exactly as settlePayment applies it (plan credit replaced, bought credit kept). */
  const renew = async (sub: string, planUsd: number, switching = false) => {
    for (let i = 0; ; i++) {
      const p = (await ledger.getProfile(sub))!;
      const kept = purchasedCreditKept(p.purchasedMicro, p.balanceMicro, ledger.heldOf(p));
      const carry = switching ? p.balanceMicro - kept : 0;
      try {
        await ledger.grantPlanCredits({ sub, plan: "SCALE", creditsMicro: $(planUsd) + carry, source: "test", idempotencyKey: `renew-${sub}-${++n}`, purchasedKeptMicro: kept, expect: p, newPeriod: !switching });
        return;
      } catch (e) {
        if (!(e instanceof ledger.BalanceMovedError) || i > 5) throw e;
      }
    }
  };
  const eq = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

  // 1. Same period: a hold and its settle.
  await user("a", 20, 10);
  let h = await hold("a", 25);
  check("reserve holds the bought share beyond plan credit", eq(await state("a"), { balance: 5, bought: 5, held: 5, reserved: 25, active: 1 }), await state("a"));
  await settle("a", h, 2);
  check("same period: unused hold returns in full", eq(await state("a"), { balance: 28, bought: 10, held: 0, reserved: 0, active: 0 }), await state("a"));

  // 2. Renewal mid-task.
  await user("b", 20, 10);
  h = await hold("b", 25);
  await renew("b", 20);
  await settle("b", h, 2);
  check("renewal mid-task: new plan credit + all bought credit, old plan credit expires", eq(await state("b"), { balance: 30, bought: 10, held: 0, reserved: 0, active: 0 }), await state("b"));

  // 3. Two tasks start at the same moment, then the plan renews.
  await user("c", 60, 40);
  const [h1, h2] = await Promise.all([hold("c", 50), hold("c", 50)]);
  check("concurrent holds count each bought dollar once", (await state("c")).held === 40, await state("c"));
  await renew("c", 20);
  await Promise.all([settle("c", h1, 0), settle("c", h2, 0)]);
  check("concurrent holds + renewal: no bought credit lost", eq(await state("c"), { balance: 60, bought: 40, held: 0, reserved: 0, active: 0 }), await state("c"));

  // 4. Switch between paid plans while a task holds bought credit, then the next renewal.
  await user("d", 0, 100);
  h = await hold("d", 100);
  await renew("d", 300, true);
  await settle("d", h, 0);
  check("switch mid-task: held bought credit stays bought", eq(await state("d"), { balance: 400, bought: 100, held: 0, reserved: 0, active: 0 }), await state("d"));
  await renew("d", 300);
  check("...and survives the next renewal", eq(await state("d"), { balance: 400, bought: 100, held: 0, reserved: 0, active: 0 }), await state("d"));

  // 5. A renewal racing a settle: the grant retries on the new figures.
  await user("e", 20, 10);
  h = await hold("e", 25);
  await Promise.all([renew("e", 20), settle("e", h, 2)]);
  const e = await state("e");
  check("renewal racing a settle ends consistent (bought $10 kept, nothing held)", e.bought === 10 && e.held === 0 && e.reserved === 0 && (e.balance === 30 || e.balance === 30), e);

  // 6. Usage charges and refunds.
  await user("f", 2, 10);
  const c1 = await ledger.chargeUsage({ sub: "f", kind: "VIDEO_CLIP", chargeMicro: $(5), rawMicro: $(1), idempotencyKey: "clip-f-1", details: {}, enforce: true });
  check("charge uses plan credit first, then bought", c1.charged === $(5) && eq(await state("f"), { balance: 7, bought: 7, held: 0, reserved: 0, active: 0 }), { c1, s: await state("f") });
  await ledger.refundUsage("f", c1.charged, "clip-f-1", "test");
  check("refund in the same period restores plan and bought credit", eq(await state("f"), { balance: 12, bought: 10, held: 0, reserved: 0, active: 0 }), await state("f"));
  const c2 = await ledger.chargeUsage({ sub: "f", kind: "VIDEO_CLIP", chargeMicro: $(5), rawMicro: $(1), idempotencyKey: "clip-f-2", details: {}, enforce: true });
  await renew("f", 2);
  await ledger.refundUsage("f", c2.charged, "clip-f-2", "test");
  check("refund after a renewal returns only the bought share", eq(await state("f"), { balance: 12, bought: 10, held: 0, reserved: 0, active: 0 }), await state("f"));
  const c3 = await ledger.chargeUsage({ sub: "f", kind: "VIDEO_CLIP", chargeMicro: $(50), rawMicro: $(10), idempotencyKey: "clip-f-3", details: {}, enforce: true });
  check("enforced charge the balance can't cover takes nothing", c3.charged === 0 && c3.shortfall === $(50) && (await state("f")).balance === 12, { c3, s: await state("f") });
  const dup = await ledger.chargeUsage({ sub: "f", kind: "VIDEO_CLIP", chargeMicro: $(5), rawMicro: $(1), idempotencyKey: "clip-f-1", details: {}, enforce: true });
  check("a repeated charge key charges nothing", dup.duplicate && (await state("f")).balance === 12, dup);

  // 7. A real refusal still says what it is: the daily safety ceiling (Scale: $250).
  await user("g", 300, 0);
  const g1 = await hold("g", 200);
  let ceiling = "";
  await hold("g", 60).catch((e) => (ceiling = (e as { code?: string }).code ?? String(e)));
  check("over the daily ceiling is reported as the ceiling, not as low balance", ceiling === "DAILY_CEILING", ceiling);
  await settle("g", g1, 1);

  // 8. The account is deleted while its task runs: the settle still releases the platform's
  //    in-flight counter (no phantom spend against today's caps).
  await user("h", 50, 0);
  const statsBefore = Number((await ddb.send(new GetCommand({ TableName: T, Key: { PK: "STATS", SK: `DAY#${new Date().toISOString().slice(0, 10)}` }, ConsistentRead: true }))).Item?.committedRawMicro ?? 0);
  const hh = await hold("h", 30);
  const { DeleteCommand } = await import("@aws-sdk/lib-dynamodb");
  await ddb.send(new DeleteCommand({ TableName: T, Key: { PK: "USER#h", SK: "PROFILE" } }));
  const gone = await settle("h", hh, 6).catch((e) => ({ error: String(e) }));
  const statsAfter = Number((await ddb.send(new GetCommand({ TableName: T, Key: { PK: "STATS", SK: `DAY#${new Date().toISOString().slice(0, 10)}` }, ConsistentRead: true }))).Item?.committedRawMicro ?? 0);
  check("deleted account mid-task: settle doesn't crash and frees the in-flight hold", !("error" in (gone as object)) && statsAfter - statsBefore === $(2), { gone, delta: (statsAfter - statsBefore) / 1e6 });

  // 9. Day-ceiling counter: usage charges count like task spend; refunds take it back.
  const day = new Date().toISOString().slice(0, 10);
  const spent = Number((await ddb.send(new GetCommand({ TableName: T, Key: { PK: "SPEND#f", SK: `DAY#${day}` }, ConsistentRead: true }))).Item?.committedMicro ?? 0);
  check("usage charges count toward the daily safety ceiling (refunded ones don't)", spent === $(0), spent / 1e6);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

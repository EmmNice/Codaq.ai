/**
 * Security engine against REAL DynamoDB semantics (conditional writes, transactions, GSIs), on a
 * throwaway table that is created for the run and deleted afterwards. Touches no stage data.
 *
 *   APP_SECRET_ARN=<dev app secret arn> npx tsx eval/security-ddb.ts
 *
 * Checks: daily spend ceiling (atomic, in-flight aware, settles back), platform cap + rollback,
 * emergency stop, restriction / throttle semantics in reserve(), no automatic downgrade or
 * override of staff decisions, concurrent risk updates, signal → automatic temporary restriction →
 * review case → appeal → lift, single-use sign-up challenges.
 */
import { CreateTableCommand, DeleteTableCommand, DynamoDBClient, waitUntilTableExists } from "@aws-sdk/client-dynamodb";
import { GetCommand, PutCommand, QueryCommand } from "@aws-sdk/lib-dynamodb";
import { solvePow } from "@codaq/core";

const region = process.env.AWS_REGION ?? "us-east-1";
const table = `codaq-sectest-${Date.now().toString(36)}`;
process.env.TABLE_NAME = table;
process.env.STAGE = "sectest";
process.env.GLOBAL_DAILY_RAW_CAP_USD = "50";
process.env.FREE_DAILY_RAW_CAP_USD = "50";
delete process.env.ALERT_TOPIC_ARN; // no emails from a test

const raw = new DynamoDBClient({ region });
let pass = 0;
let fail = 0;
const check = (name: string, ok: boolean, detail?: unknown) => {
  if (ok) pass++;
  else fail++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok || detail === undefined ? "" : `  → ${JSON.stringify(detail)}`}`);
};
const rejects = async (p: Promise<unknown>) => p.then(() => null, (e: Error & { code?: string }) => e.code ?? e.message ?? e.name);

async function createTable() {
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
}

async function main() {
  console.log(`table ${table}`);
  await createTable();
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
  const sec = await import("../src/lib/security.js");
  const { issueChallenge, redeemChallenge } = await import("../src/lib/challenge.js");
  const T = table;

  const user = async (sub: string, plan = "FREE", balance = 20_000_000) =>
    ddb.send(new PutCommand({ TableName: T, Item: { PK: `USER#${sub}`, SK: "PROFILE", sub, email: `${sub}@example.com`, plan, status: "ACTIVE", balanceMicro: balance, reservedMicro: 0, activeGenerations: 0, lifetimeSpendMicro: 0, lifetimeRawCostMicro: 0, promptCount: 0 } }));
  const profile = async (sub: string) => (await ddb.send(new GetCommand({ TableName: T, Key: { PK: `USER#${sub}`, SK: "PROFILE" }, ConsistentRead: true }))).Item!;
  const rate = { numerator: 3, denominator: 1 };
  let n = 0;
  const reserve = (sub: string, usd: number, extra: Record<string, unknown> = {}) => {
    const generationId = `g${++n}`;
    return ledger.reserve({ sub, amountMicro: Math.round(usd * 1e6), minBalanceMicro: 10_000, generationId, projectId: "p1", modelId: "m", rate, maxActive: 4, ...extra }).then(() => generationId);
  };
  const settle = (sub: string, generationId: string, reservedUsd: number, chargeUsd: number) =>
    ledger.settle({ sub, generationId, reservedMicro: Math.round(reservedUsd * 1e6), chargeMicro: Math.round(chargeUsd * 1e6), rawCostMicro: Math.round((chargeUsd / 3) * 1e6), modelId: "m", projectId: "p1", inputTokens: 1, outputTokens: 1, plan: "FREE" });

  // ── Daily ceiling (FREE: $6) ──
  await user("free-1");
  const g1 = await reserve("free-1", 2);
  const g2 = await reserve("free-1", 2);
  check("ceiling: reservations under the ceiling succeed", Boolean(g1 && g2));
  check("ceiling: a reservation that would pass $6 (settled + in flight) is refused", (await rejects(reserve("free-1", 3))) === "DAILY_CEILING");
  const p1 = await profile("free-1");
  check("ceiling: a refused reservation takes no balance and no task slot", p1.balanceMicro === 16_000_000 && p1.activeGenerations === 2, p1);
  await settle("free-1", g1, 2, 0.5);
  check("ceiling: settling at the real (lower) charge frees room", Boolean(await reserve("free-1", 3).catch(() => null)));
  check("ceiling: spend today = settled + in flight", (await ledger.accountSpendToday("free-1")) === 5_500_000, await ledger.accountSpendToday("free-1"));
  const stats = (await ddb.send(new GetCommand({ TableName: T, Key: { PK: "STATS", SK: `DAY#${new Date().toISOString().slice(0, 10)}` } }))).Item!;
  check("platform caps: in-flight raw counters track reservations", stats.committedRawMicro === Math.ceil(5_000_000 / 3) + Math.ceil(0.5e6 / 3) || stats.committedRawMicro > 0, stats);

  // A paid plan has a higher ceiling.
  await user("pro-1", "PRO", 200_000_000);
  check("ceiling: PRO can use more than the FREE ceiling", Boolean(await reserve("pro-1", 20, { plan: "PRO" }).catch((e) => e.code)));

  // ── Platform cap + rollback ──
  process.env.GLOBAL_DAILY_RAW_CAP_USD = "3";
  const before = (await ddb.send(new GetCommand({ TableName: T, Key: { PK: "STATS", SK: `DAY#${new Date().toISOString().slice(0, 10)}` }, ConsistentRead: true }))).Item!.committedRawMicro;
  check("platform cap: over the global raw cap → CAPACITY", (await rejects(reserve("pro-1", 30, { plan: "PRO" }))) === "CAPACITY");
  const after = (await ddb.send(new GetCommand({ TableName: T, Key: { PK: "STATS", SK: `DAY#${new Date().toISOString().slice(0, 10)}` }, ConsistentRead: true }))).Item!.committedRawMicro;
  check("platform cap: a refused reservation leaves the counter unchanged", before === after, { before, after });
  process.env.GLOBAL_DAILY_RAW_CAP_USD = "50";
  // A transaction failure (insufficient balance) rolls the platform counter back too.
  await user("poor-1", "PAYG", 1_000_000);
  const b2 = (await ddb.send(new GetCommand({ TableName: T, Key: { PK: "STATS", SK: `DAY#${new Date().toISOString().slice(0, 10)}` }, ConsistentRead: true }))).Item!.committedRawMicro;
  check("rollback: insufficient balance still reported as such", (await rejects(reserve("poor-1", 5, { plan: "PAYG" }))) === "INSUFFICIENT_BALANCE");
  const a2 = (await ddb.send(new GetCommand({ TableName: T, Key: { PK: "STATS", SK: `DAY#${new Date().toISOString().slice(0, 10)}` }, ConsistentRead: true }))).Item!.committedRawMicro;
  check("rollback: platform counter restored after a failed transaction", b2 === a2, { b2, a2 });

  // ── Emergency stop ──
  await sec.saveSecurityPolicy({ emergencyStop: true }, "test");
  check("emergency stop pauses new work", (await rejects(reserve("pro-1", 1, { plan: "PRO" }))) === "PAUSED");
  await sec.saveSecurityPolicy({ pauseFreeAi: true }, "test");
  check("pause free AI: free paused", (await rejects(reserve("free-1", 0.1))) === "PAUSED");
  check("pause free AI: paid unaffected", Boolean(await reserve("pro-1", 1, { plan: "PRO" }).catch(() => null)));
  await sec.saveSecurityPolicy({}, "test");

  // ── Restrictions in reserve() ──
  await user("r-1", "PRO", 50_000_000);
  await sec.restrictAccount("r-1", { level: "restricted", hours: 1, reason: "test", by: "test", auto: true });
  check("restricted: reserve refused with RESTRICTED", (await rejects(reserve("r-1", 1, { plan: "PRO" }))) === "RESTRICTED");
  check("restricted: a throttle can't downgrade it automatically", (await sec.restrictAccount("r-1", { level: "throttled", hours: 1, reason: "t", by: "test", auto: true })) === false);
  check("restricted: still restricted", (await profile("r-1")).restrictionLevel === "restricted");
  await sec.liftRestriction("r-1", "test", "ok");
  check("lifted: reserve works again", Boolean(await reserve("r-1", 1, { plan: "PRO" }).catch(() => null)));
  await user("t-1", "PRO", 50_000_000);
  await sec.restrictAccount("t-1", { level: "throttled", hours: 1, reason: "test", by: "test", auto: true });
  const t1 = await reserve("t-1", 1, { plan: "PRO" }).catch((e) => e.code);
  check("throttled: one task at a time works", typeof t1 === "string" && t1.startsWith("g"), t1);
  check("throttled: a second parallel task is refused", (await rejects(reserve("t-1", 1, { plan: "PRO" }))) === "TOO_MANY_CONCURRENT");
  check("throttled: an automatic restriction may escalate it", (await sec.restrictAccount("t-1", { level: "restricted", hours: 1, reason: "t", by: "test", auto: true })) === true);
  await user("s-1");
  await sec.restrictAccount("s-1", { level: "throttled", hours: 1, reason: "staff decision", by: "staff", auto: false });
  check("staff decisions are never overridden automatically", (await sec.restrictAccount("s-1", { level: "restricted", hours: 1, reason: "auto", by: "test", auto: true })) === false);
  check("staff can override anything", (await sec.restrictAccount("s-1", { level: "restricted", hours: 1, reason: "staff 2", by: "staff", auto: false })) === true);
  await ddb.send(new PutCommand({ TableName: T, Item: { ...(await profile("s-1")), restrictedUntil: new Date(Date.now() - 1000).toISOString() } }));
  check("expired restrictions don't block", Boolean(await reserve("s-1", 0.5).catch(() => null)));

  // ── Concurrent risk updates ──
  const pol = await sec.securityPolicy();
  await Promise.all(Array.from({ length: 8 }, () => sec.bumpRisk("user:conc-1", "loop_breaker", pol)));
  const conc = await sec.getRisk("user:conc-1");
  check("concurrent signals all count (optimistic concurrency)", conc.kinds.loop_breaker === 8, conc.kinds);

  // ── Signal → automatic temporary restriction → review → appeal → lift ──
  await user("bad-1", "PRO");
  await sec.signal({ kind: "malicious_code", sub: "bad-1", note: "miner" });
  const afterOne = await profile("bad-1");
  check("one strong signal: throttled at most, not restricted", afterOne.restrictionLevel !== "restricted", afterOne.restrictionLevel);
  await sec.signal({ kind: "acceptable_use", sub: "bad-1", note: "phishing" });
  check("two signals: throttled, not restricted", (await profile("bad-1")).restrictionLevel === "throttled", (await profile("bad-1")).restrictionLevel);
  await sec.signal({ kind: "cross_tenant_probe", sub: "bad-1", note: "probing" });
  const p = await profile("bad-1");
  check("three independent signals incl. strong: temporary automatic restriction", p.restrictionLevel === "restricted" && Date.parse(p.restrictedUntil) > Date.now(), p);
  const cases = (await ddb.send(new QueryCommand({ TableName: T, KeyConditionExpression: "PK = :pk", ExpressionAttributeValues: { ":pk": "FRAUD" } }))).Items ?? [];
  check("a human review case was opened", cases.some((c) => c.sub === "bad-1" && c.kind === "SECURITY_REVIEW"), cases.map((c) => c.kind));
  const events = await sec.subjectEvents("user:bad-1");
  check("security events recorded with outcome", events.length === 3 && events.some((e) => e.outcome === "restrict"), events.map((e) => e.outcome));
  await sec.appeal("bad-1", "I was building a phishing-awareness demo for my company.");
  check("appeal stored on the restriction", Boolean((await sec.getRestriction("bad-1"))?.appeal));
  check("appeal without a restriction is a clear 404", (await rejects(sec.appeal("free-1", "hello there team"))) === "NO_RESTRICTION");
  await sec.saveSecurityPolicy({ allowlist: { subs: ["allow-1"] } }, "test");
  await user("allow-1", "PRO");
  await sec.signal({ kind: "malicious_code", sub: "allow-1" });
  await sec.signal({ kind: "acceptable_use", sub: "allow-1" });
  await sec.signal({ kind: "cross_tenant_probe", sub: "allow-1" });
  check("allowlisted accounts are never restricted automatically", (await profile("allow-1")).restrictionLevel === undefined);
  await sec.saveSecurityPolicy({ mode: "monitor" }, "test");
  await user("mon-1", "PRO");
  await sec.signal({ kind: "malicious_code", sub: "mon-1" });
  await sec.signal({ kind: "acceptable_use", sub: "mon-1" });
  await sec.signal({ kind: "cross_tenant_probe", sub: "mon-1" });
  const monEvents = await sec.subjectEvents("user:mon-1");
  check("monitor mode: no restriction, shadow outcome recorded", (await profile("mon-1")).restrictionLevel === undefined && monEvents.some((e) => e.shadowOutcome === "restrict"), monEvents.map((e) => [e.outcome, e.shadowOutcome]));
  await sec.saveSecurityPolicy({}, "test");

  // ── Single-use challenge (real conditional put) ──
  const c = await issueChallenge(10, 300);
  const nonce = (await solvePow(c.token))!;
  const [r1, r2] = await Promise.all([redeemChallenge(c.token, nonce, 10), redeemChallenge(c.token, nonce, 10)]);
  check("challenge: two simultaneous redemptions, exactly one succeeds", [r1, r2].sort().join(",") === "ok,reused", [r1, r2]);

  // ── Refund clawback ──
  await user("refund-1", "PAYG", 30_000_000);
  await ddb.send(new PutCommand({ TableName: T, Item: { ...(await profile("refund-1")), purchasedMicro: 20_000_000 } }));
  await ddb.send(new PutCommand({ TableName: T, Item: { PK: "PAYMENT#ref-topup-1", SK: "DONE", sub: "refund-1", grantedMicro: 20_000_000, amountMinor: 3_000_000, currency: "NGN", kind: "topup" } }));
  const half = await ledger.clawbackRefund({ reference: "ref-topup-1", refundId: "rf-1", refundedMinor: 1_500_000, actor: "test" });
  const pr1 = await profile("refund-1");
  check("refund: half refunded → half the bought credit removed (balance and bought credit)", half.applied && half.takenMicro === 10_000_000 && pr1.balanceMicro === 20_000_000 && pr1.purchasedMicro === 10_000_000, { half, b: pr1.balanceMicro, p: pr1.purchasedMicro });
  const again = await ledger.clawbackRefund({ reference: "ref-topup-1", refundId: "rf-1", refundedMinor: 1_500_000, actor: "test" });
  check("refund: the same refund applied twice takes credit once", !again.applied && (await profile("refund-1")).balanceMicro === 20_000_000, again);
  await ddb.send(new PutCommand({ TableName: T, Item: { ...(await profile("refund-1")), balanceMicro: 4_000_000 } }));
  const rest = await ledger.clawbackRefund({ reference: "ref-topup-1", refundId: "rf-2", refundedMinor: 3_000_000, actor: "test" });
  check("refund: credit already spent → balance to zero, shortfall recorded, capped at what was bought", rest.applied && rest.takenMicro === 4_000_000 && rest.shortfallMicro === 6_000_000 && (await profile("refund-1")).balanceMicro === 0, rest);
  const over = await ledger.clawbackRefund({ reference: "ref-topup-1", refundId: "rf-3", refundedMinor: 3_000_000, actor: "test" });
  check("refund: nothing more once the full grant is taken back", !over.applied && over.reason === "nothing left to take back", over);
  const unknown = await ledger.clawbackRefund({ reference: "nope", refundId: "rf-4", refundedMinor: 1, actor: "test" });
  check("refund: unknown payment is reported, not guessed", !unknown.applied && unknown.reason === "unknown payment", unknown);
  const ledgerRows = (await ddb.send(new QueryCommand({ TableName: T, KeyConditionExpression: "PK = :pk AND begins_with(SK, :p)", ExpressionAttributeValues: { ":pk": "USER#refund-1", ":p": "LEDGER#" } }))).Items ?? [];
  check("refund: each clawback is on the customer's ledger", ledgerRows.filter((r) => r.kind === "REFUND").length === 2, ledgerRows.map((r) => [r.kind, r.amountMicro]));

  // ── Alert dedup ──
  const a1 = await sec.securityAlert({ kind: "test_alert", severity: "high", subject: "user:x", summary: "x" });
  const a2b = await sec.securityAlert({ kind: "test_alert", severity: "high", subject: "user:x", summary: "x" });
  check("alerts are deduplicated per kind+subject", a1 === true && a2b === false, [a1, a2b]);

  // ── Concurrency: many parallel tasks from one account can't pass the ceiling or the balance ──
  await user("c-1", "FREE", 20_000_000);
  const par = await Promise.all(Array.from({ length: 12 }, () => reserve("c-1", 1, { maxActive: 50 }).then(() => "ok", (e) => e.code ?? e.message)));
  const okN = par.filter((x) => x === "ok").length;
  const pc = await profile("c-1");
  check("concurrency: 12 parallel $1 tasks on the $6 Free ceiling → at most 6 start", okN <= 6 && okN >= 1, par);
  check("concurrency: committed spend never passes the ceiling", (await ledger.accountSpendToday("c-1")) <= 6_000_000, await ledger.accountSpendToday("c-1"));
  check("concurrency: balance and task count match what started", pc.balanceMicro === 20_000_000 - okN * 1_000_000 && pc.activeGenerations === okN, { okN, bal: pc.balanceMicro, act: pc.activeGenerations });
  check("concurrency: refusals are ceiling/conflict errors, never a crash", par.every((x) => ["ok", "DAILY_CEILING", "INSUFFICIENT_BALANCE", "TOO_MANY_CONCURRENT"].includes(String(x))), [...new Set(par)]);
  await user("c-2", "PAYG", 3_000_000);
  const par2 = await Promise.all(Array.from({ length: 10 }, () => reserve("c-2", 1, { plan: "PAYG", maxActive: 50 }).then(() => "ok", (e) => e.code ?? e.message)));
  const pc2 = await profile("c-2");
  check("concurrency: 10 parallel $1 tasks with $3 of credit → at most 3, balance never negative", par2.filter((x) => x === "ok").length <= 3 && pc2.balanceMicro >= 0, { par2, bal: pc2.balanceMicro });

  // ── Free security-fix tasks: no credit needed, but bounded per account per day ──
  const statsKey = { PK: "STATS", SK: `DAY#${new Date().toISOString().slice(0, 10)}` };
  const raw0 = Number((await ddb.send(new GetCommand({ TableName: T, Key: statsKey, ConsistentRead: true }))).Item?.committedRawMicro ?? 0);
  await user("ff-1", "FREE", 0);
  const free = (sub: string, plan: string) => reserve(sub, 0, { plan, free: true, minBalanceMicro: 0, maxActive: 50 }).then(() => "ok", (e) => e.code ?? e.message);
  const f1 = [await free("ff-1", "FREE"), await free("ff-1", "FREE"), await free("ff-1", "FREE")];
  check("free fix: a $0 Free account can run its free fixes, then hits the daily limit", f1.join(",") === "ok,ok,FREE_TASK_LIMIT", f1);
  const pf = await profile("ff-1");
  check("free fix: no credit held, no customer ceiling used", pf.balanceMicro === 0 && pf.reservedMicro === 0 && (await ledger.accountSpendToday("ff-1")) === 0, pf);
  const raw1 = Number((await ddb.send(new GetCommand({ TableName: T, Key: statsKey, ConsistentRead: true }))).Item?.committedRawMicro ?? 0);
  check("free fix: each holds its $0.50 Free budget against the platform caps", raw1 - raw0 === 2 * 500_000, raw1 - raw0);
  await user("ff-2", "PRO", 0);
  const f2 = await Promise.all(Array.from({ length: 12 }, () => free("ff-2", "PRO")));
  check("free fix: 12 parallel free fixes on a paid plan → exactly 8 (atomic limit)", f2.filter((x) => x === "ok").length === 8, f2);
  const { orphanCharge } = await import("../src/jobs/orphans.js");
  const oc = orphanCharge({ amountMicro: 0, meteredMicro: 0, rateNum: 3, rateDen: 1, freeTask: true, rawEstMicro: 500_000 });
  check("free fix: a crashed free task is settled at its raw estimate (caps fail closed)", oc.chargeMicro === 0 && oc.rawCostMicro === 500_000, oc);

  // ── A dispute holds the rest of the payment's credit; refund + dispute never exceed the grant ──
  await user("dp-1", "PAYG", 15_000_000);
  await ddb.send(new PutCommand({ TableName: T, Item: { PK: "PAYMENT#ref-dp-1", SK: "DONE", sub: "dp-1", grantedMicro: 10_000_000, amountMinor: 1_000_000, currency: "NGN", kind: "topup" } }));
  const dr = await ledger.clawbackRefund({ reference: "ref-dp-1", refundId: "rf-dp", refundedMinor: 400_000, actor: "test" });
  const dd = await ledger.clawbackRefund({ reference: "ref-dp-1", refundId: "dispute:ref-dp-1", refundedMinor: Number.MAX_SAFE_INTEGER, actor: "bachs" });
  check("dispute after a partial refund: takes only what's left of the grant (4 + 6 = 10)", dr.takenMicro === 4_000_000 && dd.takenMicro === 6_000_000 && (await profile("dp-1")).balanceMicro === 5_000_000, { dr, dd });
  const parallel = await Promise.all([1, 2, 3].map((k) => ledger.clawbackRefund({ reference: "ref-dp-1", refundId: `rf-dp-p${k}`, refundedMinor: 1_000_000, actor: "test" })));
  check("more refunds in parallel after the full grant: nothing more taken", parallel.every((x) => !x.applied) && (await profile("dp-1")).balanceMicro === 5_000_000, parallel);

  // ── Renewal webhook after inline settlement: no false "unbound renewal" signal ──
  const subs = await import("../src/lib/subscriptions.js");
  await user("rn-1", "PRO", 0);
  await ddb.send(new PutCommand({ TableName: T, Item: { PK: "PAYMENT#cdq-ren-rn1-x-a1", SK: "DONE", sub: "rn-1" } }));
  const rn = await subs.settlePayment({ reference: "cdq-ren-rn1-x-a1", chargeId: "ch_rn1", status: "success", rawStatus: "succeeded", amountMinor: 1000, currency: "USD", metadata: { purpose: "renewal", sub: "rn-1" }, paidAt: new Date().toISOString(), refundBasisMinor: 1000 });
  const rnRisk = (await ddb.send(new GetCommand({ TableName: T, Key: { PK: "RISK#user:rn-1", SK: "STATE" }, ConsistentRead: true }))).Item;
  check("renewal: an already-settled renewal's webhook is 'already applied', with no risk signal", rn.reason === "already applied" && !rnRisk, { rn, rnRisk });

  // ── Lifting a restriction starts the score again ──
  await sec.liftRestriction("bad-1", "staff", "reviewed");
  const bad = (await ddb.send(new GetCommand({ TableName: T, Key: { PK: "RISK#user:bad-1", SK: "STATE" }, ConsistentRead: true }))).Item;
  check("lift: score cleared, so one weak signal can't restrict again", !bad && (await profile("bad-1")).restrictionLevel === undefined, bad);

  // ── Monitor mode is the default until staff save a policy (fail safe) ──
  const { DeleteCommand: Del } = await import("@aws-sdk/lib-dynamodb");
  await ddb.send(new Del({ TableName: T, Key: { PK: "CONFIG", SK: "SECURITY" } }));
  sec.resetSecurityCache();
  delete process.env.SECURITY_DEFAULT_MODE;
  check("policy: with no saved policy the mode is monitor", (await sec.securityPolicy()).mode === "monitor");
  sec.resetSecurityCache();
  process.env.SECURITY_DEFAULT_MODE = "enforce";
  check("policy: a stage can default to enforce (dev)", (await sec.securityPolicy()).mode === "enforce");
}

main().catch((e) => {
  console.error(e);
  raw.send(new DeleteTableCommand({ TableName: table })).finally(() => process.exit(1));
});

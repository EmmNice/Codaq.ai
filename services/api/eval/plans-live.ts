/**
 * Every Codaq payment, paid for real in the Bachs SANDBOX (test cards, no real money), on a
 * throwaway DynamoDB table. One account per case: Plus, Scale and Team, monthly and yearly, plus a
 * Pay as you go top-up.
 *
 *   APP_SECRET_ARN=<dev app secret> npx tsx eval/plans-live.ts start    → prints one checkout URL per case
 *   (pay each with 4242 4242 4242 4242, 09/33, CVC 431, ZIP 10001)
 *   APP_SECRET_ARN=<dev app secret> npx tsx eval/plans-live.ts finish   → checks each, then cleans up
 *
 * Per case: Bachs charged exactly the plan's price in the billing currency; the account is on that
 * plan with that period's credit; the card is saved for renewals (plans) or not (top-up); a second
 * check changes nothing; Codaq sends its own receipt (with EMAIL_TEST_FROM set, through SES to the
 * mailbox simulator, so no real inbox is used). The rendered receipt is written next to the state.
 */
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { CreateTableCommand, DeleteTableCommand, DynamoDBClient, waitUntilTableExists } from "@aws-sdk/client-dynamodb";
import { artifact } from "./artifacts.js";

const STATE = artifact(".plans-live.json");
const RECEIPT_HTML = artifact(".plans-live-receipt.html");
const region = process.env.AWS_REGION ?? "us-east-1";
const raw = new DynamoDBClient({ region });
const phase = process.argv[2];

type Case = { id: string; plan: "PRO" | "SCALE" | "TEAM" | "TOPUP"; interval: "month" | "year" | null; sub: string; ref: string; url: string; expectMinor: number; expectCreditMicro: number };
let state: { table: string; cases: Case[] } = existsSync(STATE) ? JSON.parse(readFileSync(STATE, "utf8")) : { table: `codaq-planstest-${Date.now().toString(36)}`, cases: [] };
process.env.TABLE_NAME = state.table;
process.env.STAGE = "planstest";
delete process.env.ALERT_TOPIC_ARN;
if (process.env.EMAIL_TEST_FROM) {
  // Real SES send, from a verified identity, to the SES mailbox simulator only.
  process.env.EMAIL_ENABLED = "true";
  process.env.EMAIL_FROM = process.env.EMAIL_TEST_FROM;
}

let pass = 0;
let fail = 0;
const check = (name: string, ok: boolean, detail?: unknown) => {
  if (ok) pass++;
  else fail++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok || detail === undefined ? "" : `  → ${JSON.stringify(detail).slice(0, 300)}`}`);
};
const RETURN = "https://d2yvy815ljuq3n.cloudfront.net/billing";
const blocked: string[] = [];

async function start() {
  await raw.send(
    new CreateTableCommand({
      TableName: state.table,
      BillingMode: "PAY_PER_REQUEST",
      AttributeDefinitions: ["PK", "SK", "GSI1PK", "GSI1SK", "GSI2PK", "GSI2SK"].map((n) => ({ AttributeName: n, AttributeType: "S" })),
      KeySchema: [{ AttributeName: "PK", KeyType: "HASH" }, { AttributeName: "SK", KeyType: "RANGE" }],
      GlobalSecondaryIndexes: [1, 2].map((i) => ({ IndexName: `GSI${i}`, KeySchema: [{ AttributeName: `GSI${i}PK`, KeyType: "HASH" }, { AttributeName: `GSI${i}SK`, KeyType: "RANGE" }], Projection: { ProjectionType: "ALL" } })),
    }),
  );
  await waitUntilTableExists({ client: raw, maxWaitTime: 120 }, { TableName: state.table });
  const { ddb } = await import("../src/lib/db.js");
  const { PutCommand } = await import("@aws-sdk/lib-dynamodb");
  const subs = await import("../src/lib/subscriptions.js");
  const core = await import("@codaq/core");
  // The same billing settings dev and prod use (USD).
  await ddb.send(new PutCommand({ TableName: state.table, Item: { PK: "CONFIG", SK: "PLATFORM", billingCurrency: "USD", usdExchangeRate: 1 } }));
  const stamp = Date.now().toString(36);
  const profile = (sub: string, plan: string) =>
    ddb.send(new PutCommand({ TableName: state.table, Item: { PK: `USER#${sub}`, SK: "PROFILE", sub, email: `success+${sub}@simulator.amazonses.com`, name: "Plans Live", plan, status: "ACTIVE", balanceMicro: 0, purchasedMicro: 0, reservedMicro: 0, activeGenerations: 0, lifetimeSpendMicro: 0, lifetimeRawCostMicro: 0, promptCount: 0, customerId: "cdq_test" } }));

  for (const plan of ["PRO", "SCALE", "TEAM"] as const) {
    for (const interval of ["month", "year"] as const) {
      const sub = `plans-${stamp}-${plan.toLowerCase()}-${interval}`;
      await profile(sub, "FREE");
      const id = `${core.PLANS[plan].name} ${interval === "year" ? "yearly" : "monthly"}`;
      const expectMinor = core.periodPriceMinor(plan, interval, "USD", 1);
      const co = await subs.startCheckout(sub, plan, interval, RETURN).catch((e: { code?: string; message?: string }) => e);
      if (!("url" in co)) {
        // Above Bachs's per-payment card limit (USD 500 on a new account).
        blocked.push(`${id} ($${(expectMinor / 100).toFixed(2)}): ${co.code}`);
        check(`${id} ($${(expectMinor / 100).toFixed(2)}): above the card limit, refused with a clear message (not "unavailable")`, co.code === "AMOUNT_TOO_LARGE" && expectMinor > 50_000, co);
        continue;
      }
      state.cases.push({ id, plan, interval, sub, ref: co.reference, url: co.url, expectMinor, expectCreditMicro: core.periodCreditsMicro(plan, interval) });
    }
  }
  // Pay as you go: $5 (the minimum), on an account that's already on Pay as you go.
  const topSub = `plans-${stamp}-topup`;
  await profile(topSub, "PAYG");
  const top = await subs.startTopUp(topSub, 5, RETURN);
  state.cases.push({ id: "Pay as you go $5", plan: "TOPUP", interval: null, sub: topSub, ref: top.reference, url: top.url, expectMinor: 500, expectCreditMicro: 5_000_000 });

  writeFileSync(STATE, JSON.stringify(state));
  for (const c of state.cases) {
    check(`${c.id}: checkout created on Bachs for $${(c.expectMinor / 100).toFixed(2)}`, /^https:\/\/sandbox-checkout\.bachs\.io\//.test(c.url), c);
    console.log(`PAY ${c.id} | USD ${(c.expectMinor / 100).toFixed(2)} | ${c.url}`);
  }
  for (const b of blocked) console.log(`BLOCKED ${b}`);
}

async function finish() {
  const { ddb } = await import("../src/lib/db.js");
  const { GetCommand } = await import("@aws-sdk/lib-dynamodb");
  const subs = await import("../src/lib/subscriptions.js");
  const core = await import("@codaq/core");
  const ps = await subs.bachs();
  const profile = async (sub: string) => (await ddb.send(new GetCommand({ TableName: state.table, Key: { PK: `USER#${sub}`, SK: "PROFILE" }, ConsistentRead: true }))).Item!;

  // Capture Codaq's own receipt emails (what SES is asked to send).
  const sent: { to: string; subject: string; status: string }[] = [];
  const realLog = console.log;
  console.log = (...a: unknown[]) => {
    if (typeof a[0] === "string" && a[0].startsWith('{"email":true')) {
      const e = JSON.parse(a[0]);
      sent.push({ to: e.to, subject: e.subject, status: e.status });
    }
    realLog(...a);
  };

  for (const c of state.cases) {
    const tx = await subs.checkCheckout(c.sub, c.ref);
    check(`${c.id}: payment settles`, tx.status === "success" && tx.applied === true, tx);
    const charge = tx.chargeId ? await ps.getPayment(tx.chargeId) : null;
    const paidMinor = charge ? Math.round(Number(charge.amount_paid || charge.amount) * 100) : -1;
    check(`${c.id}: Bachs charged exactly USD ${(c.expectMinor / 100).toFixed(2)}`, charge?.status === "succeeded" && charge.currency === "USD" && paidMinor === c.expectMinor, charge && { status: charge.status, amount: charge.amount, paid: charge.amount_paid, currency: charge.currency });
    const p = await profile(c.sub);
    if (c.plan === "TOPUP") {
      check(`${c.id}: $5 of credit added, kept as bought credit`, p.plan === "PAYG" && p.balanceMicro === 5_000_000 && p.purchasedMicro === 5_000_000, { plan: p.plan, b: p.balanceMicro, purchased: p.purchasedMicro });
      check(`${c.id}: no card saved, no subscription`, (await subs.getSubscription(c.sub)) === null);
    } else {
      const s = (await subs.getSubscription(c.sub))!;
      check(`${c.id}: account on ${core.PLANS[c.plan].name} with $${c.expectCreditMicro / 1e6} of credit`, p.plan === c.plan && p.balanceMicro === c.expectCreditMicro, { plan: p.plan, b: p.balanceMicro });
      const months = (Date.parse(s.currentPeriodEnd) - Date.parse(s.currentPeriodStart)) / (30.4 * 86_400_000);
      check(`${c.id}: ${c.interval === "year" ? "12 months" : "1 month"} period, renews at that price`, s.status === "active" && s.interval === c.interval && s.amountMinor === c.expectMinor && Math.round(months) === (c.interval === "year" ? 12 : 1), { status: s.status, interval: s.interval, amount: s.amountMinor, months });
      check(`${c.id}: card saved for renewals`, s.card?.paymentMethodId?.startsWith("pm_") === true && s.card.last4 === "4242", s.card);
    }
    const again = await subs.checkCheckout(c.sub, c.ref);
    check(`${c.id}: checking again changes nothing`, again.applied === false && (await profile(c.sub)).balanceMicro === p.balanceMicro, again.applied);
  }
  console.log = realLog;

  const receipts = sent.filter((e) => /receipt/i.test(e.subject));
  check(
    `Codaq sends its own receipt for every payment (${receipts.length}/${state.cases.length}${process.env.EMAIL_TEST_FROM ? ", sent through SES" : ", SES off in this run"})`,
    receipts.length === state.cases.length && receipts.every((e) => e.status === (process.env.EMAIL_TEST_FROM ? "sent" : "skipped_disabled")),
    sent,
  );
  // The receipt a customer gets, for a look.
  const pro = state.cases.find((c) => c.plan === "PRO")!;
  const html = core.billingNotice({ kind: "payment_succeeded", plan: core.PLANS.PRO.name, amountUsd: `$${(pro.expectMinor / 100).toFixed(2)}` }, { appUrl: "https://getcodaq.com", supportEmail: "support@getcodaq.com", assetsUrl: "https://d2yvy815ljuq3n.cloudfront.net" }).html;
  writeFileSync(RECEIPT_HTML, html);
  console.log(`receipt preview: ${RECEIPT_HTML}`);
  await cleanup();
}

async function cleanup() {
  await raw.send(new DeleteTableCommand({ TableName: state.table })).catch((e) => console.warn("delete failed", (e as Error).name));
  rmSync(STATE, { force: true });
  console.log(`deleted ${state.table}`);
}

if (phase === "start") await start();
else if (phase === "finish") await finish();
else if (phase === "cleanup") await cleanup();
else throw new Error("usage: plans-live.ts start|finish|cleanup");
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);

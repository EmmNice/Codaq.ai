/**
 * Live Bachs SANDBOX test of the whole billing engine, on a throwaway DynamoDB table (no stage data
 * touched, no real money). Two phases, because paying a hosted checkout needs a browser:
 *
 *   APP_SECRET_ARN=<dev app secret> npx tsx eval/bachs-live.ts start   → prints a checkout URL
 *   (pay it with test card 4242 4242 4242 4242, any future expiry, any CVC)
 *   APP_SECRET_ARN=<dev app secret> npx tsx eval/bachs-live.ts finish  → checks, then cleans up
 *
 * Checks: plan checkout settles once (credit, card saved on the Bachs customer), return-page
 * re-check is idempotent, a foreign account can't claim it, renewal charges the saved card off
 * session (real POST /v1/charges, idempotent), refund via the console path, refund.paid clawback
 * through the real webhook handler, a removed card makes the next renewal fail cleanly.
 */
import { readFileSync, writeFileSync, rmSync, existsSync } from "node:fs";
import { CreateTableCommand, DeleteTableCommand, DynamoDBClient, waitUntilTableExists } from "@aws-sdk/client-dynamodb";
import { artifact } from "./artifacts.js";

const STATE = artifact(".bachs-live.json");
const region = process.env.AWS_REGION ?? "us-east-1";
const raw = new DynamoDBClient({ region });
const phase = process.argv[2];
let state: { table: string; sub: string; ref: string } = existsSync(STATE) ? JSON.parse(readFileSync(STATE, "utf8")) : { table: `codaq-bachstest-${Date.now().toString(36)}`, sub: `bachs-${Date.now().toString(36)}-user`, ref: "" };
process.env.TABLE_NAME = state.table;
process.env.STAGE = "bachstest";
process.env.GLOBAL_DAILY_RAW_CAP_USD = "50";
process.env.FREE_DAILY_RAW_CAP_USD = "50";
delete process.env.ALERT_TOPIC_ARN;

let pass = 0;
let fail = 0;
const check = (name: string, ok: boolean, detail?: unknown) => {
  if (ok) pass++;
  else fail++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok || detail === undefined ? "" : `  → ${JSON.stringify(detail).slice(0, 300)}`}`);
};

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
  await ddb.send(new PutCommand({ TableName: state.table, Item: { PK: `USER#${state.sub}`, SK: "PROFILE", sub: state.sub, email: `success+${state.sub}@simulator.amazonses.com`, name: "Bachs Live", plan: "FREE", status: "ACTIVE", balanceMicro: 0, reservedMicro: 0, activeGenerations: 0, lifetimeSpendMicro: 0, lifetimeRawCostMicro: 0, promptCount: 0, customerId: "cdq_test" } }));
  const co = await subs.startCheckout(state.sub, "PRO", "month", "https://d2yvy815ljuq3n.cloudfront.net/billing");
  state.ref = co.reference;
  writeFileSync(STATE, JSON.stringify(state));
  check("plan checkout created on Bachs", /^https:\/\/sandbox-checkout\.bachs\.io\//.test(co.url), co);
  console.log(`\nPAY THIS: ${co.url}`);
}

async function finish() {
  const { ddb } = await import("../src/lib/db.js");
  const { GetCommand, PutCommand, UpdateCommand } = await import("@aws-sdk/lib-dynamodb");
  const subs = await import("../src/lib/subscriptions.js");
  const { handleEvent } = await import("../src/http/billing.js");
  const ps = await subs.bachs();
  const profile = async () => (await ddb.send(new GetCommand({ TableName: state.table, Key: { PK: `USER#${state.sub}`, SK: "PROFILE" }, ConsistentRead: true }))).Item!;

  // ── First payment ──
  const tx = await subs.checkCheckout(state.sub, state.ref);
  check("paid checkout settles (re-read from Bachs)", tx.status === "success" && tx.applied === true, tx);
  let p = await profile();
  check("PRO plan with its $20 credit", p.plan === "PRO" && p.balanceMicro === 20_000_000, { plan: p.plan, b: p.balanceMicro });
  check("Bachs customer remembered on the profile", typeof p.bachsCustomerId === "string" && p.bachsCustomerId.startsWith("cust_"), p.bachsCustomerId);
  let s = (await subs.getSubscription(state.sub))!;
  check("card saved from the checkout (pm_, last4 4242)", s.card?.paymentMethodId?.startsWith("pm_") === true && s.card.last4 === "4242", s.card);
  check("the charge id is kept for refunds", s.lastPaidChargeId?.startsWith("ch_") === true, s.lastPaidChargeId);
  const again = await subs.checkCheckout(state.sub, state.ref);
  check("returning to the page again changes nothing", again.applied === false && (await profile()).balanceMicro === 20_000_000, again);
  let foreign = "";
  await subs.checkCheckout("someone-else", state.ref).catch((e: { code?: string }) => (foreign = e.code ?? ""));
  check("another account can't claim this checkout", foreign === "NOT_FOUND", foreign);
  // The same payment delivered by the webhook (checkout.completed) is a no-op.
  await handleEvent("checkout.completed", { checkout_id: tx.checkoutId });
  check("webhook for an already-settled checkout changes nothing", (await profile()).balanceMicro === 20_000_000);

  // ── Renewal: real off-session charge on the saved card ──
  await ddb.send(new UpdateCommand({ TableName: state.table, Key: { PK: `USER#${state.sub}`, SK: "PROFILE" }, UpdateExpression: "SET balanceMicro = :b", ExpressionAttributeValues: { ":b": 3_000_000 } }));
  const due = new Date(Date.parse(s.currentPeriodEnd) + 3_600_000);
  const outcome = await subs.renew(state.sub, due);
  s = (await subs.getSubscription(state.sub))!;
  p = await profile();
  check("renewal charges the saved card and renews the plan", outcome === "renewed" && p.balanceMicro === 20_000_000, { outcome, b: p.balanceMicro });
  check("the period moved forward one month", Date.parse(s.currentPeriodEnd) > due.getTime(), s.currentPeriodEnd);
  const renewalCharge = await ps.getPayment(s.lastPaidChargeId!);
  check("Bachs shows the renewal as a USD card charge with Codaq's reference", renewalCharge.status === "succeeded" && renewalCharge.currency === "USD" && String(renewalCharge.reference).startsWith("cdq-ren-"), renewalCharge);
  const twice = await subs.renew(state.sub, due);
  check("running the job again right away doesn't charge twice", twice === "skipped", twice);
  // collection.succeeded for that renewal (what the webhook would deliver) is a no-op too.
  await handleEvent("collection.succeeded", { charge_id: s.lastPaidChargeId });
  check("renewal webhook after the job already settled changes nothing", (await profile()).balanceMicro === 20_000_000);

  // ── Refund (console path) → refund.paid → clawback ──
  const rf = await subs.refundLastPayment(state.sub, undefined, "live test");
  check("refund accepted by Bachs", rf.refundId.startsWith("rfnd_") && rf.status === "processing", rf);
  let refund = await ps.getRefund(rf.refundId);
  for (let i = 0; i < 80 && refund.status === "processing"; i++) { // sandbox refunds take ~2 minutes
    await new Promise((r) => setTimeout(r, 3000));
    refund = await ps.getRefund(rf.refundId);
  }
  check("Bachs pays the refund", refund.status === "success", refund);
  await handleEvent("refund.paid", { refund_id: rf.refundId, charge_id: s.lastPaidChargeId, reference: refund.reference, status: refund.status, refunded_amount: refund.refunded_amount });
  check("refund.paid takes back the renewal's credit (balance 0)", (await profile()).balanceMicro === 0, (await profile()).balanceMicro);
  await handleEvent("refund.paid", { refund_id: rf.refundId, charge_id: s.lastPaidChargeId });
  check("the same refund event again takes nothing more", (await profile()).balanceMicro === 0);
  let dup = "";
  await subs.refundLastPayment(state.sub, undefined, "again").catch((e: { code?: string }) => (dup = e.code ?? ""));
  check("a payment can't be refunded twice", dup === "ALREADY_REFUNDED", dup);

  // ── Removed card → next renewal fails cleanly (past due, retry scheduled) ──
  await subs.removeCard(state.sub, "test");
  s = (await subs.getSubscription(state.sub))!;
  check("removing the card deletes it at Bachs and stops renewal", s.card === null && s.cancelAtPeriodEnd && (await ps.listCards(String(p.bachsCustomerId))).length === 0, s);
  // Put the old card back locally (as if Bachs removed it on its own) to exercise the decline path.
  await ddb.send(new PutCommand({ TableName: state.table, Item: { PK: `USER#${state.sub}`, SK: "SUBSCRIPTION", ...s, cancelAtPeriodEnd: false, card: { ...(rf as unknown as object), paymentMethodId: "pm_gone", customerId: String(p.bachsCustomerId), brand: "visa", last4: "4242", expMonth: 9, expYear: 2033 } } }));
  const next = await subs.renew(state.sub, new Date(Date.parse(s.currentPeriodEnd) + 3_600_000));
  s = (await subs.getSubscription(state.sub))!;
  check("a card Bachs no longer has → past due with a retry, no crash", next === "failed" && s.status === "past_due" && s.failedAttempts === 1 && Boolean(s.nextAttemptAt), { next, status: s.status, err: s.lastError });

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
else throw new Error("usage: bachs-live.ts start|finish|cleanup");
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);

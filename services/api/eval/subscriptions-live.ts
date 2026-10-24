/**
 * Live test of the subscription engine against a real DynamoDB table, with an in-memory stand-in
 * for Paystack (no money moves). Use the lab table so the dev/prod revenue figures stay clean:
 *   TABLE_NAME=codaq-lab-main AWS_REGION=us-east-1 npx tsx eval/subscriptions-live.ts
 */
import { DeleteCommand, GetCommand, PutCommand, QueryCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { ddb } from "../src/lib/db.js";
import { env } from "../src/lib/env.js";
import { Paystack, type PaystackTransaction } from "../src/lib/paystack.js";
import { dueSubscriptions, getSubscription, renew, setCancelAtPeriodEnd, settlePayment, startCheckout, startTopUp, subscriptionFlags } from "../src/lib/subscriptions.js";

const fail: string[] = [];
const check = (name: string, ok: boolean, detail?: unknown) => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail === undefined ? "" : `: ${JSON.stringify(detail).slice(0, 220)}`}`);
  if (!ok) fail.push(name);
};

/** Paystack stand-in: remembers checkouts and decides each card charge's result. */
class FakePaystack extends Paystack {
  charges: { reference: string; amount: number; currency: string; authorizationCode: string }[] = [];
  nextChargeStatus: "success" | "failed" | "pending" = "success";
  txs = new Map<string, PaystackTransaction>();
  constructor() {
    super("sk_test_fake");
  }
  override async initialize(i: { email: string; amount: number; currency: string; reference: string; metadata: Record<string, unknown> }) {
    this.txs.set(i.reference, { id: 1, reference: i.reference, status: "success", amount: i.amount, currency: i.currency, metadata: i.metadata, authorization: { authorization_code: "AUTH_test123", brand: "visa", last4: "4081", exp_month: "12", exp_year: "2030", reusable: true } });
    return { authorization_url: `https://checkout.paystack.com/${i.reference}`, reference: i.reference, access_code: "x" };
  }
  override async verify(reference: string) {
    const t = this.txs.get(reference);
    if (!t) throw new Error("not found");
    return t;
  }
  override async chargeAuthorization(i: { email: string; amount: number; currency: string; authorizationCode: string; reference: string; metadata: Record<string, unknown> }) {
    this.charges.push({ reference: i.reference, amount: i.amount, currency: i.currency, authorizationCode: i.authorizationCode });
    const t: PaystackTransaction = { id: 2, reference: i.reference, status: this.nextChargeStatus, amount: i.amount, currency: i.currency, metadata: i.metadata, gateway_response: this.nextChargeStatus === "failed" ? "Insufficient Funds" : "Approved" };
    this.txs.set(i.reference, t);
    return t;
  }
}

const sub = `subtest-${Date.now().toString(36)}`;
const profileKey = { PK: `USER#${sub}`, SK: "PROFILE" };
const profile = () => ddb.send(new GetCommand({ TableName: env.tableName, Key: profileKey, ConsistentRead: true })).then((r) => r.Item!);
const later = (iso: string, hours: number) => new Date(Date.parse(iso) + hours * 3_600_000);
const waitIndex = () => new Promise((r) => setTimeout(r, 1500)); // GSI reads are eventually consistent
const fake = new FakePaystack();

await ddb.send(new PutCommand({ TableName: env.tableName, Item: { ...profileKey, type: "USER", sub, email: "success+subtest@simulator.amazonses.com", plan: "FREE", status: "ACTIVE", balanceMicro: 1_000_000, periodCreditsMicro: 0, reservedMicro: 0, activeGenerations: 0 } }));
try {
  // ── Pay as you go needs a plan first ──────────────────────────────────
  let freeRefused = false;
  await startTopUp(sub, 25, "https://example.com/billing", fake).catch((e: { code?: string }) => (freeRefused = e.code === "PAYG_NOT_AVAILABLE"));
  check("a Free account that never had a plan can't buy Pay as you go", freeRefused);

  // ── First payment ──────────────────────────────────────────────────────
  const co = await startCheckout(sub, "PRO", "month", "https://example.com/billing", fake);
  check("checkout returns Paystack's payment page", co.url.includes(co.reference));
  const tx = await fake.verify(co.reference);
  check("the payment settles", (await settlePayment(tx)).applied);
  let p = await profile();
  let s = (await getSubscription(sub))!;
  check("the account is on Pro with this period's credit plus what it already had", p.plan === "PRO" && p.balanceMicro === 20_000_000, { plan: p.plan, balance: p.balanceMicro });
  check("the card is saved for renewals", s.card?.authorizationCode === "AUTH_test123" && s.card.last4 === "4081");
  check("the next charge is due at the period end", s.status === "active" && s.nextAttemptAt === s.currentPeriodEnd, { end: s.currentPeriodEnd });
  check("a second notice for the same payment changes nothing", (await settlePayment(tx)).reason === "already applied" && (await profile()).balanceMicro === 20_000_000);
  let twice = "";
  await startCheckout(sub, "PRO", "month", "https://example.com/billing", fake).catch((e: { code?: string }) => (twice = e.code ?? ""));
  check("the same plan can't be paid twice in a period", twice === "ALREADY_SUBSCRIBED");
  await setCancelAtPeriodEnd(sub, true, sub);
  twice = "";
  await startCheckout(sub, "PRO", "month", "https://example.com/billing", fake).catch((e: { code?: string }) => (twice = e.code ?? ""));
  check("not even after cancelling renewal (Keep my plan instead)", twice === "ALREADY_SUBSCRIBED");
  await setCancelAtPeriodEnd(sub, false, sub);
  check("an underpaid payment is refused", (await settlePayment({ ...tx, reference: `${tx.reference}-x`, amount: 100 })).applied === false);

  // ── Not due yet ────────────────────────────────────────────────────────
  await waitIndex();
  check("not in the renewal queue before the period ends", !(await dueSubscriptions(new Date())).includes(sub));

  // ── Renewal ────────────────────────────────────────────────────────────
  const firstEnd = s.currentPeriodEnd;
  await ddb.send(new UpdateCommand({ TableName: env.tableName, Key: profileKey, UpdateExpression: "SET balanceMicro = :b", ExpressionAttributeValues: { ":b": 3_000_000 } }));
  await waitIndex();
  check("due once the period ends", (await dueSubscriptions(later(firstEnd, 1))).includes(sub));
  check("renewal charges the saved card", (await renew(sub, later(firstEnd, 1), fake)) === "renewed" && fake.charges.length === 1, fake.charges);
  check("the charge is the plan price in USD cents", fake.charges[0]?.amount === 2000 && fake.charges[0]?.currency === "USD");
  s = (await getSubscription(sub))!;
  p = await profile();
  check("a new period starts where the last one ended", s.currentPeriodStart === firstEnd && Date.parse(s.currentPeriodEnd) > Date.parse(firstEnd));
  check("renewed credits replace the old balance", p.balanceMicro === 20_000_000, p.balanceMicro);
  check("running the job again right away doesn't charge twice", (await renew(sub, later(firstEnd, 1), fake)) === "skipped" && fake.charges.length === 1);

  // ── Failed renewal, retries, then the plan ends ────────────────────────
  fake.nextChargeStatus = "failed";
  let t = later(s.currentPeriodEnd, 1);
  for (let attempt = 1; attempt <= 4; attempt++) {
    await ddb.send(new UpdateCommand({ TableName: env.tableName, Key: { PK: `USER#${sub}`, SK: "SUBSCRIPTION" }, UpdateExpression: "REMOVE lockedUntil" }));
    const outcome = await renew(sub, t, fake);
    s = (await getSubscription(sub))!;
    if (attempt < 4) check(`failed charge ${attempt} → past due, retry later`, outcome === "failed" && s.status === "past_due" && s.failedAttempts === attempt, { outcome, next: s.nextAttemptAt });
    else check("after the last retry the plan ends instead of charging again", outcome === "ended" && s.status === "ended", { outcome, status: s.status });
    t = new Date(Date.parse(s.nextAttemptAt ?? t.toISOString()) + 60_000);
  }
  p = await profile();
  check("an ended plan returns the account to Free with no plan credit", p.plan === "FREE" && p.balanceMicro === 0, { plan: p.plan, balance: p.balanceMicro });
  check("retries used new references (no duplicate charge)", new Set(fake.charges.map((c) => c.reference)).size === fake.charges.length, fake.charges.map((c) => c.reference));

  // ── Cancelled: ends at the period end, no charge ───────────────────────
  fake.nextChargeStatus = "success";
  const co2 = await startCheckout(sub, "SCALE", "year", "https://example.com/billing", fake);
  await settlePayment(await fake.verify(co2.reference));
  s = (await getSubscription(sub))!;
  check("yearly Scale: charged the yearly price, 12 months of credit", s.amountMinor === 86400 && (await profile()).balanceMicro === 960_000_000, { amount: s.amountMinor });
  await setCancelAtPeriodEnd(sub, true, sub);
  const chargesBefore = fake.charges.length;
  await ddb.send(new UpdateCommand({ TableName: env.tableName, Key: { PK: `USER#${sub}`, SK: "SUBSCRIPTION" }, UpdateExpression: "REMOVE lockedUntil" }));
  check("a cancelled plan ends at the period end without a charge", (await renew(sub, later(s.currentPeriodEnd, 1), fake)) === "ended" && fake.charges.length === chargesBefore);

  // ── Closed account: we don't cancel for the customer ────────────────────
  const co3 = await startCheckout(sub, "PRO", "month", "https://example.com/billing", fake);
  await settlePayment(await fake.verify(co3.reference));
  s = (await getSubscription(sub))!;
  await ddb.send(new UpdateCommand({ TableName: env.tableName, Key: profileKey, UpdateExpression: "SET #s = :pd", ExpressionAttributeNames: { "#s": "status" }, ExpressionAttributeValues: { ":pd": "PENDING_DELETION" } }));
  check("console flags a renewing plan on a closed account", subscriptionFlags(s, "PENDING_DELETION").some((f) => f.includes("closed")));
  let before = fake.charges.length;
  check("a closed account that didn't cancel still renews", (await renew(sub, later(s.currentPeriodEnd, 1), fake)) === "renewed" && fake.charges.length === before + 1);
  s = (await getSubscription(sub))!;
  await setCancelAtPeriodEnd(sub, true, "staff:written-request");
  before = fake.charges.length;
  check("once cancelled (customer or staff on request) it ends without a charge", (await renew(sub, later(s.currentPeriodEnd, 1), fake)) === "ended" && fake.charges.length === before);

  // ── Suspended account: held, not charged, not cancelled ─────────────────
  await ddb.send(new UpdateCommand({ TableName: env.tableName, Key: profileKey, UpdateExpression: "SET #s = :a", ExpressionAttributeNames: { "#s": "status" }, ExpressionAttributeValues: { ":a": "ACTIVE" } }));
  const co5 = await startCheckout(sub, "PRO", "month", "https://example.com/billing", fake);
  await settlePayment(await fake.verify(co5.reference));
  s = (await getSubscription(sub))!;
  await ddb.send(new UpdateCommand({ TableName: env.tableName, Key: profileKey, UpdateExpression: "SET #s = :x", ExpressionAttributeNames: { "#s": "status" }, ExpressionAttributeValues: { ":x": "SUSPENDED" } }));
  before = fake.charges.length;
  const heldAt = later(s.currentPeriodEnd, 1);
  check("a suspended account's renewal is held", (await renew(sub, heldAt, fake)) === "held" && fake.charges.length === before);
  const held = (await getSubscription(sub))!;
  check("held means still active and not cancelled, retried in a day", held.status === "active" && !held.cancelAtPeriodEnd && held.nextAttemptAt === later(heldAt.toISOString(), 24).toISOString(), { status: held.status, next: held.nextAttemptAt });
  await ddb.send(new UpdateCommand({ TableName: env.tableName, Key: profileKey, UpdateExpression: "SET #s = :a", ExpressionAttributeNames: { "#s": "status" }, ExpressionAttributeValues: { ":a": "ACTIVE" } }));
  await ddb.send(new UpdateCommand({ TableName: env.tableName, Key: { PK: `USER#${sub}`, SK: "SUBSCRIPTION" }, UpdateExpression: "REMOVE lockedUntil" }));
  // The hold lasted 20 days: the renewal starts now, not 20 days ago.
  const heldEnd = new Date(Date.now() - 20 * 86_400_000).toISOString();
  await ddb.send(new UpdateCommand({ TableName: env.tableName, Key: { PK: `USER#${sub}`, SK: "SUBSCRIPTION" }, UpdateExpression: "SET currentPeriodEnd = :e, nextAttemptAt = :e", ExpressionAttributeValues: { ":e": heldEnd } }));
  const resumed = await renew(sub, new Date(), fake);
  const startedAt = Date.parse((await getSubscription(sub))!.currentPeriodStart);
  check("reactivated weeks later it renews, starting from now", resumed === "renewed" && Math.abs(startedAt - Date.now()) < 120_000, { resumed, start: new Date(startedAt).toISOString() });
  await setCancelAtPeriodEnd(sub, true, "test");
  await renew(sub, later((await getSubscription(sub))!.currentPeriodEnd, 1), fake);

  // ── Pay as you go ───────────────────────────────────────────────────────
  await ddb.send(new UpdateCommand({ TableName: env.tableName, Key: profileKey, UpdateExpression: "SET #p = :f, balanceMicro = :b REMOVE purchasedMicro", ExpressionAttributeNames: { "#p": "plan" }, ExpressionAttributeValues: { ":f": "FREE", ":b": 2_000_000 } }));
  let refusedSmall = false;
  await startTopUp(sub, 3, "https://example.com/billing", fake).catch((e: { code?: string }) => (refusedSmall = e.code === "INVALID_AMOUNT"));
  check("a top-up below $5 is refused", refusedSmall);
  const top = await startTopUp(sub, 25, "https://example.com/billing", fake);
  const topTx = await fake.verify(top.reference);
  check("a top-up is a one-off charge of the amount", topTx.amount === 2500 && topTx.currency === "USD");
  check("the top-up settles", (await settlePayment(topTx)).applied);
  p = await profile();
  check("Free moves to Pay as you go; credit stacks on the balance", p.plan === "PAYG" && p.balanceMicro === 27_000_000 && p.purchasedMicro === 25_000_000, { plan: p.plan, balance: p.balanceMicro, purchased: p.purchasedMicro });
  check("the same top-up can't be applied twice", (await settlePayment(topTx)).reason === "already applied" && (await profile()).balanceMicro === 27_000_000);
  // Subscribing keeps the bought credit on top of the plan credit.
  const co6 = await startCheckout(sub, "PRO", "month", "https://example.com/billing", fake);
  await settlePayment(await fake.verify(co6.reference));
  p = await profile();
  check("subscribing keeps bought credit on top of plan credit", p.plan === "PRO" && p.balanceMicro === 45_000_000 && p.purchasedMicro === 25_000_000, { balance: p.balanceMicro, purchased: p.purchasedMicro });
  // Spend $30: the $20 plan credit goes first, then $10 of bought credit.
  await ddb.send(new UpdateCommand({ TableName: env.tableName, Key: profileKey, UpdateExpression: "SET balanceMicro = :b", ExpressionAttributeValues: { ":b": 15_000_000 } }));
  s = (await getSubscription(sub))!;
  await renew(sub, later(s.currentPeriodEnd, 1), fake);
  p = await profile();
  check("a renewal replaces plan credit but keeps unused bought credit", p.balanceMicro === 35_000_000 && p.purchasedMicro === 15_000_000, { balance: p.balanceMicro, purchased: p.purchasedMicro });
  await setCancelAtPeriodEnd(sub, true, sub);
  s = (await getSubscription(sub))!;
  await renew(sub, later(s.currentPeriodEnd, 1), fake);
  p = await profile();
  check("when the plan ends, bought credit stays and the account is on Pay as you go", p.plan === "PAYG" && p.balanceMicro === 15_000_000, { plan: p.plan, balance: p.balanceMicro });

  // ── Pending charge settled later ──────────────────────────────────────
  await ddb.send(new UpdateCommand({ TableName: env.tableName, Key: profileKey, UpdateExpression: "SET #s = :a", ExpressionAttributeNames: { "#s": "status" }, ExpressionAttributeValues: { ":a": "ACTIVE" } }));
  const co4 = await startCheckout(sub, "PRO", "month", "https://example.com/billing", fake);
  await settlePayment(await fake.verify(co4.reference));
  s = (await getSubscription(sub))!;
  fake.nextChargeStatus = "pending";
  const due = later(s.currentPeriodEnd, 1);
  check("a charge the bank hasn't confirmed yet waits", (await renew(sub, due, fake)) === "pending");
  const pendingRef = (await getSubscription(sub))!.pendingReference!;
  fake.txs.set(pendingRef, { ...fake.txs.get(pendingRef)!, status: "success" });
  await ddb.send(new UpdateCommand({ TableName: env.tableName, Key: { PK: `USER#${sub}`, SK: "SUBSCRIPTION" }, UpdateExpression: "REMOVE lockedUntil" }));
  const chargesNow = fake.charges.length;
  const settled = await renew(sub, later(s.currentPeriodEnd, 2), fake);
  check("once confirmed, the next run settles it without charging again", settled === "renewed" && fake.charges.length === chargesNow, { settled, charges: fake.charges.length - chargesNow });
} finally {
  const items = await ddb.send(new QueryCommand({ TableName: env.tableName, KeyConditionExpression: "PK = :pk", ExpressionAttributeValues: { ":pk": `USER#${sub}` } }));
  for (const i of items.Items ?? []) await ddb.send(new DeleteCommand({ TableName: env.tableName, Key: { PK: i.PK, SK: i.SK } }));
  for (const ref of fake.txs.keys()) {
    await ddb.send(new DeleteCommand({ TableName: env.tableName, Key: { PK: `PAYMENT#${ref}`, SK: "DONE" } }));
    await ddb.send(new DeleteCommand({ TableName: env.tableName, Key: { PK: `PAYREF#${ref}`, SK: "CHECKOUT" } }));
    await ddb.send(new DeleteCommand({ TableName: env.tableName, Key: { PK: `GRANT#paystack:${ref}`, SK: "GRANT" } }));
  }
}
console.log(fail.length ? `\nFAILED (${fail.length}): ${fail.join("; ")}` : "\nALL CHECKS PASSED");
process.exit(fail.length ? 1 : 0);

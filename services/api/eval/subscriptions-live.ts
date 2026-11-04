/**
 * Live test of the subscription engine against a real DynamoDB table (a throwaway one, created and
 * deleted by this script), with an in-memory stand-in for Bachs (no money moves):
 *   APP_SECRET_ARN=<dev app secret> AWS_REGION=us-east-1 npx tsx eval/subscriptions-live.ts
 * The real Bachs sandbox is covered by eval/bachs-live.ts.
 */
import { CreateTableCommand, DeleteTableCommand, DynamoDBClient, waitUntilTableExists } from "@aws-sdk/client-dynamodb";
import { GetCommand, PutCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import type { BachsCheckout, BachsCustomer, BachsPayment, BachsPaymentMethod, BachsRefund } from "../src/lib/bachs.js";

const TABLE = `codaq-subtest-${Date.now().toString(36)}`;
process.env.TABLE_NAME = TABLE;
const raw = new DynamoDBClient({});
await raw.send(
  new CreateTableCommand({
    TableName: TABLE,
    BillingMode: "PAY_PER_REQUEST",
    AttributeDefinitions: ["PK", "SK", "GSI1PK", "GSI1SK", "GSI2PK", "GSI2SK"].map((n) => ({ AttributeName: n, AttributeType: "S" })),
    KeySchema: [{ AttributeName: "PK", KeyType: "HASH" }, { AttributeName: "SK", KeyType: "RANGE" }],
    GlobalSecondaryIndexes: [1, 2].map((i) => ({ IndexName: `GSI${i}`, KeySchema: [{ AttributeName: `GSI${i}PK`, KeyType: "HASH" }, { AttributeName: `GSI${i}SK`, KeyType: "RANGE" }], Projection: { ProjectionType: "ALL" } })),
  }),
);
await waitUntilTableExists({ client: raw, maxWaitTime: 120 }, { TableName: TABLE });
const { ddb } = await import("../src/lib/db.js");
const { env } = await import("../src/lib/env.js");
const { Bachs } = await import("../src/lib/bachs.js");
const { checkCheckout, dueSubscriptions, getSubscription, renew: renewWith, setCancelAtPeriodEnd, settlePayment, startCheckout, startTopUp, subscriptionFlags } = await import("../src/lib/subscriptions.js");

const fail: string[] = [];
const check = (name: string, ok: boolean, detail?: unknown) => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail === undefined ? "" : `: ${JSON.stringify(detail).slice(0, 220)}`}`);
  if (!ok) fail.push(name);
};

/** Bachs stand-in: checkouts the test "pays", saved cards, and charges whose result it decides. */
class FakeBachs extends Bachs {
  charges: { reference: string; amount: string; currency: string; paymentMethodId: string; key: string }[] = [];
  nextChargeStatus: "succeeded" | "failed" | "processing" = "succeeded";
  checkouts = new Map<string, BachsCheckout & { saveCard: boolean; customerId: string }>();
  payments = new Map<string, BachsPayment>();
  cards: BachsPaymentMethod[] = [];
  byKey = new Map<string, BachsPayment>();
  n = 0;
  constructor() {
    super("sk_sandbox_fake");
  }
  override async createCustomer(i: { email: string }): Promise<BachsCustomer> {
    return { customer_id: "cust_fake", email: i.email };
  }
  override async createCheckout(i: { amountMinor: number; currency: string; customerId: string; reference: string; metadata: Record<string, string>; saveCard: boolean }) {
    const id = `chk_fake${++this.n}x`;
    const c = { checkout_id: id, checkout_url: `https://sandbox-checkout.bachs.io/c/${id}`, status: "open", amount: (i.amountMinor / 100).toFixed(2), currency: i.currency, reference: i.reference, metadata: i.metadata, customer: { id: i.customerId }, saveCard: i.saveCard, customerId: i.customerId };
    this.checkouts.set(id, c);
    return c;
  }
  /** The customer pays the checkout (optionally a different amount). */
  pay(ref: string, amount?: string) {
    const c = [...this.checkouts.values()].find((x) => x.reference === ref)!;
    const p: BachsPayment = { payment_id: `ch_fake${++this.n}`, status: "succeeded", amount: amount ?? c.amount!, currency: c.currency!, reference: ref, checkout_id: c.checkout_id, meta: c.metadata, fees: { amount: "0.00", currency: c.currency } };
    this.payments.set(p.payment_id, p);
    Object.assign(c, { status: "completed", charge: p });
    if (c.saveCard && !this.cards.some((x) => x.status === "active")) this.cards.push({ id: "pm_fake4081", customer_id: c.customerId, type: "card", card_brand: "visa", card_last4: "4081", card_exp_month: 12, card_exp_year: 2030, currency: "USD", status: "active", is_default: true });
  }
  override async getCheckout(id: string) {
    return this.checkouts.get(id)!;
  }
  override async getPayment(id: string) {
    return this.payments.get(id)!;
  }
  override async listCards() {
    return this.cards.filter((c) => c.status === "active");
  }
  override async charge(i: { paymentMethodId: string; amountMinor: number; currency: string; reference: string; metadata: Record<string, string> }, key: string) {
    const seen = this.byKey.get(key);
    if (seen) return seen; // Bachs idempotency: same key → same charge
    this.charges.push({ reference: i.reference, amount: (i.amountMinor / 100).toFixed(2), currency: i.currency, paymentMethodId: i.paymentMethodId, key });
    const p: BachsPayment = { payment_id: `ch_fake${++this.n}`, status: this.nextChargeStatus, amount: (i.amountMinor / 100).toFixed(2), currency: i.currency, reference: i.reference, meta: i.metadata, message: this.nextChargeStatus === "failed" ? "Insufficient funds" : "Successful" };
    this.payments.set(p.payment_id, p);
    this.byKey.set(key, p);
    return p;
  }
  override async refund(): Promise<BachsRefund> {
    throw new Error("not used");
  }
}
const renew = (sub: string, t: Date, f: FakeBachs) => renewWith(sub, t, f, []);
/** "Pay" a checkout and run the same check the return page runs. */
const paid = async (f: FakeBachs, ref: string, sub: string) => (f.pay(ref), checkCheckout(sub, ref, f));

const sub = `subtest-${Date.now().toString(36)}`;
const profileKey = { PK: `USER#${sub}`, SK: "PROFILE" };
const profile = () => ddb.send(new GetCommand({ TableName: env.tableName, Key: profileKey, ConsistentRead: true })).then((r) => r.Item!);
const later = (iso: string, hours: number) => new Date(Date.parse(iso) + hours * 3_600_000);
const waitIndex = () => new Promise((r) => setTimeout(r, 1500)); // GSI reads are eventually consistent
const fake = new FakeBachs();

await ddb.send(new PutCommand({ TableName: env.tableName, Item: { ...profileKey, type: "USER", sub, email: "success+subtest@simulator.amazonses.com", plan: "FREE", status: "ACTIVE", balanceMicro: 1_000_000, periodCreditsMicro: 0, reservedMicro: 0, activeGenerations: 0 } }));
try {
  // ── Pay as you go needs a plan first ──────────────────────────────────
  let freeRefused = false;
  await startTopUp(sub, 25, "https://example.com/billing", fake).catch((e: { code?: string }) => (freeRefused = e.code === "PAYG_NOT_AVAILABLE"));
  check("a Free account that never had a plan can't buy Pay as you go", freeRefused);

  // ── First payment ──────────────────────────────────────────────────────
  const co = await startCheckout(sub, "PRO", "month", "https://example.com/billing", fake);
  check("checkout returns Bachs's payment page", co.url.startsWith("https://sandbox-checkout.bachs.io/c/"));
  const tx = await paid(fake, co.reference, sub);
  check("the payment settles", tx.applied === true);
  let p = await profile();
  let s = (await getSubscription(sub))!;
  check("the account is on Pro with this period's credit plus what it already had", p.plan === "PRO" && p.balanceMicro === 20_000_000, { plan: p.plan, balance: p.balanceMicro });
  check("the card is saved for renewals", s.card?.paymentMethodId === "pm_fake4081" && s.card.last4 === "4081" && s.card.customerId === "cust_fake");
  check("the next charge is due at the period end", s.status === "active" && s.nextAttemptAt === s.currentPeriodEnd, { end: s.currentPeriodEnd });
  check("a second notice for the same payment changes nothing", (await settlePayment(tx, fake)).reason === "already applied" && (await profile()).balanceMicro === 20_000_000);
  let twice = "";
  await startCheckout(sub, "PRO", "month", "https://example.com/billing", fake).catch((e: { code?: string }) => (twice = e.code ?? ""));
  check("the same plan can't be paid twice in a period", twice === "ALREADY_SUBSCRIBED");
  await setCancelAtPeriodEnd(sub, true, sub);
  twice = "";
  await startCheckout(sub, "PRO", "month", "https://example.com/billing", fake).catch((e: { code?: string }) => (twice = e.code ?? ""));
  check("not even after cancelling renewal (Keep my plan instead)", twice === "ALREADY_SUBSCRIBED");
  await setCancelAtPeriodEnd(sub, false, sub);
  const co1b = await startCheckout(sub, "SCALE", "month", "https://example.com/billing", fake);
  fake.pay(co1b.reference, "1.00");
  const under = await checkCheckout(sub, co1b.reference, fake);
  check("an underpaid payment is refused", under.applied === false && (await getSubscription(sub))!.plan === "PRO", under);

  // ── Not due yet ────────────────────────────────────────────────────────
  await waitIndex();
  check("not in the renewal queue before the period ends", !(await dueSubscriptions(new Date())).includes(sub));

  // ── Renewal ────────────────────────────────────────────────────────────
  const firstEnd = s.currentPeriodEnd;
  await ddb.send(new UpdateCommand({ TableName: env.tableName, Key: profileKey, UpdateExpression: "SET balanceMicro = :b", ExpressionAttributeValues: { ":b": 3_000_000 } }));
  await waitIndex();
  check("due once the period ends", (await dueSubscriptions(later(firstEnd, 1))).includes(sub));
  check("renewal charges the saved card", (await renew(sub, later(firstEnd, 1), fake)) === "renewed" && fake.charges.length === 1, fake.charges);
  check("the charge is the plan price in USD, on the saved card", fake.charges[0]?.amount === "20.00" && fake.charges[0]?.currency === "USD" && fake.charges[0]?.paymentMethodId === "pm_fake4081");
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
  check("retries used new references and keys (no duplicate charge)", new Set(fake.charges.map((c) => c.key)).size === fake.charges.length, fake.charges.map((c) => c.reference));

  // ── Cancelled: ends at the period end, no charge ───────────────────────
  fake.nextChargeStatus = "succeeded";
  const co2 = await startCheckout(sub, "SCALE", "year", "https://example.com/billing", fake);
  await paid(fake, co2.reference, sub);
  s = (await getSubscription(sub))!;
  check("yearly Scale: charged the yearly price, 12 months of credit", s.amountMinor === 86400 && (await profile()).balanceMicro === 960_000_000, { amount: s.amountMinor });
  await setCancelAtPeriodEnd(sub, true, sub);
  const chargesBefore = fake.charges.length;
  await ddb.send(new UpdateCommand({ TableName: env.tableName, Key: { PK: `USER#${sub}`, SK: "SUBSCRIPTION" }, UpdateExpression: "REMOVE lockedUntil" }));
  check("a cancelled plan ends at the period end without a charge", (await renew(sub, later(s.currentPeriodEnd, 1), fake)) === "ended" && fake.charges.length === chargesBefore);

  // ── Closed account: we don't cancel for the customer ────────────────────
  const co3 = await startCheckout(sub, "PRO", "month", "https://example.com/billing", fake);
  await paid(fake, co3.reference, sub);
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
  await paid(fake, co5.reference, sub);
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
  const topCo = [...fake.checkouts.values()].find((c) => c.reference === top.reference)!;
  check("a top-up is a one-off checkout of the amount, card not saved", topCo.amount === "25.00" && topCo.currency === "USD" && !topCo.saveCard);
  const topTx = await paid(fake, top.reference, sub);
  check("the top-up settles", topTx.applied === true);
  p = await profile();
  check("Free moves to Pay as you go; credit stacks on the balance", p.plan === "PAYG" && p.balanceMicro === 27_000_000 && p.purchasedMicro === 25_000_000, { plan: p.plan, balance: p.balanceMicro, purchased: p.purchasedMicro });
  check("the same top-up can't be applied twice", (await settlePayment(topTx, fake)).reason === "already applied" && (await profile()).balanceMicro === 27_000_000);
  // Subscribing keeps the bought credit on top of the plan credit.
  const co6 = await startCheckout(sub, "PRO", "month", "https://example.com/billing", fake);
  await paid(fake, co6.reference, sub);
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
  await paid(fake, co4.reference, sub);
  s = (await getSubscription(sub))!;
  fake.nextChargeStatus = "processing";
  const due = later(s.currentPeriodEnd, 1);
  check("a charge the bank hasn't confirmed yet waits", (await renew(sub, due, fake)) === "pending");
  const pendingId = (await getSubscription(sub))!.pendingChargeId!;
  fake.payments.set(pendingId, { ...fake.payments.get(pendingId)!, status: "succeeded" });
  await ddb.send(new UpdateCommand({ TableName: env.tableName, Key: { PK: `USER#${sub}`, SK: "SUBSCRIPTION" }, UpdateExpression: "REMOVE lockedUntil" }));
  const chargesNow = fake.charges.length;
  const settled = await renew(sub, later(s.currentPeriodEnd, 2), fake);
  check("once confirmed, the next run settles it without charging again", settled === "renewed" && fake.charges.length === chargesNow, { settled, charges: fake.charges.length - chargesNow });

  // ── Lost answer (timeout / 5xx): never treated as declined, repeated with the same key ───────
  s = (await getSubscription(sub))!;
  fake.nextChargeStatus = "succeeded";
  const { BachsError } = await import("../src/lib/bachs.js");
  const real = fake.charge.bind(fake);
  let lost = true;
  fake.charge = (async (i: Parameters<FakeBachs["charge"]>[0], key: string) => {
    const p = await real(i, key); // the charge happens at Bachs…
    if (lost) {
      lost = false;
      throw new BachsError("timeout", 0, "NETWORK", true); // …but the answer never arrives
    }
    return p;
  }) as FakeBachs["charge"];
  const before2 = fake.charges.length;
  const unknown = await renew(sub, later(s.currentPeriodEnd, 1), fake);
  check("an unknown outcome waits instead of failing the renewal", unknown === "pending" && (await getSubscription(sub))!.status === "active", unknown);
  await ddb.send(new UpdateCommand({ TableName: env.tableName, Key: { PK: `USER#${sub}`, SK: "SUBSCRIPTION" }, UpdateExpression: "REMOVE lockedUntil" }));
  const recovered = await renew(sub, later(s.currentPeriodEnd, 2), fake);
  check("the next run repeats it with the same key: renewed, charged once", recovered === "renewed" && fake.charges.length === before2 + 1, { recovered, charges: fake.charges.length - before2 });
} finally {
  await raw.send(new DeleteTableCommand({ TableName: TABLE })).catch((e) => console.warn("table delete failed", (e as Error).name));
}
console.log(fail.length ? `\nFAILED (${fail.length}): ${fail.join("; ")}` : "\nALL CHECKS PASSED");
process.exit(fail.length ? 1 : 0);

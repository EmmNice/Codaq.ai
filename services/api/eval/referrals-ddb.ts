/**
 * Referral system against REAL DynamoDB (conditional writes, transactions, GSIs) on a throwaway
 * table, deleted afterwards. Exercises the real sign-up → subscribe → refund code paths.
 *   APP_SECRET_ARN=<dev app secret arn> npx tsx eval/referrals-ddb.ts
 */
import { CreateTableCommand, DeleteTableCommand, DynamoDBClient, waitUntilTableExists } from "@aws-sdk/client-dynamodb";
import { GetCommand, PutCommand, QueryCommand } from "@aws-sdk/lib-dynamodb";
import { purchasedCreditKept, REFERRAL_CODE_PATTERN } from "@codaq/core";

const region = process.env.AWS_REGION ?? "us-east-1";
const table = `codaq-reftest-${Date.now().toString(36)}`;
process.env.TABLE_NAME = table;
process.env.STAGE = "reftest";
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
  const refs = await import("../src/lib/referrals.js");
  const subs = await import("../src/lib/subscriptions.js");
  const T = table;
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

  const user = async (sub: string, extra: Record<string, unknown> = {}) =>
    ddb.send(new PutCommand({ TableName: T, Item: { PK: `USER#${sub}`, SK: "PROFILE", type: "USER", sub, email: `${sub}@example.com`, canonicalEmail: `${sub}@example.com`, plan: "FREE", status: "ACTIVE", balanceMicro: 5_000_000, reservedMicro: 0, activeGenerations: 0, periodCreditsMicro: 0, lifetimeSpendMicro: 0, lifetimeRawCostMicro: 0, promptCount: 0, signupIp: "41.58.1.10", createdAt: new Date().toISOString(), ...extra } }));
  const profile = async (sub: string) => (await ddb.send(new GetCommand({ TableName: T, Key: { PK: `USER#${sub}`, SK: "PROFILE" }, ConsistentRead: true }))).Item!;
  const referral = async (sub: string) => (await ddb.send(new GetCommand({ TableName: T, Key: { PK: `REFERRAL#${sub}`, SK: "REFERRAL" }, ConsistentRead: true }))).Item;
  const ledgerOf = async (sub: string, kind: string) => ((await ddb.send(new QueryCommand({ TableName: T, KeyConditionExpression: "PK = :pk AND begins_with(SK, :l)", ExpressionAttributeValues: { ":pk": `USER#${sub}`, ":l": "LEDGER#" } }))).Items ?? []).filter((e) => e.kind === kind);
  /** A real first subscription payment through settlePayment (what the Paystack webhook calls). */
  const subscribe = async (sub: string, reference: string, card = `${sub}`) => {
    await ddb.send(new PutCommand({ TableName: T, Item: { PK: `PAYREF#${reference}`, SK: "CHECKOUT", sub, plan: "PRO", interval: "month", currency: "USD", amountMinor: 2000, usdRate: 1, purpose: "subscribe" } }));
    // Bachs stand-in: the card the checkout saved (last 4 differs per "card" name).
    const last4 = String(Math.abs([...card].reduce((h, ch) => (h * 31 + ch.charCodeAt(0)) | 0, 7)) % 10000).padStart(4, "0");
    const client = { listCards: async () => [{ id: `pm_${card}`, card_brand: "visa", card_last4: last4, card_exp_month: 12, card_exp_year: 2030, is_default: true, created_at: new Date().toISOString() }] };
    return subs.settlePayment({ reference, chargeId: `ch_${reference}`, status: "success", rawStatus: "succeeded", amountMinor: 2000, currency: "USD", metadata: { purpose: "subscribe", sub }, paidAt: new Date().toISOString(), customerId: `cus_${sub}`, refundBasisMinor: 2000 } as never, client as never);
  };

  // ── Codes ──
  await user("alice", { plan: "PRO", signupIp: "102.89.1.1" });
  const codes = await Promise.all(Array.from({ length: 6 }, () => refs.ensureReferralCode("alice")));
  check("one unique code per account, even with parallel first requests", new Set(codes).size === 1 && REFERRAL_CODE_PATTERN.test(codes[0]!), codes);
  const code = codes[0]!;
  const owner = (await ddb.send(new GetCommand({ TableName: T, Key: { PK: `REFCODE#${code}`, SK: "CODE" } }))).Item;
  check("the code resolves to its owner", owner?.sub === "alice");
  await user("zed");
  check("another account gets a different code", (await refs.ensureReferralCode("zed")) !== code);

  // ── Sign-up with the link ──
  await user("bob", { signupIp: "105.112.9.9" });
  const rb = await refs.recordReferral({ refereeSub: "bob", refereeEmail: "bob.okafor@gmail.com", code: code.toLowerCase(), signupIp: "105.112.9.9", credited: true });
  check("a sign-up with the link is recorded as pending", rb?.status === "pending" && (await referral("bob"))?.referrerSub === "alice", rb);
  check("the referrer sees a masked email, not the address", (await referral("bob"))?.refereeEmailMasked === "b***r@gmail.com");
  check("a second code can't re-assign an account (first link wins)", (await refs.recordReferral({ refereeSub: "bob", refereeEmail: "bob.okafor@gmail.com", code: await refs.ensureReferralCode("zed"), credited: true })) === null && (await referral("bob"))?.referrerSub === "alice");
  check("you can't refer yourself", (await refs.recordReferral({ refereeSub: "alice", refereeEmail: "alice@example.com", code, credited: true })) === null);
  check("invalid or unknown codes are ignored", (await refs.recordReferral({ refereeSub: "x1", refereeEmail: "x@e.com", code: "<script>", credited: true })) === null && (await refs.recordReferral({ refereeSub: "x2", refereeEmail: "x@e.com", code: "ZZZZZZZZZZ", credited: true })) === null);
  await user("carol");
  const rc = await refs.recordReferral({ refereeSub: "carol", refereeEmail: "carol@example.com", code, credited: false });
  check("an email that had an account before is not eligible", rc?.status === "rejected" && rc.flags.includes("email_reused"), rc);

  // ── Pending until the first paid subscription ──
  const before = await profile("alice");
  check("nothing is credited at sign-up", before.balanceMicro === 5_000_000 && !(await ledgerOf("alice", "REFERRAL_CREDIT")).length);
  const s1 = await subscribe("bob", "ref-bob-1");
  const a1 = await profile("alice");
  check("the referred account's first paid subscription activates $10 automatically", s1.applied && (await referral("bob"))?.status === "active" && a1.balanceMicro === 15_000_000, { s1, bal: a1.balanceMicro, st: (await referral("bob"))?.status });
  check("it's recorded on the referrer's ledger as building credit", (await ledgerOf("alice", "REFERRAL_CREDIT")).length === 1);
  check("the referred customer's own plan was applied normally", (await profile("bob")).plan === "PRO");
  await subscribe("bob", "ref-bob-2");
  check("a later subscription (plan switch) pays nothing more", (await profile("alice")).balanceMicro === 15_000_000 && (await ledgerOf("alice", "REFERRAL_CREDIT")).length === 1);

  // ── One-time issuance under concurrency ──
  await user("dan", { signupIp: "105.112.7.7" });
  await refs.recordReferral({ refereeSub: "dan", refereeEmail: "dan@example.com", code, signupIp: "105.112.7.7", credited: true });
  const par = await Promise.all(Array.from({ length: 8 }, (_, i) => refs.activateReferral({ refereeSub: "dan", reference: `ref-dan-${i}` })));
  check("8 parallel activations pay exactly one reward", (await ledgerOf("alice", "REFERRAL_CREDIT")).length === 2 && (await profile("alice")).balanceMicro === 25_000_000, par);

  // ── Credit survives renewal and the end of the plan (it isn't plan credit) ──
  const pa = await profile("alice");
  await ledger.grantPlanCredits({ sub: "alice", plan: "PRO", creditsMicro: 20_000_000, source: "test", idempotencyKey: "renew-alice-1", purchasedKeptMicro: purchasedCreditKept(pa.purchasedMicro, pa.balanceMicro) });
  check("after a renewal the $20 earned is still there on top of plan credit", (await profile("alice")).balanceMicro === 40_000_000 && (await profile("alice")).purchasedMicro === 20_000_000, await profile("alice"));

  // ── Refund of the qualifying payment takes the reward back, once ──
  const rv = await refs.revokeReferralForPayment("ref-bob-1", "refund");
  check("a refund of the qualifying payment removes the $10", rv.revoked && (await referral("bob"))?.status === "revoked" && (await profile("alice")).balanceMicro === 30_000_000, rv);
  check("the same refund webhook again changes nothing", !(await refs.revokeReferralForPayment("ref-bob-1", "refund")).revoked && (await profile("alice")).balanceMicro === 30_000_000);
  check("a revoked referral can't be paid again", (await refs.activateReferral({ refereeSub: "bob", reference: "ref-bob-3" })).status === "revoked" && (await profile("alice")).balanceMicro === 30_000_000);

  // ── Fraud checks hold the reward for staff ──
  await user("eve", { signupIp: "102.89.1.1" }); // alice's own sign-up IP
  const re = await refs.recordReferral({ refereeSub: "eve", refereeEmail: "eve@example.com", code, signupIp: "102.89.1.1", credited: true });
  check("same sign-up IP as the referrer is flagged", Boolean(re?.flags.includes("same_ip")), re);
  await subscribe("eve", "ref-eve-1");
  check("…so on subscribing the reward waits for review instead of paying", (await referral("eve"))?.status === "review" && (await profile("alice")).balanceMicro === 30_000_000, (await referral("eve"))?.status);
  await wait(1500);
  const queue = await refs.referralReviewQueue();
  check("it appears in the staff review queue", queue.items.some((i) => i.refereeSub === "eve"), queue.items.map((i) => i.refereeSub));
  await refs.staffReferralAction("staff-1", "eve", "approve", "");
  check("staff approval pays it once and clears the queue", (await referral("eve"))?.status === "active" && (await profile("alice")).balanceMicro === 40_000_000 && !(await referral("eve"))?.GSI2PK);
  const again = await refs.staffReferralAction("staff-1", "eve", "approve", "").then(() => "ok", (e) => e.code);
  check("approving twice is refused", again === "NOT_IN_REVIEW", again);
  const conflict = await refs.staffReferralAction("alice", "eve", "revoke", "x").then(() => "ok", (e) => e.code);
  check("the referrer can't decide their own referral as staff", conflict === "CONFLICT_OF_INTEREST", conflict);

  // Same card: alice subscribes, then someone she referred pays with alice's card.
  await subscribe("alice", "ref-alice-sub", "card-alice");
  await user("fred", { signupIp: "105.112.3.3" });
  await refs.recordReferral({ refereeSub: "fred", refereeEmail: "fred@example.com", code, signupIp: "105.112.3.3", credited: true });
  const balBeforeFred = (await profile("alice")).balanceMicro;
  await subscribe("fred", "ref-fred-1", "card-alice");
  check("paying with the referrer's own card holds the reward for review", (await referral("fred"))?.status === "review" && (await referral("fred"))?.flags.includes("same_card") && (await profile("alice")).balanceMicro === balBeforeFred, await referral("fred"));
  await refs.staffReferralAction("staff-1", "fred", "reject", "self-referral");
  check("staff can reject a held referral (nothing paid)", (await referral("fred"))?.status === "rejected" && (await profile("alice")).balanceMicro === balBeforeFred);

  // Suspended referrer: reward held.
  await user("gina", { status: "SUSPENDED", signupIp: "1.1.1.1" });
  const gcode = await refs.ensureReferralCode("gina");
  await user("hal", { signupIp: "105.112.4.4" });
  await refs.recordReferral({ refereeSub: "hal", refereeEmail: "hal@example.com", code: gcode, signupIp: "105.112.4.4", credited: true });
  await subscribe("hal", "ref-hal-1");
  check("a suspended referrer's reward is held, not paid", (await referral("hal"))?.status === "review" && (await profile("gina")).balanceMicro === 5_000_000);

  // Spent credit, then a refund: balance to zero, shortfall recorded, never negative.
  await user("ivy", { signupIp: "105.112.5.5" });
  await refs.recordReferral({ refereeSub: "ivy", refereeEmail: "ivy@example.com", code: gcode.replace(/./, (c) => c), signupIp: "105.112.5.5", credited: true });
  await user("jon", { plan: "PRO", signupIp: "9.9.9.9", balanceMicro: 0 });
  const jcode = await refs.ensureReferralCode("jon");
  await user("kim", { signupIp: "105.112.6.6" });
  await refs.recordReferral({ refereeSub: "kim", refereeEmail: "kim@example.com", code: jcode, signupIp: "105.112.6.6", credited: true });
  await subscribe("kim", "ref-kim-1");
  const jp = await profile("jon");
  await ddb.send(new PutCommand({ TableName: T, Item: { ...jp, balanceMicro: 3_000_000 } })); // jon spent $7
  const rk = await refs.revokeReferralForPayment("ref-kim-1", "dispute");
  const jp2 = await profile("jon");
  check("a dispute after the credit was spent: balance to zero, $7 shortfall, never negative", rk.revoked && rk.takenMicro === 3_000_000 && rk.shortfallMicro === 7_000_000 && jp2.balanceMicro === 0, { rk, bal: jp2.balanceMicro });

  // ── Dashboard ──
  const dash = await refs.referralDashboard("alice");
  check("dashboard: link, sign-ups, pending and activated credit", dash.link === `https://getcodaq.com/signup?ref=${code}` && dash.totals.signups === 5 && dash.totals.active === 2 && dash.totals.earnedMicro === 20_000_000, dash.totals);
  check("dashboard never shows full emails", !JSON.stringify(dash).includes("bob.okafor@"));
}

main().catch(async (e) => {
  console.error(e);
  await raw.send(new DeleteTableCommand({ TableName: table })).catch(() => undefined);
  process.exit(1);
});

/**
 * Referral system against REAL DynamoDB (conditional writes, transactions, GSIs) on a throwaway
 * table, deleted afterwards. Exercises the real sign-up → subscribe → refund code paths.
 *
 * Rule: A invites B. B's $10 activates when B pays for a plan. A's $10 activates only when A is
 * on a paid plan AND B has paid (a sharer who already pays waits for the friend). A paying never
 * activates B's.
 *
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
  const BASE = 5_000_000;

  const user = async (sub: string, extra: Record<string, unknown> = {}) =>
    ddb.send(new PutCommand({ TableName: T, Item: { PK: `USER#${sub}`, SK: "PROFILE", type: "USER", sub, email: `${sub}@example.com`, canonicalEmail: `${sub}@example.com`, plan: "FREE", status: "ACTIVE", balanceMicro: BASE, reservedMicro: 0, activeGenerations: 0, periodCreditsMicro: 0, lifetimeSpendMicro: 0, lifetimeRawCostMicro: 0, promptCount: 0, signupIp: `105.112.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`, createdAt: new Date().toISOString(), ...extra } }));
  const profile = async (sub: string) => (await ddb.send(new GetCommand({ TableName: T, Key: { PK: `USER#${sub}`, SK: "PROFILE" }, ConsistentRead: true }))).Item!;
  const referral = async (sub: string) => (await ddb.send(new GetCommand({ TableName: T, Key: { PK: `REFERRAL#${sub}`, SK: "REFERRAL" }, ConsistentRead: true }))).Item;
  const credits = async (sub: string) => ((await ddb.send(new QueryCommand({ TableName: T, KeyConditionExpression: "PK = :pk AND begins_with(SK, :l)", ExpressionAttributeValues: { ":pk": `USER#${sub}`, ":l": "LEDGER#" } }))).Items ?? []).filter((e) => e.kind === "REFERRAL_CREDIT").length;
  /** Referral credit on the profile (plan credit from a subscription is separate). */
  const earned = async (sub: string) => Number((await profile(sub)).referralEarnedMicro ?? 0);
  /** A real first subscription payment through settlePayment (what the Bachs webhook calls). */
  const subscribe = async (sub: string, reference: string, card = `${sub}`) => {
    await ddb.send(new PutCommand({ TableName: T, Item: { PK: `PAYREF#${reference}`, SK: "CHECKOUT", sub, plan: "PRO", interval: "month", currency: "USD", amountMinor: 2000, usdRate: 1, purpose: "subscribe" } }));
    const last4 = String(Math.abs([...card].reduce((h, ch) => (h * 31 + ch.charCodeAt(0)) | 0, 7)) % 10000).padStart(4, "0");
    const client = { listCards: async () => [{ id: `pm_${card}`, card_brand: "visa", card_last4: last4, card_exp_month: 12, card_exp_year: 2030, is_default: true, created_at: new Date().toISOString() }] };
    return subs.settlePayment({ reference, chargeId: `ch_${reference}`, status: "success", rawStatus: "succeeded", amountMinor: 2000, currency: "USD", metadata: { purpose: "subscribe", sub }, paidAt: new Date().toISOString(), customerId: `cus_${sub}`, refundBasisMinor: 2000 } as never, client as never);
  };

  // ── Codes ──
  await user("alice");
  const codes = await Promise.all(Array.from({ length: 6 }, () => refs.ensureReferralCode("alice")));
  check("one unique code per account, even with parallel first requests", new Set(codes).size === 1 && REFERRAL_CODE_PATTERN.test(codes[0]!), codes);
  const code = codes[0]!;
  await user("zed");
  check("another account gets a different code", (await refs.ensureReferralCode("zed")) !== code);

  // ── A invites B: both pending ──
  await user("bob");
  const rb = await refs.recordReferral({ refereeSub: "bob", refereeEmail: "bob.okafor@gmail.com", code: code.toLowerCase(), signupIp: "105.112.9.9", credited: true });
  check("sign-up with the link: both people's $10 are pending", rb?.referrer.status === "pending" && rb?.referee.status === "pending", rb);
  check("the referrer sees a masked email", rb?.refereeEmailMasked === "b***r@gmail.com");
  check("a second code can't re-assign an account (first link wins)", (await refs.recordReferral({ refereeSub: "bob", refereeEmail: "bob.okafor@gmail.com", code: await refs.ensureReferralCode("zed"), credited: true })) === null && (await referral("bob"))?.referrerSub === "alice");
  check("you can't refer yourself", (await refs.recordReferral({ refereeSub: "alice", refereeEmail: "alice@example.com", code, credited: true })) === null);
  check("invalid or unknown codes are ignored", (await refs.recordReferral({ refereeSub: "x1", refereeEmail: "x@e.com", code: "<script>", credited: true })) === null && (await refs.recordReferral({ refereeSub: "x2", refereeEmail: "x@e.com", code: "ZZZZZZZZZZ", credited: true })) === null);
  await user("carol");
  const rc = await refs.recordReferral({ refereeSub: "carol", refereeEmail: "carol@example.com", code, credited: false });
  check("an email that had an account before: neither reward is eligible", rc?.referrer.status === "rejected" && rc?.referee.status === "rejected", rc);
  check("nothing is credited at sign-up", (await earned("alice")) === 0 && (await earned("bob")) === 0);

  // ── B pays: only B's $10 activates ──
  const s1 = await subscribe("bob", "ref-bob-1");
  const r1 = await referral("bob");
  check("B subscribes → B's own $10 activates", s1.applied && r1?.referee.status === "active" && (await earned("bob")) === 10_000_000 && (await credits("bob")) === 1, { s1, r1 });
  check("…and A's $10 stays pending (A isn't on a paid plan)", r1?.referrer.status === "pending" && (await earned("alice")) === 0 && (await profile("alice")).balanceMicro === BASE, r1?.referrer);
  await subscribe("bob", "ref-bob-2");
  check("B paying again (plan switch) pays nothing more", (await earned("bob")) === 10_000_000 && (await credits("bob")) === 1 && (await earned("alice")) === 0);

  // ── A pays: A's $10 for B activates (B already paid); A's $10 for D waits for D ──
  await user("dan");
  await refs.recordReferral({ refereeSub: "dan", refereeEmail: "dan@example.com", code, signupIp: "105.112.7.7", credited: true });
  await subscribe("alice", "ref-alice-1");
  check("A subscribes after B paid → A's $10 for B activates", (await referral("bob"))?.referrer.status === "active", (await referral("bob"))?.referrer);
  check("…but A's $10 for D waits, because D hasn't paid (and D's own stays pending)", (await referral("dan"))?.referrer.status === "pending" && (await referral("dan"))?.referee.status === "pending" && (await earned("dan")) === 0, await referral("dan"));
  check("A earned exactly $10 so far", (await earned("alice")) === 10_000_000 && (await credits("alice")) === 1);

  // ── A already pays: a friend's sign-up activates nothing; the friend paying activates both ──
  await user("erin");
  const re = await refs.recordReferral({ refereeSub: "erin", refereeEmail: "erin@example.com", code, signupIp: "105.112.11.11", credited: true });
  check("a paying sharer: nothing activates when the friend only signs up", re?.referrer.status === "pending" && re?.referee.status === "pending" && (await earned("alice")) === 10_000_000, re);
  await subscribe("erin", "ref-erin-1");
  check("the friend pays → the friend's $10 and the paying sharer's $10 both activate", (await referral("erin"))?.referee.status === "active" && (await referral("erin"))?.referrer.status === "active" && (await earned("erin")) === 10_000_000 && (await earned("alice")) === 20_000_000, await referral("erin"));
  await subscribe("dan", "ref-dan-1");
  check("D pays later → D's $10 and A's $10 for D activate", (await referral("dan"))?.referee.status === "active" && (await referral("dan"))?.referrer.status === "active" && (await earned("alice")) === 30_000_000);

  // ── One-time issuance under concurrency ──
  await user("fay");
  await refs.recordReferral({ refereeSub: "fay", refereeEmail: "fay@example.com", code: await refs.ensureReferralCode("zed"), signupIp: "105.112.12.12", credited: true });
  await Promise.all(Array.from({ length: 8 }, (_, i) => refs.activateReferral({ refereeSub: "fay", reference: `ref-fay-${i}` })));
  check("8 parallel activations of one person's reward pay it exactly once", (await credits("fay")) === 1 && (await earned("fay")) === 10_000_000 && (await earned("zed")) === 0, await referral("fay"));

  // ── Credit survives renewal (it isn't plan credit) ──
  const pa = await profile("alice");
  await ledger.grantPlanCredits({ sub: "alice", plan: "PRO", creditsMicro: 20_000_000, source: "test", idempotencyKey: "renew-alice-1", purchasedKeptMicro: purchasedCreditKept(pa.purchasedMicro, pa.balanceMicro) });
  check("after a renewal the referral credit is still there on top of plan credit", Number((await profile("alice")).purchasedMicro) >= 30_000_000, (await profile("alice")).purchasedMicro);

  // ── Refund of one person's payment only takes back that person's reward ──
  const aliceBefore = (await profile("alice")).balanceMicro;
  const rv = await refs.revokeReferralForPayment("ref-bob-1", "refund");
  check("refund of B's payment removes B's $10 and A's $10 for B (it needed B's payment)", rv.revoked && (await referral("bob"))?.referee.status === "revoked" && (await referral("bob"))?.referrer.status === "revoked" && (await profile("alice")).balanceMicro === aliceBefore - 10_000_000, { rv, r: await referral("bob") });
  check("…A's other rewards are untouched", (await referral("dan"))?.referrer.status === "active" && (await referral("erin"))?.referrer.status === "active");
  check("the same refund webhook again changes nothing", !(await refs.revokeReferralForPayment("ref-bob-1", "refund")).revoked);
  check("a revoked reward can't be paid again", (await refs.activateReferral({ refereeSub: "bob", reference: "ref-bob-9" })).status === "revoked");
  const ra = await refs.revokeReferralForPayment("ref-alice-1", "dispute");
  check("a dispute on A's payment removes A's remaining rewards it unlocked, nothing of the friends' own", ra.count >= 1 && (await referral("dan"))?.referrer.status === "revoked" && (await referral("dan"))?.referee.status === "active" && (await referral("erin"))?.referee.status === "active", ra);

  // ── Fraud checks hold a reward for staff ──
  await user("gus", { signupIp: "102.89.1.1" });
  const gcode = await refs.ensureReferralCode("gus");
  await user("hal", { signupIp: "102.89.1.1" }); // gus's own sign-up IP
  const rh = await refs.recordReferral({ refereeSub: "hal", refereeEmail: "hal@example.com", code: gcode, signupIp: "102.89.1.1", credited: true });
  check("same sign-up IP as the referrer is flagged", Boolean(rh?.flags.includes("same_ip")), rh);
  await subscribe("hal", "ref-hal-1");
  check("…so when they subscribe their reward waits for review instead of paying", (await referral("hal"))?.referee.status === "review" && (await earned("hal")) === 0);
  await wait(1500);
  check("it appears in the staff review queue", (await refs.referralReviewQueue()).items.some((i) => i.refereeSub === "hal"));
  await refs.staffReferralAction("staff-1", "hal", "approve", "", "referee");
  check("staff approval pays that one reward once and clears the queue", (await referral("hal"))?.referee.status === "active" && (await earned("hal")) === 10_000_000 && !(await referral("hal"))?.GSI2PK);
  const again = await refs.staffReferralAction("staff-1", "hal", "approve", "", "referee").then(() => "ok", (e) => e.code);
  check("approving twice is refused", again === "NOT_IN_REVIEW", again);
  const conflict = await refs.staffReferralAction("gus", "hal", "revoke", "x").then(() => "ok", (e) => e.code);
  check("the referrer can't decide their own referral as staff", conflict === "CONFLICT_OF_INTEREST", conflict);

  // Same card on both accounts = one person.
  await user("ivy");
  const icode = await refs.ensureReferralCode("ivy");
  await subscribe("ivy", "ref-ivy-1", "shared-card");
  await user("jon");
  await refs.recordReferral({ refereeSub: "jon", refereeEmail: "jon@example.com", code: icode, signupIp: "105.112.20.20", credited: true });
  await subscribe("jon", "ref-jon-1", "shared-card");
  check("paying with the referrer's own card holds the new account's reward for review", (await referral("jon"))?.referee.status === "review" && (await referral("jon"))?.referee.flags?.includes("same_card") && (await earned("jon")) === 0, await referral("jon"));
  await refs.staffReferralAction("staff-1", "jon", "reject", "self-referral", "referee");
  check("staff can reject a held reward (nothing paid)", (await referral("jon"))?.referee.status === "rejected" && (await earned("jon")) === 0);

  // Suspended referrer: their reward is held.
  await user("kay", { status: "SUSPENDED" });
  const kcode = await refs.ensureReferralCode("kay");
  await user("leo");
  await refs.recordReferral({ refereeSub: "leo", refereeEmail: "leo@example.com", code: kcode, signupIp: "105.112.21.21", credited: true });
  await subscribe("leo", "ref-leo-1");
  check("a suspended referrer: the friend's reward is held for review", (await referral("leo"))?.referee.status === "review" && (await earned("leo")) === 0);

  // Farming: a paying sharer creating free accounts earns nothing (each friend must pay).
  await user("mia");
  const mcode = await refs.ensureReferralCode("mia");
  await subscribe("mia", "ref-mia-1");
  for (let i = 0; i < 5; i++) {
    await user(`farm${i}`);
    await refs.recordReferral({ refereeSub: `farm${i}`, refereeEmail: `farm${i}@example.com`, code: mcode, signupIp: `105.113.${i}.1`, credited: true });
  }
  check("free accounts made from a paying sharer's link earn the sharer nothing", (await earned("mia")) === 0);

  // Spent credit, then a refund: balance to zero, shortfall recorded, never negative.
  await user("ned");
  const ncode = await refs.ensureReferralCode("ned");
  await user("ola");
  await refs.recordReferral({ refereeSub: "ola", refereeEmail: "ola@example.com", code: ncode, signupIp: "105.112.22.22", credited: true });
  await subscribe("ola", "ref-ola-1");
  const op = await profile("ola");
  await ddb.send(new PutCommand({ TableName: T, Item: { ...op, balanceMicro: 3_000_000 } }));
  const ro = await refs.revokeReferralForPayment("ref-ola-1", "dispute");
  check("a dispute after the credit was spent: balance to zero, $7 shortfall, never negative", ro.revoked && ro.takenMicro === 3_000_000 && ro.shortfallMicro === 7_000_000 && (await profile("ola")).balanceMicro === 0, ro);

  // ── Dashboards show each person's own reward ──
  const dash = await refs.referralDashboard("gus");
  check("sharer dashboard: link, sign-ups and pending (gus isn't paying)", dash.link === `https://getcodaq.com/signup?ref=${gcode}` && dash.totals.signups === 1 && dash.totals.pending === 1 && dash.totals.earnedMicro === 0, dash.totals);
  const dd = await refs.referralDashboard("dan");
  void dd;
  const df = await refs.referralDashboard("farm0");
  check("the new account's dashboard shows its own $10 as pending until it pays", df.welcome?.status === "pending" && /when you subscribe/.test(df.welcome.statusText), df.welcome);
  check("dashboards never show full emails", !JSON.stringify(await refs.referralDashboard("alice")).includes("bob.okafor@"));
}

main().catch(async (e) => {
  console.error(e);
  await raw.send(new DeleteTableCommand({ TableName: table })).catch(() => undefined);
  process.exit(1);
});

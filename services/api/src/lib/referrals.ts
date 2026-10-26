/**
 * Referral tracking and rewards (rules in @codaq/core referrals.ts).
 *
 * Items:
 *   REFCODE#<code> / CODE            → owner sub (codes are unique: conditional put)
 *   REFERRAL#<refereeSub> / REFERRAL → the one referral a new account can have
 *        GSI1PK REFERRER#<referrerSub> (the referrer's dashboard), GSI2PK REFREVIEW (staff queue)
 *   REFPAY#<reference> / REF#<referee> → referrals a payment activated (refund/dispute revokes)
 *   GRANT#referral:<refereeSub>      → the reward was paid; it can never be paid again
 *
 * Both people get the reward (sharer and new account), activated together when either one has a
 * paid subscription. The credit is added like bought credit (balance + purchasedMicro), so renewals and the end of a
 * plan don't wipe it. It can only be spent on building: Codaq has no cash-out, and refunds only
 * ever return a card payment, never balance.
 */
import { GetCommand, PutCommand, QueryCommand, TransactWriteCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import {
  activeRestriction,
  keys,
  maskEmail,
  newReferralCode,
  normalizeReferralCode,
  REFERRAL,
  referralLink,
  referralStatusText,
  type ReferralFlag,
  type ReferralStatus,
} from "@codaq/core";
import { audit } from "./audit.js";
import { ddb, isConditionalFailure, nowIso, ttlIn } from "./db.js";
import { env } from "./env.js";
import { HttpError } from "./http.js";
import { getProfile, ledgerItem } from "./ledger.js";
import { notify } from "./notifications.js";
import { DAY, hit } from "./rate.js";
import { securityAlert, signal } from "./security.js";

export interface Referral {
  refereeSub: string;
  referrerSub: string;
  refereeEmailMasked: string;
  status: ReferralStatus;
  flags: ReferralFlag[];
  rewardMicro: number;
  createdAt: string;
  qualifiedAt?: string;
  activatedAt?: string;
  revokedAt?: string;
  qualifyingReference?: string;
  shortfallMicro?: number;
  refereeShortfallMicro?: number;
  /** Whose subscription activated it. */
  triggeredBy?: "referee" | "referrer";
  decidedBy?: string;
  note?: string;
}

const refKey = (refereeSub: string) => ({ PK: `REFERRAL#${refereeSub}`, SK: "REFERRAL" });
const codeKey = (code: string) => ({ PK: `REFCODE#${code}`, SK: "CODE" });
const payKey = (reference: string, refereeSub: string) => ({ PK: `REFPAY#${reference}`, SK: `REF#${refereeSub}` });

async function getReferral(refereeSub: string): Promise<Referral | null> {
  const r = await ddb.send(new GetCommand({ TableName: env.tableName, Key: refKey(refereeSub), ConsistentRead: true }));
  return (r.Item as Referral | undefined) ?? null;
}

/** The account's referral code, created on first use. Unique across Codaq. */
export async function ensureReferralCode(sub: string): Promise<string> {
  const profile = (await getProfile(sub)) as (Awaited<ReturnType<typeof getProfile>> & { referralCode?: string }) | null;
  if (!profile) throw new HttpError(404, "NOT_FOUND");
  if (profile.referralCode) return profile.referralCode;
  for (let attempt = 0; attempt < 5; attempt++) {
    const code = newReferralCode();
    try {
      await ddb.send(
        new TransactWriteCommand({
          TransactItems: [
            { Put: { TableName: env.tableName, Item: { ...codeKey(code), sub, createdAt: nowIso() }, ConditionExpression: "attribute_not_exists(PK)" } },
            { Update: { TableName: env.tableName, Key: keys.user(sub), UpdateExpression: "SET referralCode = :c", ConditionExpression: "attribute_exists(PK) AND attribute_not_exists(referralCode)", ExpressionAttributeValues: { ":c": code } } },
          ],
        }),
      );
      return code;
    } catch (e) {
      if (!isConditionalFailure(e)) throw e;
      // Either the code was taken (try another) or a parallel request already set one (use it).
      const again = (await getProfile(sub)) as { referralCode?: string } | null;
      if (again?.referralCode) return again.referralCode;
    }
  }
  throw new Error("Could not create a referral code.");
}

/**
 * Called once the new account exists (Cognito post-confirmation). Never throws into sign-up: a
 * referral problem must not stop someone joining.
 */
export async function recordReferral(input: { refereeSub: string; refereeEmail: string; code: unknown; signupIp?: string; credited: boolean }): Promise<Referral | null> {
  const code = normalizeReferralCode(input.code);
  if (!code) return null;
  const owner = (await ddb.send(new GetCommand({ TableName: env.tableName, Key: codeKey(code) }))).Item;
  const referrerSub = owner?.sub as string | undefined;
  if (!referrerSub || referrerSub === input.refereeSub) return null;
  const referrer = await getProfile(referrerSub);
  if (!referrer) return null;

  const flags: ReferralFlag[] = [];
  let status: ReferralStatus = "pending";
  // The email (or a variant of it) already had an account: a recycled sign-up isn't a new customer.
  if (!input.credited) {
    flags.push("email_reused");
    status = "rejected";
  }
  const referrerIp = (referrer as { signupIp?: string }).signupIp;
  if (input.signupIp && referrerIp && input.signupIp === referrerIp) flags.push("same_ip");
  if ((await hit("REFERRAL_SIGNUP", referrerSub, DAY).catch(() => 0)) > REFERRAL.maxSignupsPerDay) flags.push("many_signups");

  const now = nowIso();
  const item: Referral & Record<string, unknown> = {
    ...refKey(input.refereeSub),
    type: "REFERRAL",
    refereeSub: input.refereeSub,
    referrerSub,
    refereeEmailMasked: maskEmail(input.refereeEmail.toLowerCase()),
    status,
    flags,
    rewardMicro: REFERRAL.rewardMicro,
    createdAt: now,
    code,
    GSI1PK: `REFERRER#${referrerSub}`,
    GSI1SK: now,
  };
  try {
    await ddb.send(new PutCommand({ TableName: env.tableName, Item: item, ConditionExpression: "attribute_not_exists(PK)" }));
  } catch (e) {
    if (isConditionalFailure(e)) return null; // already referred: the first link wins
    throw e;
  }
  if (flags.length) void signal({ kind: "referral_abuse", sub: referrerSub, ip: input.signupIp, note: flags.join(","), details: { refereeSub: input.refereeSub }, recordOnly: true });
  if (status === "pending") {
    const usd = REFERRAL.rewardMicro / 1e6;
    await notify(referrerSub, { kind: "system", title: "Someone joined with your referral link", body: `${item.refereeEmailMasked} signed up. You each get $${usd} in building credit as soon as either of you subscribes to a paid plan.`, url: "/settings?tab=referrals" });
    await notify(input.refereeSub, { kind: "system", title: `Welcome: $${usd} is waiting for you`, body: `You joined with a friend's link. You both get $${usd} in building credit as soon as either of you subscribes to a paid plan.`, url: "/settings?tab=referrals" });
    // The sharer already pays for a plan: both rewards can activate now.
    const { getSubscription } = await import("./subscriptions.js");
    const theirs = await getSubscription(referrerSub).catch(() => null);
    if (theirs?.status === "active" && theirs.lastPaidReference) {
      const r = await qualify(input.refereeSub, { reference: theirs.lastPaidReference, triggeredBy: "referrer" }).catch((e) => (console.error("referral activation failed", e), null));
      if (r) item.status = r.status ?? item.status;
    }
  }
  return item;
}

/**
 * A paid subscription payment succeeded (settlePayment, purpose "subscribe"). The payer may be a
 * referred account, a sharer, or both: every pending referral they're part of qualifies.
 */
export async function onPaidSubscription(input: { sub: string; reference: string; cardSignature?: string }): Promise<{ asReferee: ReferralStatus | null; asReferrer: number }> {
  const asReferee = (await qualify(input.sub, { reference: input.reference, cardSignature: input.cardSignature, triggeredBy: "referee" })).status;
  let asReferrer = 0;
  for (const r of await referralsBy(input.sub)) {
    if (r.status !== "pending") continue;
    const out = await qualify(r.refereeSub, { reference: input.reference, cardSignature: input.cardSignature, triggeredBy: "referrer" }).catch((e) => (console.error("referral activation failed", e), null));
    if (out?.status === "active" || out?.status === "review") asReferrer++;
  }
  return { asReferee, asReferrer };
}

/** Kept for callers that only know the referred account (same as onPaidSubscription for it). */
export async function activateReferral(input: { refereeSub: string; reference: string; cardSignature?: string }) {
  return qualify(input.refereeSub, { reference: input.reference, cardSignature: input.cardSignature, triggeredBy: "referee" });
}

/** One referral qualified: activate both rewards once, or hold them for staff review. */
async function qualify(refereeSub: string, input: { reference: string; cardSignature?: string; triggeredBy: "referee" | "referrer" }): Promise<{ status: ReferralStatus | null }> {
  const r = await getReferral(refereeSub);
  if (!r || r.status !== "pending") return { status: r?.status ?? null };
  const flags = new Set<ReferralFlag>(r.flags ?? []);
  const [referrer, referee] = await Promise.all([getProfile(r.referrerSub), getProfile(refereeSub)]);
  if (!referrer || !referee) return { status: null };
  const inactive = (p: NonNullable<typeof referrer>) => p.status !== "ACTIVE" || activeRestriction(p as never) === "restricted";
  if (inactive(referrer) || inactive(referee)) flags.add("referrer_inactive");
  else flags.delete("referrer_inactive");
  // The same card paying on "both sides" is one person.
  if (input.cardSignature) {
    const { cardIdentity, getSubscription } = await import("./subscriptions.js");
    const other = await getSubscription(input.triggeredBy === "referee" ? r.referrerSub : refereeSub).catch(() => null);
    if (cardIdentity(other?.card) === input.cardSignature) flags.add("same_card");
  }
  if ((await hit("REFERRAL_ACTIVATE", r.referrerSub, 30 * DAY).catch(() => 0)) > REFERRAL.maxActivationsPer30Days) flags.add("activation_cap");
  if (input.triggeredBy === "referrer" && (await hit("REFERRAL_SHARER_TRIGGER", r.referrerSub, 30 * DAY).catch(() => 0)) > REFERRAL.maxSharerTriggeredPer30Days) flags.add("activation_cap");
  await ddb.send(new PutCommand({ TableName: env.tableName, Item: { ...payKey(input.reference, refereeSub), refereeSub, createdAt: nowIso(), ttl: ttlIn((REFERRAL.clawbackDays + 30) * 86400) } }));
  const qualifiedAt = nowIso();

  if (flags.size) {
    try {
      await ddb.send(
        new UpdateCommand({
          TableName: env.tableName,
          Key: refKey(refereeSub),
          UpdateExpression: "SET #s = :review, flags = :f, qualifiedAt = :q, qualifyingReference = :ref, triggeredBy = :t, GSI2PK = :g, GSI2SK = :q",
          ConditionExpression: "#s = :pending",
          ExpressionAttributeNames: { "#s": "status" },
          ExpressionAttributeValues: { ":review": "review", ":pending": "pending", ":f": [...flags], ":q": qualifiedAt, ":ref": input.reference, ":t": input.triggeredBy, ":g": "REFREVIEW" },
        }),
      );
    } catch (e) {
      if (isConditionalFailure(e)) return { status: (await getReferral(refereeSub))?.status ?? null };
      throw e;
    }
    void signal({ kind: "referral_abuse", sub: r.referrerSub, note: [...flags].join(","), details: { refereeSub, reference: input.reference, triggeredBy: input.triggeredBy }, recordOnly: true });
    await securityAlert({ kind: "referral_review", severity: "low", subject: `user:${r.referrerSub}`, sub: r.referrerSub, review: true, summary: `A referral reward is waiting for review (${[...flags].join(", ")}). Approve or reject it in Console → Users → Referrals.` }).catch(() => undefined);
    for (const who of [r.referrerSub, refereeSub]) {
      await notify(who, { kind: "system", title: "Your referral reward is being checked", body: `A subscription qualified your referral. We're doing a quick check before the $${REFERRAL.rewardMicro / 1e6} is added.`, url: "/settings?tab=referrals" });
    }
    return { status: "review" };
  }
  const ok = await creditReferrer(refereeSub, "pending", { qualifiedAt, reference: input.reference, triggeredBy: input.triggeredBy, by: "system" });
  return { status: ok ? "active" : ((await getReferral(refereeSub))?.status ?? null) };
}

/** Pays the reward, exactly once (GRANT lock), from `from` to "active". */
async function creditReferrer(refereeSub: string, from: "pending" | "review", opts: { qualifiedAt?: string; reference?: string; triggeredBy?: "referee" | "referrer"; by: string }): Promise<boolean> {
  const r = await getReferral(refereeSub);
  if (!r || r.status !== from) return false;
  const now = nowIso();
  try {
    await ddb.send(
      new TransactWriteCommand({
        TransactItems: [
          {
            Update: {
              TableName: env.tableName,
              Key: refKey(refereeSub),
              UpdateExpression: `SET #s = :active, activatedAt = :now, decidedBy = :by${opts.qualifiedAt ? ", qualifiedAt = :q" : ""}${opts.reference ? ", qualifyingReference = :ref" : ""}${opts.triggeredBy ? ", triggeredBy = :t" : ""} REMOVE GSI2PK, GSI2SK`,
              ConditionExpression: "#s = :from",
              ExpressionAttributeNames: { "#s": "status" },
              ExpressionAttributeValues: { ":active": "active", ":from": from, ":now": now, ":by": opts.by, ...(opts.qualifiedAt ? { ":q": opts.qualifiedAt } : {}), ...(opts.reference ? { ":ref": opts.reference } : {}), ...(opts.triggeredBy ? { ":t": opts.triggeredBy } : {}) },
            },
          },
          { Put: { TableName: env.tableName, Item: { PK: `GRANT#referral:${refereeSub}`, SK: "GRANT", referrerSub: r.referrerSub, createdAt: now }, ConditionExpression: "attribute_not_exists(PK)" } },
          {
            Update: {
              TableName: env.tableName,
              Key: keys.user(r.referrerSub),
              // Like bought credit: kept on top of plan credit at renewals and after a plan ends.
              UpdateExpression: "SET updatedAt = :now ADD balanceMicro :c, purchasedMicro :c, referralEarnedMicro :c",
              ConditionExpression: "attribute_exists(PK)",
              ExpressionAttributeValues: { ":c": r.rewardMicro, ":now": now },
            },
          },
          { Put: { TableName: env.tableName, Item: ledgerItem(r.referrerSub, "REFERRAL_CREDIT", r.rewardMicro, { source: `referral:${refereeSub}`, note: `Referral reward: ${r.refereeEmailMasked} joined with your link` }) } },
          {
            Update: {
              TableName: env.tableName,
              Key: keys.user(refereeSub),
              UpdateExpression: "SET updatedAt = :now ADD balanceMicro :c, purchasedMicro :c, referralEarnedMicro :c",
              ConditionExpression: "attribute_exists(PK)",
              ExpressionAttributeValues: { ":c": r.rewardMicro, ":now": now },
            },
          },
          { Put: { TableName: env.tableName, Item: ledgerItem(refereeSub, "REFERRAL_CREDIT", r.rewardMicro, { source: `referral:${refereeSub}`, note: "Referral reward: you joined with a friend's link" }) } },
        ],
      }),
    );
  } catch (e) {
    if (isConditionalFailure(e)) return false;
    throw e;
  }
  await audit({ actor: opts.by, action: "REFERRAL_REWARD_ACTIVATED", target: r.referrerSub, details: { refereeSub, rewardMicro: r.rewardMicro, reference: opts.reference ?? r.qualifyingReference } });
  const usd = r.rewardMicro / 1e6;
  await notify(r.referrerSub, { kind: "system", title: `$${usd} referral credit added`, body: `Your referral with ${r.refereeEmailMasked} qualified, so $${usd} of building credit is now in your balance (they got $${usd} too).`, url: "/settings?tab=referrals" });
  await notify(refereeSub, { kind: "system", title: `$${usd} referral credit added`, body: `Your referral qualified, so $${usd} of building credit is now in your balance (your friend got $${usd} too).`, url: "/settings?tab=referrals" });
  return true;
}

/**
 * Takes an active reward back (the qualifying payment was refunded or disputed, or staff revoked
 * it). Never below a zero balance: what was already spent is recorded as a shortfall.
 */
export async function revokeReferral(refereeSub: string, by: string, reason: string): Promise<{ revoked: boolean; takenMicro?: number; shortfallMicro?: number }> {
  for (let attempt = 0; attempt < 4; attempt++) {
    const r = await getReferral(refereeSub);
    if (!r) return { revoked: false };
    if (r.status === "pending" || r.status === "review") {
      // Not paid yet: just close it.
      try {
        await ddb.send(new UpdateCommand({ TableName: env.tableName, Key: refKey(refereeSub), UpdateExpression: "SET #s = :rej, decidedBy = :by, note = :n, revokedAt = :now REMOVE GSI2PK, GSI2SK", ConditionExpression: "#s = :cur", ExpressionAttributeNames: { "#s": "status" }, ExpressionAttributeValues: { ":rej": "rejected", ":by": by, ":n": reason.slice(0, 300), ":now": nowIso(), ":cur": r.status } }));
        await audit({ actor: by, action: "REFERRAL_REJECTED", target: r.referrerSub, details: { refereeSub, reason } });
        return { revoked: true, takenMicro: 0, shortfallMicro: 0 };
      } catch (e) {
        if (!isConditionalFailure(e)) throw e;
        continue;
      }
    }
    if (r.status !== "active") return { revoked: false };
    const [p, q] = await Promise.all([getProfile(r.referrerSub), getProfile(refereeSub)]);
    const side = (prof: typeof p) => {
      const balance = Math.max(0, prof?.balanceMicro ?? 0);
      const take = prof ? Math.min(balance, r.rewardMicro) : 0;
      const purchased = Math.max(0, Number((prof as { purchasedMicro?: number } | null)?.purchasedMicro ?? 0));
      return { take, shortfall: r.rewardMicro - take, purchasedAfter: Math.max(0, purchased - take), exists: Boolean(prof) };
    };
    const a1 = side(p);
    const b1 = side(q);
    const now = nowIso();
    const debit = (sub: string, x: ReturnType<typeof side>, note: string) =>
      x.exists
        ? [
            { Update: { TableName: env.tableName, Key: keys.user(sub), UpdateExpression: "SET balanceMicro = balanceMicro - :take, purchasedMicro = :p, updatedAt = :now ADD referralEarnedMicro :neg", ConditionExpression: "attribute_exists(PK) AND balanceMicro >= :take", ExpressionAttributeValues: { ":take": x.take, ":p": x.purchasedAfter, ":neg": -r.rewardMicro, ":now": now } } },
            { Put: { TableName: env.tableName, Item: ledgerItem(sub, "REFERRAL_REVOKE", -x.take, { source: `referral:${refereeSub}`, shortfallMicro: x.shortfall || undefined, note }) } },
          ]
        : [];
    try {
      await ddb.send(
        new TransactWriteCommand({
          TransactItems: [
            { Update: { TableName: env.tableName, Key: refKey(refereeSub), UpdateExpression: "SET #s = :rev, revokedAt = :now, decidedBy = :by, note = :n, shortfallMicro = :sf, refereeShortfallMicro = :sf2", ConditionExpression: "#s = :active", ExpressionAttributeNames: { "#s": "status" }, ExpressionAttributeValues: { ":rev": "revoked", ":active": "active", ":now": now, ":by": by, ":n": reason.slice(0, 300), ":sf": a1.shortfall, ":sf2": b1.shortfall } } },
            ...debit(r.referrerSub, a1, `Referral reward removed: ${reason}`.slice(0, 200)),
            ...debit(refereeSub, b1, `Referral reward removed: ${reason}`.slice(0, 200)),
          ],
        }),
      );
      await audit({ actor: by, action: "REFERRAL_REWARD_REVOKED", target: r.referrerSub, details: { refereeSub, reason, referrer: { takenMicro: a1.take, shortfallMicro: a1.shortfall }, referee: { takenMicro: b1.take, shortfallMicro: b1.shortfall } } });
      for (const who of [r.referrerSub, refereeSub]) {
        await notify(who, { kind: "system", title: "A referral reward was removed", body: `The payment that qualified your referral was refunded or disputed, so the $${r.rewardMicro / 1e6} referral credit was removed.`, url: "/settings?tab=referrals" });
      }
      return { revoked: true, takenMicro: a1.take + b1.take, shortfallMicro: a1.shortfall + b1.shortfall };
    } catch (e) {
      if (!isConditionalFailure(e)) throw e;
      // Status or a balance changed in between: re-read and retry.
    }
  }
  throw new Error("Could not revoke the referral reward: it kept changing.");
}

/** Refund / chargeback webhook: take back every reward this payment activated recently. */
export async function revokeReferralForPayment(reference: string, why: "refund" | "dispute"): Promise<{ revoked: boolean; refereeSub?: string; count: number; takenMicro?: number; shortfallMicro?: number }> {
  const links = (await ddb.send(new QueryCommand({ TableName: env.tableName, KeyConditionExpression: "PK = :pk AND begins_with(SK, :r)", ExpressionAttributeValues: { ":pk": `REFPAY#${reference}`, ":r": "REF#" } }))).Items ?? [];
  let count = 0;
  let taken = 0;
  let shortfall = 0;
  let last: string | undefined;
  for (const link of links) {
    const r = await getReferral(String(link.refereeSub));
    if (!r || r.qualifyingReference !== reference) continue;
    const at = Date.parse(r.qualifiedAt ?? r.activatedAt ?? r.createdAt);
    if (Date.now() - at > REFERRAL.clawbackDays * 86400_000) continue;
    const out = await revokeReferral(r.refereeSub, "payments", why === "refund" ? "the qualifying payment was refunded" : "the qualifying payment was disputed");
    if (out.revoked) {
      count++;
      taken += out.takenMicro ?? 0;
      shortfall += out.shortfallMicro ?? 0;
      last = r.refereeSub;
    }
  }
  return { revoked: count > 0, refereeSub: last, count, takenMicro: taken, shortfallMicro: shortfall };
}

/** Staff decisions (Console): approve a held reward, reject, or take an active one back. */
export async function staffReferralAction(staffSub: string, refereeSub: string, action: "approve" | "reject" | "revoke", note: string) {
  const r = await getReferral(refereeSub);
  if (!r) throw new HttpError(404, "NOT_FOUND", "No referral for this account.");
  if (r.referrerSub === staffSub) throw new HttpError(403, "CONFLICT_OF_INTEREST");
  if (action === "approve") {
    if (r.status !== "review") throw new HttpError(409, "NOT_IN_REVIEW", "Only referrals held for review can be approved.");
    if (!(await creditReferrer(refereeSub, "review", { by: staffSub }))) throw new HttpError(409, "ALREADY_DECIDED");
  } else {
    if (action === "reject" && !(r.status === "pending" || r.status === "review")) throw new HttpError(409, "CANNOT_REJECT", "Only pending or held referrals can be rejected.");
    if (action === "revoke" && r.status !== "active") throw new HttpError(409, "NOT_ACTIVE", "Only active rewards can be revoked.");
    await revokeReferral(refereeSub, staffSub, note || (action === "reject" ? "rejected by staff" : "revoked by staff"));
  }
  return getReferral(refereeSub);
}

async function referralsBy(referrerSub: string, limit = 500): Promise<Referral[]> {
  const out: Referral[] = [];
  let start: Record<string, unknown> | undefined;
  do {
    const r = await ddb.send(new QueryCommand({ TableName: env.tableName, IndexName: "GSI1", KeyConditionExpression: "GSI1PK = :pk", ExpressionAttributeValues: { ":pk": `REFERRER#${referrerSub}` }, ScanIndexForward: false, ExclusiveStartKey: start }));
    out.push(...((r.Items ?? []) as Referral[]));
    start = r.LastEvaluatedKey;
  } while (start && out.length < limit);
  return out.slice(0, limit);
}

/** The customer's referral dashboard. */
export async function referralDashboard(sub: string) {
  const code = await ensureReferralCode(sub);
  const [items, mine] = await Promise.all([referralsBy(sub), getReferral(sub)]);
  const count = (s: ReferralStatus) => items.filter((i) => i.status === s).length;
  return {
    // This account joined with someone's link: its own $10.
    welcome: mine ? { status: mine.status, statusText: referralStatusText(mine.status), rewardMicro: mine.rewardMicro, joinedAt: mine.createdAt, activatedAt: mine.activatedAt ?? null } : null,
    code,
    link: referralLink(env.publicSiteUrl, code),
    rewardMicro: REFERRAL.rewardMicro,
    totals: {
      signups: items.length,
      pending: count("pending") + count("review"),
      active: count("active"),
      pendingMicro: (count("pending") + count("review")) * REFERRAL.rewardMicro,
      earnedMicro: items.filter((i) => i.status === "active").reduce((t, i) => t + i.rewardMicro, 0),
    },
    referrals: items.slice(0, 100).map((i) => ({ email: i.refereeEmailMasked, status: i.status, statusText: referralStatusText(i.status), joinedAt: i.createdAt, activatedAt: i.activatedAt ?? null, rewardMicro: i.rewardMicro })),
  };
}

/** Staff: one account's referrals both ways, and the review queue. */
export async function staffReferralsFor(sub: string) {
  const [referred, byThem] = await Promise.all([getReferral(sub), referralsBy(sub, 200)]);
  return { referredBy: referred, referrals: byThem };
}
export async function referralReviewQueue() {
  const r = await ddb.send(new QueryCommand({ TableName: env.tableName, IndexName: "GSI2", KeyConditionExpression: "GSI2PK = :pk", ExpressionAttributeValues: { ":pk": "REFREVIEW" }, ScanIndexForward: true, Limit: 100 }));
  return { items: (r.Items ?? []) as Referral[] };
}

/**
 * Referral tracking and rewards (rules in @codaq/core referrals.ts).
 *
 * Items:
 *   REFCODE#<code> / CODE            → owner sub (codes are unique: conditional put)
 *   REFERRAL#<refereeSub> / REFERRAL → the one referral a new account can have
 *        GSI1PK REFERRER#<referrerSub> (the referrer's dashboard), GSI2PK REFREVIEW (staff queue)
 *   REFPAY#<reference> / REF         → the referral a payment activated (refund/dispute revokes)
 *   GRANT#referral:<refereeSub>      → the reward was paid; it can never be paid again
 *
 * The credit is added like bought credit (balance + purchasedMicro), so renewals and the end of a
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
  decidedBy?: string;
  note?: string;
}

const refKey = (refereeSub: string) => ({ PK: `REFERRAL#${refereeSub}`, SK: "REFERRAL" });
const codeKey = (code: string) => ({ PK: `REFCODE#${code}`, SK: "CODE" });
const payKey = (reference: string) => ({ PK: `REFPAY#${reference}`, SK: "REF" });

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
    await notify(referrerSub, { kind: "system", title: "Someone joined with your referral link", body: `${item.refereeEmailMasked} signed up. You'll get $${REFERRAL.rewardMicro / 1e6} in building credit when they subscribe to a paid plan.`, url: "/settings?tab=referrals" });
  }
  return item;
}

/**
 * The new account's first paid subscription payment succeeded (settlePayment, purpose
 * "subscribe"). Activates the reward once, or holds it for staff review when something looks off.
 */
export async function activateReferral(input: { refereeSub: string; reference: string; cardSignature?: string }): Promise<{ status: ReferralStatus | null }> {
  const r = await getReferral(input.refereeSub);
  if (!r || r.status !== "pending") return { status: r?.status ?? null };
  const flags = new Set<ReferralFlag>(r.flags ?? []);
  const referrer = await getProfile(r.referrerSub);
  if (!referrer) return { status: null };
  if (referrer.status !== "ACTIVE" || activeRestriction(referrer as never) === "restricted") flags.add("referrer_inactive");
  else flags.delete("referrer_inactive");
  if (input.cardSignature) {
    const { cardIdentity, getSubscription } = await import("./subscriptions.js");
    const theirs = await getSubscription(r.referrerSub).catch(() => null);
    if (cardIdentity(theirs?.card) === input.cardSignature) flags.add("same_card");
  }
  if ((await hit("REFERRAL_ACTIVATE", r.referrerSub, 30 * DAY).catch(() => 0)) > REFERRAL.maxActivationsPer30Days) flags.add("activation_cap");
  await ddb.send(new PutCommand({ TableName: env.tableName, Item: { ...payKey(input.reference), refereeSub: input.refereeSub, createdAt: nowIso(), ttl: ttlIn((REFERRAL.clawbackDays + 30) * 86400) } }));
  const qualifiedAt = nowIso();

  if (flags.size) {
    try {
      await ddb.send(
        new UpdateCommand({
          TableName: env.tableName,
          Key: refKey(input.refereeSub),
          UpdateExpression: "SET #s = :review, flags = :f, qualifiedAt = :q, qualifyingReference = :ref, GSI2PK = :g, GSI2SK = :q",
          ConditionExpression: "#s = :pending",
          ExpressionAttributeNames: { "#s": "status" },
          ExpressionAttributeValues: { ":review": "review", ":pending": "pending", ":f": [...flags], ":q": qualifiedAt, ":ref": input.reference, ":g": "REFREVIEW" },
        }),
      );
    } catch (e) {
      if (isConditionalFailure(e)) return { status: (await getReferral(input.refereeSub))?.status ?? null };
      throw e;
    }
    void signal({ kind: "referral_abuse", sub: r.referrerSub, note: [...flags].join(","), details: { refereeSub: input.refereeSub, reference: input.reference }, recordOnly: true });
    await securityAlert({ kind: "referral_review", severity: "low", subject: `user:${r.referrerSub}`, sub: r.referrerSub, review: true, summary: `A referral reward is waiting for review (${[...flags].join(", ")}). Approve or reject it in Console → Users → Referrals.` }).catch(() => undefined);
    await notify(r.referrerSub, { kind: "system", title: "Your referral subscribed", body: `${r.refereeEmailMasked} subscribed. We're doing a quick check before your $${REFERRAL.rewardMicro / 1e6} is added.`, url: "/settings?tab=referrals" });
    return { status: "review" };
  }
  const ok = await creditReferrer(input.refereeSub, "pending", { qualifiedAt, reference: input.reference, by: "system" });
  return { status: ok ? "active" : ((await getReferral(input.refereeSub))?.status ?? null) };
}

/** Pays the reward, exactly once (GRANT lock), from `from` to "active". */
async function creditReferrer(refereeSub: string, from: "pending" | "review", opts: { qualifiedAt?: string; reference?: string; by: string }): Promise<boolean> {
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
              UpdateExpression: `SET #s = :active, activatedAt = :now, decidedBy = :by${opts.qualifiedAt ? ", qualifiedAt = :q" : ""}${opts.reference ? ", qualifyingReference = :ref" : ""} REMOVE GSI2PK, GSI2SK`,
              ConditionExpression: "#s = :from",
              ExpressionAttributeNames: { "#s": "status" },
              ExpressionAttributeValues: { ":active": "active", ":from": from, ":now": now, ":by": opts.by, ...(opts.qualifiedAt ? { ":q": opts.qualifiedAt } : {}), ...(opts.reference ? { ":ref": opts.reference } : {}) },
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
          { Put: { TableName: env.tableName, Item: ledgerItem(r.referrerSub, "REFERRAL_CREDIT", r.rewardMicro, { source: `referral:${refereeSub}`, note: `Referral reward: ${r.refereeEmailMasked} subscribed` }) } },
        ],
      }),
    );
  } catch (e) {
    if (isConditionalFailure(e)) return false;
    throw e;
  }
  await audit({ actor: opts.by, action: "REFERRAL_REWARD_ACTIVATED", target: r.referrerSub, details: { refereeSub, rewardMicro: r.rewardMicro, reference: opts.reference ?? r.qualifyingReference } });
  await notify(r.referrerSub, { kind: "system", title: `$${r.rewardMicro / 1e6} referral credit added`, body: `${r.refereeEmailMasked} subscribed, so $${r.rewardMicro / 1e6} of building credit is now in your balance.`, url: "/settings?tab=referrals" });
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
    const p = await getProfile(r.referrerSub);
    const balance = Math.max(0, p?.balanceMicro ?? 0);
    const take = Math.min(balance, r.rewardMicro);
    const shortfall = r.rewardMicro - take;
    const purchased = Math.max(0, Number((p as { purchasedMicro?: number } | null)?.purchasedMicro ?? 0));
    const now = nowIso();
    try {
      await ddb.send(
        new TransactWriteCommand({
          TransactItems: [
            { Update: { TableName: env.tableName, Key: refKey(refereeSub), UpdateExpression: "SET #s = :rev, revokedAt = :now, decidedBy = :by, note = :n, shortfallMicro = :sf", ConditionExpression: "#s = :active", ExpressionAttributeNames: { "#s": "status" }, ExpressionAttributeValues: { ":rev": "revoked", ":active": "active", ":now": now, ":by": by, ":n": reason.slice(0, 300), ":sf": shortfall } } },
            { Update: { TableName: env.tableName, Key: keys.user(r.referrerSub), UpdateExpression: "SET balanceMicro = balanceMicro - :take, purchasedMicro = :p, updatedAt = :now ADD referralEarnedMicro :neg", ConditionExpression: "attribute_exists(PK) AND balanceMicro >= :take", ExpressionAttributeValues: { ":take": take, ":p": Math.max(0, purchased - take), ":neg": -r.rewardMicro, ":now": now } } },
            { Put: { TableName: env.tableName, Item: ledgerItem(r.referrerSub, "REFERRAL_REVOKE", -take, { source: `referral:${refereeSub}`, shortfallMicro: shortfall || undefined, note: `Referral reward removed: ${reason}`.slice(0, 200) }) } },
          ],
        }),
      );
      await audit({ actor: by, action: "REFERRAL_REWARD_REVOKED", target: r.referrerSub, details: { refereeSub, reason, takenMicro: take, shortfallMicro: shortfall } });
      await notify(r.referrerSub, { kind: "system", title: "A referral reward was removed", body: `The payment from ${r.refereeEmailMasked} was refunded or disputed, so the $${r.rewardMicro / 1e6} referral credit was removed.`, url: "/settings?tab=referrals" });
      return { revoked: true, takenMicro: take, shortfallMicro: shortfall };
    } catch (e) {
      if (!isConditionalFailure(e)) throw e;
      // Status or balance changed in between: re-read and retry.
    }
  }
  throw new Error("Could not revoke the referral reward: it kept changing.");
}

/** Refund / chargeback webhook: if this payment activated a reward recently, take it back. */
export async function revokeReferralForPayment(reference: string, why: "refund" | "dispute"): Promise<{ revoked: boolean; refereeSub?: string; takenMicro?: number; shortfallMicro?: number }> {
  const link = (await ddb.send(new GetCommand({ TableName: env.tableName, Key: payKey(reference) }))).Item;
  if (!link?.refereeSub) return { revoked: false };
  const r = await getReferral(String(link.refereeSub));
  if (!r) return { revoked: false };
  const at = Date.parse(r.qualifiedAt ?? r.activatedAt ?? r.createdAt);
  if (Date.now() - at > REFERRAL.clawbackDays * 86400_000) return { revoked: false, refereeSub: r.refereeSub };
  const out = await revokeReferral(r.refereeSub, "paystack", why === "refund" ? "the qualifying payment was refunded" : "the qualifying payment was disputed");
  return { ...out, refereeSub: r.refereeSub };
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
  const items = await referralsBy(sub);
  const count = (s: ReferralStatus) => items.filter((i) => i.status === s).length;
  return {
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

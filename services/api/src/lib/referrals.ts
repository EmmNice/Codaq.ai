/**
 * Referral tracking and rewards (rules in @codaq/core referrals.ts).
 *
 * Items:
 *   REFCODE#<code> / CODE            → owner sub (codes are unique: conditional put)
 *   REFERRAL#<refereeSub> / REFERRAL → the one referral a new account can have
 *        GSI1PK REFERRER#<referrerSub> (the referrer's dashboard), GSI2PK REFREVIEW (staff queue)
 *   REFPAY#<reference> / REF#<referee>#<side> → the reward a payment activated (refund/dispute revokes it)
 *   GRANT#referral:<refereeSub>:<side> → that person's reward was paid; it can never be paid again
 *
 * Two rewards per referral: the new account's ("referee") activates when the new account pays
 * for a plan. The sharer's ("referrer") activates only when the sharer is on a paid plan AND the
 * friend they invited has paid too: a sharer who already pays waits for the friend's payment. The credit is added like bought credit (balance + purchasedMicro), so renewals and the end of a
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
  type ReferralSide,
  type ReferralStatus,
  canonicalEmail,
} from "@codaq/core";
import { audit } from "./audit.js";
import { ddb, isConditionalFailure, nowIso, ttlIn } from "./db.js";
import { env } from "./env.js";
import { HttpError } from "./http.js";
import { getProfile, ledgerItem } from "./ledger.js";
import { notify } from "./notifications.js";
import { DAY, hit } from "./rate.js";
import { securityAlert, signal } from "./security.js";

export interface SideState {
  status: ReferralStatus;
  qualifiedAt?: string;
  activatedAt?: string;
  revokedAt?: string;
  qualifyingReference?: string;
  shortfallMicro?: number;
  decidedBy?: string;
  note?: string;
  flags?: ReferralFlag[];
}

export interface Referral {
  refereeSub: string;
  referrerSub: string;
  refereeEmailMasked: string;
  /** Flags raised at sign-up (apply to both rewards). */
  flags: ReferralFlag[];
  rewardMicro: number;
  createdAt: string;
  /** The sharer's own $10 and the new account's own $10. */
  referrer: SideState;
  referee: SideState;
  /** Legacy single status (records made before the two rewards were separate). */
  status?: ReferralStatus;
}

const SIDES: ReferralSide[] = ["referrer", "referee"];
const refKey = (refereeSub: string) => ({ PK: `REFERRAL#${refereeSub}`, SK: "REFERRAL" });
const codeKey = (code: string) => ({ PK: `REFCODE#${code}`, SK: "CODE" });
const payKey = (reference: string, refereeSub: string, side: ReferralSide) => ({ PK: `REFPAY#${reference}`, SK: `REF#${refereeSub}#${side}` });
const ownerOf = (r: Referral, side: ReferralSide) => (side === "referrer" ? r.referrerSub : r.refereeSub);

/** Reads a referral; older single-status records are shown as two sides with that status. */
async function getReferral(refereeSub: string): Promise<Referral | null> {
  const item = (await ddb.send(new GetCommand({ TableName: env.tableName, Key: refKey(refereeSub), ConsistentRead: true }))).Item as Referral | undefined;
  if (!item) return null;
  const legacy = item.status ?? "pending";
  return { ...item, flags: item.flags ?? [], referrer: item.referrer ?? { status: legacy }, referee: item.referee ?? { status: legacy } };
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
      const again = (await getProfile(sub)) as { referralCode?: string } | null;
      if (again?.referralCode) return again.referralCode;
    }
  }
  throw new Error("Could not create a referral code.");
}

/** A payment whose credit was taken back (refunded or disputed) no longer counts as paying. */
async function paymentTakenBack(reference: string): Promise<boolean> {
  const pay = (await ddb.send(new GetCommand({ TableName: env.tableName, Key: { PK: `PAYMENT#${reference}`, SK: "DONE" }, ConsistentRead: true }))).Item;
  return Number(pay?.clawedMicro ?? 0) > 0;
}

/** The person's own active paid subscription, if any (what unlocks their reward). */
async function paidSubscription(sub: string): Promise<{ reference: string; card?: string } | null> {
  const { cardIdentity, getSubscription } = await import("./subscriptions.js");
  const s = await getSubscription(sub).catch(() => null);
  if (s?.status !== "active" || !s.lastPaidReference || (await paymentTakenBack(s.lastPaidReference))) return null;
  return { reference: s.lastPaidReference, card: cardIdentity(s.card) };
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
  const item = {
    ...refKey(input.refereeSub),
    type: "REFERRAL",
    refereeSub: input.refereeSub,
    referrerSub,
    refereeEmailMasked: maskEmail(input.refereeEmail.toLowerCase()),
    flags,
    rewardMicro: REFERRAL.rewardMicro,
    createdAt: now,
    code,
    referrer: { status },
    referee: { status },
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
    await notify(referrerSub, { kind: "system", title: "Someone joined with your referral link", body: `${item.refereeEmailMasked} signed up. Your $${usd} in building credit activates once they've subscribed to a paid plan and you're on a paid plan too.`, url: "/settings?tab=referrals" });
    await notify(input.refereeSub, { kind: "system", title: `Welcome: $${usd} is waiting for you`, body: `You joined with a friend's link. Your $${usd} in building credit activates when you subscribe to a paid plan.`, url: "/settings?tab=referrals" });
    // Nothing activates at sign-up, even for a sharer who already pays: the friend must pay first.
  }
  return getReferral(input.refereeSub);
}

/** The friend has paid for a plan (their reward qualified, or they have a paid subscription). */
async function friendHasPaid(r: Referral): Promise<string | null> {
  if (["active", "review"].includes(r.referee.status) && r.referee.qualifyingReference) return r.referee.qualifyingReference;
  return (await paidSubscription(r.refereeSub))?.reference ?? null;
}

/**
 * A paid subscription payment succeeded (settlePayment, purpose "subscribe").
 *  - As a referred account: the payer's own $10 activates, and their sharer's $10 too if the
 *    sharer is already on a paid plan.
 *  - As a sharer: their $10 activates for each friend who has already paid.
 */
export async function onPaidSubscription(input: { sub: string; reference: string; cardSignature?: string }): Promise<{ asReferee: ReferralStatus | null; asReferrer: number }> {
  const asReferee = (await qualify(input.sub, "referee", { reference: input.reference, cardSignature: input.cardSignature })).status;
  const mine = await getReferral(input.sub);
  if (mine && mine.referrer.status === "pending") {
    const sharer = await paidSubscription(mine.referrerSub);
    if (sharer) await qualify(input.sub, "referrer", { reference: input.reference, also: sharer.reference, cardSignature: sharer.card }).catch((e) => console.error("referral activation failed", e));
  }
  let asReferrer = 0;
  for (const r of await referralsBy(input.sub)) {
    if (r.referrer.status !== "pending") continue;
    const friendRef = await friendHasPaid(r);
    if (!friendRef) continue; // waits until the friend pays
    const out = await qualify(r.refereeSub, "referrer", { reference: input.reference, also: friendRef, cardSignature: input.cardSignature }).catch((e) => (console.error("referral activation failed", e), null));
    if (out?.status === "active" || out?.status === "review") asReferrer++;
  }
  return { asReferee, asReferrer };
}

/** Kept for callers that only know the referred account: the referred person's own $10. */
export async function activateReferral(input: { refereeSub: string; reference: string; cardSignature?: string }) {
  return qualify(input.refereeSub, "referee", { reference: input.reference, cardSignature: input.cardSignature });
}

/** One person's reward qualified (they're on a paid plan): pay it once, or hold it for review. */
async function qualify(refereeSub: string, side: ReferralSide, input: { reference: string; also?: string; cardSignature?: string }): Promise<{ status: ReferralStatus | null }> {
  const r = await getReferral(refereeSub);
  if (!r || r[side].status !== "pending") return { status: r?.[side].status ?? null };
  const flags = new Set<ReferralFlag>(r.flags ?? []);
  const [referrer, referee] = await Promise.all([getProfile(r.referrerSub), getProfile(refereeSub)]);
  if (!referrer || !referee) return { status: null };
  const inactive = (p: NonNullable<typeof referrer>) => p.status !== "ACTIVE" || activeRestriction(p as never) === "restricted";
  if (inactive(referrer) || inactive(referee)) flags.add("referrer_inactive");
  // The same card on both accounts is one person.
  if (input.cardSignature) {
    const other = await paidSubscription(side === "referee" ? r.referrerSub : refereeSub);
    const { cardIdentity, getSubscription } = await import("./subscriptions.js");
    const otherCard = other?.card ?? cardIdentity((await getSubscription(side === "referee" ? r.referrerSub : refereeSub).catch(() => null))?.card);
    if (otherCard && otherCard === input.cardSignature) flags.add("same_card");
  }
  if ((await hit(`REFERRAL_ACTIVATE_${side}`, r.referrerSub, 30 * DAY).catch(() => 0)) > REFERRAL.maxActivationsPer30Days) flags.add("activation_cap");
  // A refund of either payment that unlocked this reward takes it back.
  for (const ref of [input.reference, input.also].filter((x): x is string => Boolean(x))) {
    await ddb.send(new PutCommand({ TableName: env.tableName, Item: { ...payKey(ref, refereeSub, side), refereeSub, side, createdAt: nowIso(), ttl: ttlIn((REFERRAL.clawbackDays + 30) * 86400) } }));
  }
  const qualifiedAt = nowIso();

  if (flags.size) {
    try {
      await ddb.send(
        new UpdateCommand({
          TableName: env.tableName,
          Key: refKey(refereeSub),
          UpdateExpression: "SET #side = :st, GSI2PK = :g, GSI2SK = :q",
          ConditionExpression: "attribute_not_exists(#side) OR #side.#s = :pending",
          ExpressionAttributeNames: { "#side": side, "#s": "status" },
          ExpressionAttributeValues: { ":st": { ...r[side], status: "review", qualifiedAt, qualifyingReference: input.reference, flags: [...flags] }, ":pending": "pending", ":g": "REFREVIEW", ":q": qualifiedAt },
        }),
      );
    } catch (e) {
      if (isConditionalFailure(e)) return { status: (await getReferral(refereeSub))?.[side].status ?? null };
      throw e;
    }
    void signal({ kind: "referral_abuse", sub: r.referrerSub, note: [...flags].join(","), details: { refereeSub, side, reference: input.reference }, recordOnly: true });
    await securityAlert({ kind: "referral_review", severity: "low", subject: `user:${r.referrerSub}`, sub: r.referrerSub, review: true, summary: `A referral reward (${side === "referrer" ? "the sharer's" : "the new account's"}) is waiting for review (${[...flags].join(", ")}). Approve or reject it in Console → Users → Referrals.` }).catch(() => undefined);
    await notify(ownerOf(r, side), { kind: "system", title: "Your referral reward is being checked", body: `Your $${REFERRAL.rewardMicro / 1e6} referral reward qualified. We're doing a quick check before it's added.`, url: "/settings?tab=referrals" });
    return { status: "review" };
  }
  const ok = await credit(refereeSub, side, "pending", { qualifiedAt, reference: input.reference, by: "system" });
  return { status: ok ? "active" : ((await getReferral(refereeSub))?.[side].status ?? null) };
}

/** Pays one person's reward, exactly once (GRANT lock), from `from` to "active". */
async function credit(refereeSub: string, side: ReferralSide, from: "pending" | "review", opts: { qualifiedAt?: string; reference?: string; by: string }): Promise<boolean> {
  const r = await getReferral(refereeSub);
  if (!r || r[side].status !== from) return false;
  const now = nowIso();
  const who = ownerOf(r, side);
  const next: SideState = { ...r[side], status: "active", activatedAt: now, decidedBy: opts.by, ...(opts.qualifiedAt ? { qualifiedAt: opts.qualifiedAt } : {}), ...(opts.reference ? { qualifyingReference: opts.reference } : {}) };
  const other: ReferralSide = side === "referrer" ? "referee" : "referrer";
  const stillReview = r[other].status === "review";
  try {
    await ddb.send(
      new TransactWriteCommand({
        TransactItems: [
          {
            Update: {
              TableName: env.tableName,
              Key: refKey(refereeSub),
              UpdateExpression: `SET #side = :st${stillReview ? "" : " REMOVE GSI2PK, GSI2SK"}`,
              ConditionExpression: "attribute_not_exists(#side) OR #side.#s = :from",
              ExpressionAttributeNames: { "#side": side, "#s": "status" },
              ExpressionAttributeValues: { ":st": next, ":from": from },
            },
          },
          { Put: { TableName: env.tableName, Item: { PK: `GRANT#referral:${refereeSub}:${side}`, SK: "GRANT", sub: who, createdAt: now }, ConditionExpression: "attribute_not_exists(PK)" } },
          {
            Update: {
              TableName: env.tableName,
              Key: keys.user(who),
              // Like bought credit: kept on top of plan credit at renewals and after a plan ends.
              UpdateExpression: "SET updatedAt = :now ADD balanceMicro :c, purchasedMicro :c, referralEarnedMicro :c",
              ConditionExpression: "attribute_exists(PK)",
              ExpressionAttributeValues: { ":c": r.rewardMicro, ":now": now },
            },
          },
          { Put: { TableName: env.tableName, Item: ledgerItem(who, "REFERRAL_CREDIT", r.rewardMicro, { source: `referral:${refereeSub}:${side}`, note: side === "referrer" ? `Referral reward: ${r.refereeEmailMasked} joined with your link` : "Referral reward: you joined with a friend's link" }) } },
        ],
      }),
    );
  } catch (e) {
    if (isConditionalFailure(e)) return false;
    throw e;
  }
  await audit({ actor: opts.by, action: "REFERRAL_REWARD_ACTIVATED", target: who, details: { refereeSub, side, rewardMicro: r.rewardMicro, reference: opts.reference ?? r[side].qualifyingReference } });
  const usd = r.rewardMicro / 1e6;
  await notify(who, { kind: "system", title: `$${usd} referral credit added`, body: `You're on a paid plan, so your $${usd} referral reward is now in your balance as building credit.`, url: "/settings?tab=referrals" });
  return true;
}

/**
 * Takes one person's reward back (the payment that unlocked it was refunded or disputed, or
 * staff revoked it), or closes it if it wasn't paid yet. Never below a zero balance: what was
 * already spent is recorded as a shortfall.
 */
export async function revokeReferralSide(refereeSub: string, side: ReferralSide, by: string, reason: string): Promise<{ revoked: boolean; takenMicro: number; shortfallMicro: number }> {
  for (let attempt = 0; attempt < 4; attempt++) {
    const r = await getReferral(refereeSub);
    if (!r) return { revoked: false, takenMicro: 0, shortfallMicro: 0 };
    const cur = r[side];
    const other: ReferralSide = side === "referrer" ? "referee" : "referrer";
    const removeReview = r[other].status !== "review" ? " REMOVE GSI2PK, GSI2SK" : "";
    const now = nowIso();
    if (cur.status === "pending" || cur.status === "review") {
      try {
        await ddb.send(new UpdateCommand({ TableName: env.tableName, Key: refKey(refereeSub), UpdateExpression: `SET #side = :st${removeReview}`, ConditionExpression: "attribute_not_exists(#side) OR #side.#s = :cur", ExpressionAttributeNames: { "#side": side, "#s": "status" }, ExpressionAttributeValues: { ":st": { ...cur, status: "rejected", decidedBy: by, note: reason.slice(0, 300), revokedAt: now }, ":cur": cur.status } }));
        await audit({ actor: by, action: "REFERRAL_REJECTED", target: ownerOf(r, side), details: { refereeSub, side, reason } });
        return { revoked: true, takenMicro: 0, shortfallMicro: 0 };
      } catch (e) {
        if (!isConditionalFailure(e)) throw e;
        continue;
      }
    }
    if (cur.status !== "active") return { revoked: false, takenMicro: 0, shortfallMicro: 0 };
    const who = ownerOf(r, side);
    const p = await getProfile(who);
    const take = p ? Math.min(Math.max(0, p.balanceMicro), r.rewardMicro) : 0;
    const shortfall = r.rewardMicro - take;
    const purchased = Math.max(0, Number((p as { purchasedMicro?: number } | null)?.purchasedMicro ?? 0));
    try {
      await ddb.send(
        new TransactWriteCommand({
          TransactItems: [
            { Update: { TableName: env.tableName, Key: refKey(refereeSub), UpdateExpression: "SET #side = :st", ConditionExpression: "#side.#s = :active", ExpressionAttributeNames: { "#side": side, "#s": "status" }, ExpressionAttributeValues: { ":st": { ...cur, status: "revoked", revokedAt: now, decidedBy: by, note: reason.slice(0, 300), shortfallMicro: shortfall }, ":active": "active" } } },
            ...(p
              ? [
                  { Update: { TableName: env.tableName, Key: keys.user(who), UpdateExpression: "SET balanceMicro = balanceMicro - :take, purchasedMicro = :p, updatedAt = :now ADD referralEarnedMicro :neg", ConditionExpression: "attribute_exists(PK) AND balanceMicro >= :take", ExpressionAttributeValues: { ":take": take, ":p": Math.max(0, purchased - take), ":neg": -r.rewardMicro, ":now": now } } },
                  { Put: { TableName: env.tableName, Item: ledgerItem(who, "REFERRAL_REVOKE", -take, { source: `referral:${refereeSub}:${side}`, shortfallMicro: shortfall || undefined, note: `Referral reward removed: ${reason}`.slice(0, 200) }) } },
                ]
              : []),
          ],
        }),
      );
      await audit({ actor: by, action: "REFERRAL_REWARD_REVOKED", target: who, details: { refereeSub, side, reason, takenMicro: take, shortfallMicro: shortfall } });
      await notify(who, { kind: "system", title: "A referral reward was removed", body: `The payment that unlocked your $${r.rewardMicro / 1e6} referral reward was refunded or disputed, so it was removed.`, url: "/settings?tab=referrals" });
      return { revoked: true, takenMicro: take, shortfallMicro: shortfall };
    } catch (e) {
      if (!isConditionalFailure(e)) throw e;
    }
  }
  throw new Error("Could not revoke the referral reward: it kept changing.");
}

/** Both rewards of one referral (staff "revoke/reject all"). */
export async function revokeReferral(refereeSub: string, by: string, reason: string) {
  let takenMicro = 0;
  let shortfallMicro = 0;
  let revoked = false;
  for (const side of SIDES) {
    const out = await revokeReferralSide(refereeSub, side, by, reason);
    revoked ||= out.revoked;
    takenMicro += out.takenMicro;
    shortfallMicro += out.shortfallMicro;
  }
  return { revoked, takenMicro, shortfallMicro };
}

/** Refund / chargeback webhook: take back the rewards THIS payment unlocked (the payer's own). */
export async function revokeReferralForPayment(reference: string, why: "refund" | "dispute"): Promise<{ revoked: boolean; refereeSub?: string; count: number; takenMicro?: number; shortfallMicro?: number }> {
  const links = (await ddb.send(new QueryCommand({ TableName: env.tableName, KeyConditionExpression: "PK = :pk AND begins_with(SK, :r)", ExpressionAttributeValues: { ":pk": `REFPAY#${reference}`, ":r": "REF#" } }))).Items ?? [];
  let count = 0;
  let taken = 0;
  let shortfall = 0;
  let last: string | undefined;
  for (const link of links) {
    const side = (link.side as ReferralSide | undefined) ?? "referee";
    const r = await getReferral(String(link.refereeSub));
    if (!r || !["active", "review"].includes(r[side].status)) continue;
    const at = Date.parse(r[side].qualifiedAt ?? r[side].activatedAt ?? r.createdAt);
    if (Date.now() - at > REFERRAL.clawbackDays * 86400_000) continue;
    const out = await revokeReferralSide(r.refereeSub, side, "payments", why === "refund" ? "the payment that unlocked it was refunded" : "the payment that unlocked it was disputed");
    if (out.revoked) {
      count++;
      taken += out.takenMicro;
      shortfall += out.shortfallMicro;
      last = r.refereeSub;
    }
  }
  return { revoked: count > 0, refereeSub: last, count, takenMicro: taken, shortfallMicro: shortfall };
}

/** Staff decisions (Console): approve a held reward, reject, or take an active one back. */
export async function staffReferralAction(staffSub: string, refereeSub: string, action: "approve" | "reject" | "revoke", note: string, only?: ReferralSide, staffEmail?: string) {
  const r = await getReferral(refereeSub);
  if (!r) throw new HttpError(404, "NOT_FOUND", "No referral for this account.");
  if (r.referrerSub === staffSub || r.refereeSub === staffSub) throw new HttpError(403, "CONFLICT_OF_INTEREST");
  // Staff and customer accounts have different ids, so the real check is the email: nobody decides
  // a referral where they're the referrer or the friend.
  if (staffEmail) {
    const mine = canonicalEmail(staffEmail);
    const [a, b] = await Promise.all([getProfile(r.referrerSub), getProfile(r.refereeSub)]);
    if ((a?.canonicalEmail && a.canonicalEmail === mine) || (b?.canonicalEmail && b.canonicalEmail === mine)) {
      throw new HttpError(403, "CONFLICT_OF_INTEREST", "You're part of this referral (it uses your own email). Another staff member has to decide it.");
    }
  }
  const sides = only ? [only] : SIDES;
  let done = 0;
  for (const side of sides) {
    const st = r[side].status;
    if (action === "approve" && st === "review") done += (await credit(refereeSub, side, "review", { by: staffSub })) ? 1 : 0;
    if (action === "reject" && (st === "pending" || st === "review")) done += (await revokeReferralSide(refereeSub, side, staffSub, note || "rejected by staff")).revoked ? 1 : 0;
    if (action === "revoke" && st === "active") done += (await revokeReferralSide(refereeSub, side, staffSub, note || "revoked by staff")).revoked ? 1 : 0;
  }
  if (!done) {
    const code = action === "approve" ? "NOT_IN_REVIEW" : action === "reject" ? "CANNOT_REJECT" : "NOT_ACTIVE";
    const msg = action === "approve" ? "Only rewards held for review can be approved." : action === "reject" ? "Only pending or held rewards can be rejected." : "Only active rewards can be revoked.";
    throw new HttpError(409, code, msg);
  }
  return getReferral(refereeSub);
}

async function referralsBy(referrerSub: string, limit = 500): Promise<Referral[]> {
  const out: Referral[] = [];
  let start: Record<string, unknown> | undefined;
  do {
    const r = await ddb.send(new QueryCommand({ TableName: env.tableName, IndexName: "GSI1", KeyConditionExpression: "GSI1PK = :pk", ExpressionAttributeValues: { ":pk": `REFERRER#${referrerSub}` }, ScanIndexForward: false, ExclusiveStartKey: start }));
    for (const i of (r.Items ?? []) as Referral[]) {
      const legacy = i.status ?? "pending";
      out.push({ ...i, flags: i.flags ?? [], referrer: i.referrer ?? { status: legacy }, referee: i.referee ?? { status: legacy } });
    }
    start = r.LastEvaluatedKey;
  } while (start && out.length < limit);
  return out.slice(0, limit);
}

/** The customer's referral dashboard: their own rewards only. */
export async function referralDashboard(sub: string) {
  const code = await ensureReferralCode(sub);
  const [items, mine] = await Promise.all([referralsBy(sub), getReferral(sub)]);
  const mineSt = (i: Referral) => i.referrer.status;
  const count = (s: ReferralStatus) => items.filter((i) => mineSt(i) === s).length;
  return {
    // This account joined with someone's link: its own $10 (activates with its own paid plan).
    welcome: mine ? { status: mine.referee.status, statusText: referralStatusText(mine.referee.status, "referee"), rewardMicro: mine.rewardMicro, joinedAt: mine.createdAt, activatedAt: mine.referee.activatedAt ?? null } : null,
    code,
    link: referralLink(env.publicSiteUrl, code),
    rewardMicro: REFERRAL.rewardMicro,
    totals: {
      signups: items.length,
      pending: count("pending") + count("review"),
      active: count("active"),
      pendingMicro: (count("pending") + count("review")) * REFERRAL.rewardMicro,
      earnedMicro: items.filter((i) => mineSt(i) === "active").reduce((t, i) => t + i.rewardMicro, 0),
    },
    referrals: items.slice(0, 100).map((i) => ({ email: i.refereeEmailMasked, status: mineSt(i), statusText: referralStatusText(mineSt(i), "referrer"), joinedAt: i.createdAt, activatedAt: i.referrer.activatedAt ?? null, rewardMicro: i.rewardMicro })),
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

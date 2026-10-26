import { DeleteCommand, GetCommand, PutCommand, QueryCommand, TransactWriteCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { canonicalEmail, FREE_SIGNUP_CREDIT, keys, safeRate, type LedgerKind, type UserProfile } from "@codaq/core";
import { ddb, isConditionalFailure, newId, nowIso, today, ttlIn } from "./db.js";
import { customerIdReservation, generateCustomerId } from "./customer-id.js";
import { env } from "./env.js";
import { notifyStaff } from "./notify.js";
import { spendCaps } from "./platform-config.js";
import { securityPolicy, signal } from "./security.js";
import { notify } from "./notifications.js";

/**
 * Credit ledger. Every balance change is a single DynamoDB transaction that both updates the
 * profile and appends an immutable ledger entry, with conditions that make it impossible to:
 *   - grant the signup credit twice,
 *   - spend more than the balance (balance can never go below zero),
 *   - settle a reservation twice.
 */

const MAX_CONCURRENT_GENERATIONS = 2;
/** Reservations not settled within this window are swept (worker crashed / timed out). */
export const RESERVATION_TTL_SECONDS = 20 * 60;

export async function getProfile(sub: string): Promise<UserProfile | null> {
  const res = await ddb.send(new GetCommand({ TableName: env.tableName, Key: keys.user(sub), ConsistentRead: true }));
  return (res.Item as UserProfile | undefined) ?? null;
}

export function ledgerItem(sub: string, kind: LedgerKind, amountMicro: number, extra: Record<string, unknown> = {}) {
  const iso = nowIso();
  const id = newId();
  return {
    ...keys.ledger(sub, iso, id),
    GSI1PK: "LEDGER",
    GSI1SK: `${iso}#${id}`,
    type: "LEDGER",
    sub,
    kind,
    amountMicro,
    createdAt: iso,
    ...extra,
  };
}

/**
 * Creates the profile with the one-time $5 credit. Idempotent: safe to call more than once.
 *
 * The free credit is locked to the CANONICAL email (gmail dots / +tags removed) with a
 * conditional write, so "me+1@gmail.com", "me+2@gmail.com"… confirmed from one inbox get
 * the $5 only once. Later aliases still get an account, with a $0 balance.
 */
export async function createProfileWithSignupCredit(input: {
  sub: string;
  email: string;
  name?: string;
  signupIp?: string;
  /** The Terms of Service version accepted at sign-up, and when. */
  termsVersion?: string;
  termsAcceptedAt?: string;
}): Promise<{ created: boolean; credited: boolean }> {
  const canonical = canonicalEmail(input.email);
  let credited = true;
  try {
    await ddb.send(
      new PutCommand({
        TableName: env.tableName,
        Item: { PK: `CREDITLOCK#${canonical}`, SK: "LOCK", sub: input.sub, createdAt: nowIso() },
        ConditionExpression: "attribute_not_exists(PK) OR #s = :sub",
        ExpressionAttributeNames: { "#s": "sub" },
        ExpressionAttributeValues: { ":sub": input.sub },
      }),
    );
  } catch (err) {
    if (!isConditionalFailure(err)) throw err;
    credited = false;
  }
  // An owner record left behind by a deleted account must not block the email forever.
  const owner = (await ddb.send(new GetCommand({ TableName: env.tableName, Key: { PK: `EMAILOWNER#${canonical}`, SK: "OWNER" }, ConsistentRead: true }))).Item;
  if (owner && owner.sub !== input.sub && !(await getProfile(String(owner.sub)))) {
    await ddb
      .send(
        new DeleteCommand({
          TableName: env.tableName,
          Key: { PK: `EMAILOWNER#${canonical}`, SK: "OWNER" },
          ConditionExpression: "#s = :old",
          ExpressionAttributeNames: { "#s": "sub" },
          ExpressionAttributeValues: { ":old": owner.sub },
        }),
      )
      .catch((err) => {
        if (!isConditionalFailure(err)) throw err;
      });
  }
  const credit = credited ? FREE_SIGNUP_CREDIT : 0;
  const iso = nowIso();
  const customerId = generateCustomerId();
  const profile: UserProfile = {
    ...keys.user(input.sub),
    SK: "PROFILE",
    sub: input.sub,
    email: input.email.toLowerCase(),
    canonicalEmail: canonicalEmail(input.email),
    name: input.name,
    customerId,
    plan: "FREE",
    status: "ACTIVE",
    role: "USER",
    balanceMicro: credit,
    periodCreditsMicro: credit,
    lifetimeSpendMicro: 0,
    lifetimeRawCostMicro: 0,
    promptCount: 0,
    signupIp: input.signupIp,
    createdAt: iso,
    updatedAt: iso,
    GSI1PK: `EMAIL#${canonicalEmail(input.email)}`,
    GSI1SK: `USER#${input.sub}`,
    GSI2PK: "USERS",
    GSI2SK: `${iso}#${input.sub}`,
  };
  try {
    await ddb.send(
      new TransactWriteCommand({
        TransactItems: [
          {
            Put: {
              TableName: env.tableName,
              Item: { ...profile, type: "USER", activeGenerations: 0, reservedMicro: 0, ...(input.termsVersion ? { termsVersion: input.termsVersion, termsAcceptedAt: input.termsAcceptedAt ?? iso } : {}) },
              ConditionExpression: "attribute_not_exists(PK)",
            },
          },
          {
            // One account per (canonical) email, enforced atomically: the profile can only be
            // written if no other account owns this email.
            Put: {
              TableName: env.tableName,
              Item: { PK: `EMAILOWNER#${canonical}`, SK: "OWNER", type: "EMAIL_OWNER", sub: input.sub, createdAt: iso },
              ConditionExpression: "attribute_not_exists(PK) OR #s = :sub",
              ExpressionAttributeNames: { "#s": "sub" },
              ExpressionAttributeValues: { ":sub": input.sub },
            },
          },
          // Public customer ID, unique across all accounts ever created.
          { Put: customerIdReservation(customerId, input.sub) },
          {
            Put: {
              TableName: env.tableName,
              Item: ledgerItem(input.sub, "SIGNUP_CREDIT", credit, { note: credited ? "One-time free credit" : "Free credit already used by this email" }),
            },
          },
          {
            Update: {
              TableName: env.tableName,
              Key: keys.statsGlobal(),
              UpdateExpression: "ADD totalUsers :one, creditsGrantedMicro :c",
              ExpressionAttributeValues: { ":one": 1, ":c": credit },
            },
          },
        ],
      }),
    );
    await addStats({ signups: 1 });
    return { created: true, credited };
  } catch (err) {
    if (isConditionalFailure(err)) return { created: false, credited: false };
    throw err;
  }
}

export class InsufficientBalanceError extends Error {
  constructor(public readonly balanceMicro: number) {
    super("INSUFFICIENT_BALANCE");
  }
}
export class AccountBlockedError extends Error {
  constructor(public readonly status: string) {
    super("ACCOUNT_BLOCKED");
  }
}
export class TooManyConcurrentError extends Error {
  constructor() {
    super("TOO_MANY_CONCURRENT");
  }
}
/**
 * New AI / compute work is paused (running tasks finish; balance is untouched):
 *  - DAILY_CEILING: this account's daily safety ceiling (resets 00:00 UTC),
 *  - CAPACITY / FREE_CAPACITY: the platform-wide daily raw-spend caps,
 *  - PAUSED: staff emergency stop (all, or Free plan only),
 *  - RESTRICTED: a temporary security restriction on the account.
 */
export class SpendPausedError extends Error {
  constructor(
    public readonly code: "DAILY_CEILING" | "CAPACITY" | "FREE_CAPACITY" | "PAUSED" | "RESTRICTED",
    public readonly userMessage: string,
  ) {
    super(code);
  }
}

const SPEND_DAY_KEY = (sub: string, day: string) => ({ PK: `SPEND#${sub}`, SK: `DAY#${day}` });
/** The customer's own monthly spending cap counter (settled + in flight), per UTC calendar month. */
export const SPEND_MONTH_KEY = (sub: string, month: string) => ({ PK: `SPEND#${sub}`, SK: `MONTH#${month}` });
export const thisMonth = (d = new Date()) => d.toISOString().slice(0, 7);

export class SpendingCapError extends Error {
  readonly code = "SPENDING_CAP";
  constructor(public readonly capMicro: number, public readonly usedMicro: number) {
    super(`You've reached the $${(capMicro / 1e6).toFixed(2)} monthly spending limit you set. Raise it in Settings → Usage to keep building, or wait until it resets on the 1st.`);
  }
}

/** The account's own cap (customer-set, within the staff policy), or null when none applies. */
export function customerCap(profile: { spendCapMicro?: number; spendCapMaxActive?: number } | null | undefined, policyEnabled: boolean) {
  if (!policyEnabled || !profile) return null;
  const capMicro = Number(profile.spendCapMicro);
  return { capMicro: Number.isSafeInteger(capMicro) && capMicro > 0 ? capMicro : null, maxActive: Number(profile.spendCapMaxActive) > 0 ? Math.floor(Number(profile.spendCapMaxActive)) : null };
}

/** What this account may still reserve this month under its own cap (Infinity without one). */
export async function capRemainingMicro(sub: string): Promise<number> {
  const [{ platformConfig }, profile] = await Promise.all([import("./platform-config.js"), getProfile(sub)]);
  const cap = customerCap(profile as never, (await platformConfig()).spendingCaps.enabled);
  if (!cap?.capMicro) return Number.POSITIVE_INFINITY;
  const used = Number((await ddb.send(new GetCommand({ TableName: env.tableName, Key: SPEND_MONTH_KEY(sub, thisMonth()), ConsistentRead: true }))).Item?.committedMicro ?? 0);
  return Math.max(0, cap.capMicro - used);
}

/**
 * Atomically moves `amountMicro` from balance into a reservation before calling a model.
 * Fails if the account isn't ACTIVE, the balance is too low, or too many generations run.
 */
/**
 * Codaq's raw-cost budget for free security fixes in one task, by plan: the agent loop stops fixing
 * at this amount, and a free task holds it against the platform caps while it runs.
 */
export const freeFixBudgetMicro = (plan: string) => (plan === "FREE" ? 500_000 : 1_500_000);
/** Free security-fix tasks an account may start per UTC day (Free plan / paid plans). */
export const FREE_TASKS_PER_DAY = { FREE: 2, PAID: 8 } as const;
const FREE_TASK_DAY_KEY = (sub: string, day: string) => ({ PK: `SPEND#${sub}`, SK: `FREEFIX#${day}` });

export class FreeTaskLimitError extends Error {
  readonly code = "FREE_TASK_LIMIT";
  constructor(public readonly limit: number) {
    super(`Free security fixes are limited to ${limit} a day per account.`);
  }
}

export async function reserve(input: {
  sub: string;
  amountMicro: number;
  minBalanceMicro: number;
  generationId: string;
  projectId: string;
  modelId: string;
  /** Tasks this account may run at once (by plan). */
  maxActive?: number;
  /** The account's plan (for its daily safety ceiling and the Free-tier cap). Read when omitted. */
  plan?: string;
  /**
   * The exact markup rate this task was priced at. Stamped on the reservation so the sweeper
   * back-derives raw cost at the same rate the task reserved, even if staff changed the platform
   * markup while the task was running. Defaults to the deploy-time 3× when omitted.
   */
  rate?: { numerator: number; denominator: number };
  /** A task Codaq pays for (security fixes): holds no credit, still counts as a running task. */
  free?: boolean;
}): Promise<void> {
  const { sub, amountMicro } = input;
  const rate = safeRate(input.rate);
  if (!Number.isSafeInteger(amountMicro) || amountMicro < 0 || (amountMicro === 0 && !input.free)) throw new RangeError("Invalid reservation");
  const [profileNow, { platformConfig }] = await Promise.all([getProfile(sub), import("./platform-config.js")]);
  const plan = input.plan ?? profileNow?.plan ?? "FREE";
  const [policy, caps, platform] = await Promise.all([securityPolicy(), spendCaps(), platformConfig()]);
  // The customer's own limits: a monthly spending cap and how many tasks may run at once.
  const myCap = input.free ? null : customerCap(profileNow as never, platform.spendingCaps.enabled);
  const capMonth = myCap?.capMicro ? thisMonth() : null;
  const maxActive = Math.min(input.maxActive ?? MAX_CONCURRENT_GENERATIONS, myCap?.maxActive ?? Number.POSITIVE_INFINITY);
  if (capMonth && myCap?.capMicro) {
    const used = Number((await ddb.send(new GetCommand({ TableName: env.tableName, Key: SPEND_MONTH_KEY(sub, capMonth), ConsistentRead: true }))).Item?.committedMicro ?? 0);
    if (used + amountMicro > myCap.capMicro) throw new SpendingCapError(myCap.capMicro, used);
  }
  if (policy.emergencyStop) throw new SpendPausedError("PAUSED", "Codaq has paused new AI tasks for a few minutes for maintenance. Running tasks will finish. Please try again shortly.");
  if (policy.pauseFreeAi && plan === "FREE") throw new SpendPausedError("PAUSED", "New AI tasks on the Free plan are paused for a short while. Paid plans aren't affected.");

  const day = today();
  const now = nowIso();
  // Raw (AWS) cost this reservation could reach, at the rate it was priced at.
  // A free task (security fixes, paid by Codaq) holds no customer credit but can still spend up to
  // its free-fix budget in raw cost, so that is what counts against the platform caps in flight.
  const rawEstMicro = input.free ? freeFixBudgetMicro(plan) : Math.ceil((amountMicro * rate.denominator) / rate.numerator);
  const ceilingMicro = Math.round((policy.dailyCeilingUsd[plan as keyof typeof policy.dailyCeilingUsd] ?? policy.dailyCeilingUsd.FREE) * 1_000_000);

  // 1. Platform caps, in-flight aware and atomic: a single conditional counter (no transaction,
  //    so no conflicts between customers). Rolled back below if the reservation itself fails.
  const free = plan === "FREE";
  try {
    await ddb.send(
      new UpdateCommand({
        TableName: env.tableName,
        Key: keys.statsDay(day),
        UpdateExpression: free ? "ADD committedRawMicro :e, freeCommittedRawMicro :e" : "ADD committedRawMicro :e",
        ConditionExpression: free
          ? "(attribute_not_exists(committedRawMicro) OR committedRawMicro <= :g) AND (attribute_not_exists(freeCommittedRawMicro) OR freeCommittedRawMicro <= :f)"
          : "attribute_not_exists(committedRawMicro) OR committedRawMicro <= :g",
        ExpressionAttributeValues: { ":e": rawEstMicro, ":g": caps.globalMicro - rawEstMicro, ...(free ? { ":f": caps.freeMicro - rawEstMicro } : {}) },
      }),
    );
  } catch (err) {
    if (!isConditionalFailure(err)) throw err;
    const d = await getDayStats(day);
    const globalHit = Number((d as Record<string, unknown>).committedRawMicro ?? 0) > caps.globalMicro - rawEstMicro;
    console.error(globalHit ? "GLOBAL DAILY SPEND CAP HIT" : "FREE DAILY SPEND CAP HIT", { day, caps });
    throw globalHit
      ? new SpendPausedError("CAPACITY", "Codaq is at capacity right now. Please try again later.")
      : new SpendPausedError("FREE_CAPACITY", "Free capacity for today is used up. Upgrade for priority access.");
  }
  const rollbackCaps = () =>
    ddb
      .send(new UpdateCommand({ TableName: env.tableName, Key: keys.statsDay(day), UpdateExpression: free ? "ADD committedRawMicro :e, freeCommittedRawMicro :e" : "ADD committedRawMicro :e", ExpressionAttributeValues: { ":e": -rawEstMicro } }))
      .catch((e) => console.error("cap rollback failed", e));

  for (let attempt = 0; ; attempt++) {
  try {
    await ddb.send(
      new TransactWriteCommand({
        TransactItems: [
          {
            Update: {
              TableName: env.tableName,
              Key: keys.user(sub),
              UpdateExpression:
                "SET balanceMicro = balanceMicro - :amt, reservedMicro = reservedMicro + :amt, activeGenerations = activeGenerations + :one, updatedAt = :now",
              // Restricted accounts can't start work; throttled ones run one task at a time.
              ConditionExpression:
                "#status = :active AND balanceMicro >= :amt AND balanceMicro >= :min AND activeGenerations < :maxc AND (attribute_not_exists(restrictedUntil) OR restrictedUntil < :now OR (restrictionLevel = :thr AND activeGenerations < :one))",
              ExpressionAttributeNames: { "#status": "status" },
              ExpressionAttributeValues: {
                ":amt": amountMicro,
                ":min": input.minBalanceMicro,
                ":one": 1,
                ":maxc": maxActive,
                ":active": "ACTIVE",
                ":thr": "throttled",
                ":now": now,
              },
            },
          },
          // 2. Per-account daily safety ceiling (customer credit, settled + in flight). Free tasks
          //    use no customer credit, so they don't count against it (the platform caps above do);
          //    instead they have their own per-account daily count, in the same transaction.
          ...(input.free
            ? [{
                Update: {
                  TableName: env.tableName,
                  Key: FREE_TASK_DAY_KEY(sub, day),
                  UpdateExpression: "ADD #n :one SET #ttl = if_not_exists(#ttl, :ttl)",
                  ConditionExpression: "attribute_not_exists(#n) OR #n < :lim",
                  ExpressionAttributeNames: { "#n": "count", "#ttl": "ttl" },
                  ExpressionAttributeValues: { ":one": 1, ":lim": free ? FREE_TASKS_PER_DAY.FREE : FREE_TASKS_PER_DAY.PAID, ":ttl": ttlIn(3 * 86400) },
                },
              }]
            : [{
            Update: {
              TableName: env.tableName,
              Key: SPEND_DAY_KEY(sub, day),
              UpdateExpression: "ADD committedMicro :amt SET #ttl = if_not_exists(#ttl, :ttl)",
              ConditionExpression: "attribute_not_exists(committedMicro) OR committedMicro <= :room",
              ExpressionAttributeNames: { "#ttl": "ttl" },
              ExpressionAttributeValues: { ":amt": amountMicro, ":room": ceilingMicro - amountMicro, ":ttl": ttlIn(3 * 86400) },
            },
          }]),
          // 3. The customer's own monthly cap (settled + in flight), atomic with the reservation.
          ...(capMonth && myCap?.capMicro
            ? [{
                Update: {
                  TableName: env.tableName,
                  Key: SPEND_MONTH_KEY(sub, capMonth),
                  UpdateExpression: "ADD committedMicro :amt SET #ttl = if_not_exists(#ttl, :ttl)",
                  ConditionExpression: "attribute_not_exists(committedMicro) OR committedMicro <= :room",
                  ExpressionAttributeNames: { "#ttl": "ttl" },
                  ExpressionAttributeValues: { ":amt": amountMicro, ":room": myCap.capMicro - amountMicro, ":ttl": ttlIn(70 * 86400) },
                },
              }]
            : []),
          {
            Put: {
              TableName: env.tableName,
              Item: {
                ...keys.reservation(sub, input.generationId),
                type: "RESERVATION",
                sub,
                generationId: input.generationId,
                projectId: input.projectId,
                modelId: input.modelId,
                amountMicro,
                meteredMicro: 0,
                rateNum: rate.numerator,
                rateDen: rate.denominator,
                // What this reservation added to the ceiling counters (adjusted at settle).
                spendDay: day,
                committedMicro: amountMicro,
                rawEstMicro,
                freePlan: free,
                ...(input.free ? { freeTask: true } : {}),
                ...(capMonth ? { capMonth } : {}),
                createdAt: now,
                GSI1PK: "RESV",
                GSI1SK: now,
                ttl: ttlIn(RESERVATION_TTL_SECONDS * 6),
              },
              ConditionExpression: "attribute_not_exists(PK)",
            },
          },
        ],
      }),
    );
    break;
  } catch (err) {
    // Two of this account's requests at the same instant: DynamoDB cancels one transaction with
    // TransactionConflict. That's not "out of credit": retry briefly with jitter.
    const rs = (err as { CancellationReasons?: { Code?: string }[] }).CancellationReasons ?? [];
    if (attempt < 5 && rs.some((r) => r.Code === "TransactionConflict") && !rs.some((r) => r.Code === "ConditionalCheckFailed")) {
      await new Promise((r) => setTimeout(r, 25 + Math.random() * 75 * (attempt + 1)));
      continue;
    }
    await rollbackCaps();
    if (!isConditionalFailure(err)) throw err;
    const reasons = (err as { CancellationReasons?: { Code?: string }[] }).CancellationReasons ?? [];
    if (capMonth && reasons[2]?.Code === "ConditionalCheckFailed" && reasons[0]?.Code !== "ConditionalCheckFailed") {
      const used = Number((await ddb.send(new GetCommand({ TableName: env.tableName, Key: SPEND_MONTH_KEY(sub, capMonth), ConsistentRead: true }))).Item?.committedMicro ?? 0);
      throw new SpendingCapError(myCap!.capMicro!, used);
    }
    if (input.free && reasons[1]?.Code === "ConditionalCheckFailed" && reasons[0]?.Code !== "ConditionalCheckFailed") {
      throw new FreeTaskLimitError(free ? FREE_TASKS_PER_DAY.FREE : FREE_TASKS_PER_DAY.PAID);
    }
    if (!input.free && reasons[1]?.Code === "ConditionalCheckFailed" && reasons[0]?.Code !== "ConditionalCheckFailed") {
      await signal({ kind: "spend_ceiling", sub, note: `daily ceiling $${ceilingMicro / 1e6} (${plan})`, recordOnly: true });
      throw new SpendPausedError("DAILY_CEILING", `You've reached today's safety limit of $${(ceilingMicro / 1e6).toFixed(0)} of AI usage for your plan. Your credit is untouched; new tasks resume at 00:00 UTC. Contact support if you need a higher limit.`);
    }
    const p = await getProfile(sub);
    if (!p) throw new AccountBlockedError("MISSING");
    if (p.status !== "ACTIVE") throw new AccountBlockedError(p.status);
    const active = (p as unknown as { activeGenerations: number }).activeGenerations;
    const r = p as unknown as { restrictionLevel?: string; restrictedUntil?: string };
    if (r.restrictedUntil && r.restrictedUntil > now) {
      if (r.restrictionLevel === "restricted") throw new SpendPausedError("RESTRICTED", "New tasks are paused on your account while our team reviews some recent activity. You can still view and export your work, or appeal from Settings.");
      if (active >= 1) throw new TooManyConcurrentError();
    }
    if (active >= maxActive) throw new TooManyConcurrentError();
    throw new InsufficientBalanceError(p.balanceMicro);
  }
  }
  void warnNearCeiling(sub, day, amountMicro, ceilingMicro, policy.warnAtPct);
}

/** One in-app heads-up when an account passes `warnAtPct`% of its daily ceiling. */
async function warnNearCeiling(sub: string, day: string, addedMicro: number, ceilingMicro: number, pct: number) {
  try {
    const cur = Number((await ddb.send(new GetCommand({ TableName: env.tableName, Key: SPEND_DAY_KEY(sub, day) }))).Item?.committedMicro ?? 0);
    const line = (ceilingMicro * pct) / 100;
    if (cur >= line && cur - addedMicro < line) {
      await notify(sub, { kind: "system", title: "Approaching today's usage limit", body: `You've used about ${pct}% of today's $${(ceilingMicro / 1e6).toFixed(0)} safety limit for AI usage. It resets at 00:00 UTC.` });
    }
  } catch (e) {
    console.warn("ceiling warning failed", e);
  }
}

/** Today's committed (settled + in-flight) customer spend for one account, in micro-USD. */
export async function accountSpendToday(sub: string): Promise<number> {
  return Number((await ddb.send(new GetCommand({ TableName: env.tableName, Key: SPEND_DAY_KEY(sub, today()) }))).Item?.committedMicro ?? 0);
}

/** Adjusts the ceiling counters from a reservation's estimate to its actual charge. */
async function settleCounters(sub: string, resv: Record<string, unknown> | undefined, chargeMicro: number, rawCostMicro: number) {
  if (typeof resv?.capMonth === "string") await settleMonth(sub, resv.capMonth, chargeMicro - Number(resv.committedMicro ?? resv.amountMicro ?? 0));
  const day = typeof resv?.spendDay === "string" ? resv.spendDay : today();
  const committed = Number(resv?.committedMicro ?? 0);
  const est = Number(resv?.rawEstMicro ?? 0);
  const free = Boolean(resv?.freePlan);
  await Promise.all([
    chargeMicro - committed !== 0 &&
      ddb.send(new UpdateCommand({ TableName: env.tableName, Key: SPEND_DAY_KEY(sub, day), UpdateExpression: "ADD committedMicro :d SET #ttl = if_not_exists(#ttl, :ttl)", ExpressionAttributeNames: { "#ttl": "ttl" }, ExpressionAttributeValues: { ":d": chargeMicro - committed, ":ttl": ttlIn(3 * 86400) } })),
    rawCostMicro - est !== 0 &&
      ddb.send(new UpdateCommand({ TableName: env.tableName, Key: keys.statsDay(day), UpdateExpression: free ? "ADD committedRawMicro :d, freeCommittedRawMicro :d" : "ADD committedRawMicro :d", ExpressionAttributeValues: { ":d": rawCostMicro - est } })),
  ]).catch((e) => console.error("ceiling counter settle failed", e));
}

/** Records the live metered cost on a reservation, so a crash is settled at the right amount. */
export async function recordMetered(sub: string, generationId: string, meteredMicro: number) {
  await ddb
    .send(
      new UpdateCommand({
        TableName: env.tableName,
        Key: keys.reservation(sub, generationId),
        UpdateExpression: "SET meteredMicro = :m",
        ConditionExpression: "attribute_exists(PK)",
        ExpressionAttributeValues: { ":m": meteredMicro },
      }),
    )
    .catch(() => undefined);
}

export interface SettleResult {
  chargedMicro: number;
  shortfallMicro: number;
  balanceMicro: number;
  alreadySettled: boolean;
}

/**
 * Converts a reservation into the actual charge and refunds the remainder.
 * If the actual charge exceeds the reservation (input estimate was low), the extra is taken
 * from the remaining balance down to zero; anything beyond is recorded as a shortfall.
 */
export async function settle(input: {
  sub: string;
  generationId: string;
  reservedMicro: number;
  chargeMicro: number;
  rawCostMicro: number;
  modelId: string;
  projectId: string;
  inputTokens: number;
  outputTokens: number;
  plan: string;
  reason?: string;
}): Promise<SettleResult> {
  const { sub, generationId, reservedMicro } = input;
  let charge = input.chargeMicro;
  let shortfall = 0;
  const resvItem = (await ddb.send(new GetCommand({ TableName: env.tableName, Key: keys.reservation(sub, generationId), ConsistentRead: true }))).Item;

  for (let attempt = 0; attempt < 3; attempt++) {
    const profile = await getProfile(sub);
    if (!profile) throw new Error("Profile missing at settle");
    const extra = charge - reservedMicro;
    if (extra > profile.balanceMicro) {
      shortfall = extra - profile.balanceMicro;
      charge = reservedMicro + profile.balanceMicro;
    }
    const delta = reservedMicro - charge; // refund (+) or extra charge (−) to balance
    try {
      await ddb.send(
        new TransactWriteCommand({
          TransactItems: [
            {
              Delete: {
                TableName: env.tableName,
                Key: keys.reservation(sub, generationId),
                ConditionExpression: "attribute_exists(PK)",
              },
            },
            {
              Update: {
                TableName: env.tableName,
                Key: keys.user(sub),
                UpdateExpression:
                  "SET balanceMicro = balanceMicro + :delta, reservedMicro = reservedMicro - :resv, activeGenerations = activeGenerations - :one, updatedAt = :now ADD lifetimeSpendMicro :charge, lifetimeRawCostMicro :raw, promptCount :one",
                // DynamoDB conditions can't do arithmetic: "balance + delta >= 0" ⇔ "balance >= -delta".
                ConditionExpression: "balanceMicro >= :need",
                ExpressionAttributeValues: {
                  ":delta": delta,
                  ":need": Math.max(0, -delta),
                  ":resv": reservedMicro,
                  ":one": 1,
                  ":charge": charge,
                  ":raw": input.rawCostMicro,
                  ":now": nowIso(),
                },
              },
            },
            {
              Put: {
                TableName: env.tableName,
                Item: ledgerItem(sub, "USAGE", -charge, {
                  generationId,
                  projectId: input.projectId,
                  modelId: input.modelId,
                  inputTokens: input.inputTokens,
                  outputTokens: input.outputTokens,
                  rawCostMicro: input.rawCostMicro,
                  shortfallMicro: shortfall || undefined,
                  reason: input.reason,
                }),
              },
            },
          ],
        }),
      );
      await recordStats({ rawCostMicro: input.rawCostMicro, chargeMicro: charge, plan: input.plan, shortfallMicro: shortfall, modelId: input.modelId });
      await settleCounters(sub, resvItem, charge, input.rawCostMicro);
      return {
        chargedMicro: charge,
        shortfallMicro: shortfall,
        balanceMicro: profile.balanceMicro + delta,
        alreadySettled: false,
      };
    } catch (err) {
      if (!isConditionalFailure(err)) throw err;
      // Either already settled (reservation gone) or balance moved concurrently — re-check.
      const resv = await ddb.send(
        new GetCommand({ TableName: env.tableName, Key: keys.reservation(sub, generationId), ConsistentRead: true }),
      );
      if (!resv.Item) {
        const p = await getProfile(sub);
        return { chargedMicro: 0, shortfallMicro: 0, balanceMicro: p?.balanceMicro ?? 0, alreadySettled: true };
      }
      charge = input.chargeMicro;
      shortfall = 0;
    }
  }
  throw new Error("Settle failed after retries");
}

/** Aggregated platform financials for the admin dashboard and the spend kill-switch. */
async function recordStats(s: { rawCostMicro: number; chargeMicro: number; plan: string; shortfallMicro: number; modelId?: string }) {
  const values = {
    ":raw": s.rawCostMicro,
    ":rev": s.chargeMicro,
    ":short": s.shortfallMicro,
    // Code-runner sessions are compute, not AI requests.
    ":one": s.modelId === "code-runner" ? 0 : 1,
    ":freeRaw": s.plan === "FREE" ? s.rawCostMicro : 0,
  };
  const expr =
    "ADD rawCostMicro :raw, chargedMicro :rev, shortfallMicro :short, generations :one, freeRawCostMicro :freeRaw";
  await Promise.all([
    ddb.send(new UpdateCommand({ TableName: env.tableName, Key: keys.statsGlobal(), UpdateExpression: expr, ExpressionAttributeValues: values })),
    ddb
      .send(
        new UpdateCommand({
          TableName: env.tableName,
          Key: keys.statsDay(today()),
          UpdateExpression: expr,
          ExpressionAttributeValues: values,
          ReturnValues: "UPDATED_NEW",
        }),
      )
      .then((r) => alertOnCapCrossings(r.Attributes, s.rawCostMicro, s.plan === "FREE" ? s.rawCostMicro : 0)),
  ]).catch((e) => console.error("stats update failed", e));
}

/**
 * Tells staff when today's spend passes 80% and 100% of a daily cap. Each update adds a distinct
 * slice to an atomic counter, so exactly one update crosses each line: no duplicate alerts.
 */
async function alertOnCapCrossings(totals: Record<string, unknown> | undefined, addedMicro: number, addedFreeMicro: number) {
  if (!totals || addedMicro <= 0) return;
  const caps = await spendCaps().catch(() => null);
  if (!caps) return;
  const usd = (m: number) => `$${(m / 1e6).toLocaleString("en-US", { maximumFractionDigits: 0 })}`;
  const check = async (label: string, after: number, added: number, cap: number) => {
    if (cap <= 0 || added <= 0) return;
    const before = after - added;
    for (const pct of [80, 100]) {
      const line = (cap * pct) / 100;
      if (before < line && after >= line) {
        const what = pct === 100 ? `reached its cap of ${usd(cap)}. New AI requests are paused until midnight UTC.` : `has used ${pct}% of its ${usd(cap)} cap (${usd(after)} so far).`;
        await notifyStaff(`Codaq ${env.stage}: ${label} spend at ${pct}% of today's cap`, `${label} AI spend today ${what} Owners and admins can raise the cap in Console → Settings → Daily AI spend caps.`);
      }
    }
  };
  await Promise.all([
    check("All customers", Number(totals.rawCostMicro ?? 0), addedMicro, caps.globalMicro),
    check("Free tier", Number(totals.freeRawCostMicro ?? 0), addedFreeMicro, caps.freeMicro),
  ]);
}

/**
 * Adds to named counters on today's and the all-time STATS items (for the staff console).
 * Counter names may contain letters, digits, "_" and "-" (e.g. "model_claude-sonnet-4-6_count").
 * Best effort: a failed stats write never fails the request that triggered it.
 */
export async function addStats(counters: Record<string, number>) {
  const entries = Object.entries(counters).filter(([k, v]) => /^[\w-]{1,100}$/.test(k) && Number.isFinite(v) && v !== 0);
  if (!entries.length) return;
  const names = Object.fromEntries(entries.map(([k], i) => [`#c${i}`, k]));
  const values = Object.fromEntries(entries.map(([, v], i) => [`:c${i}`, Math.round(v)]));
  const UpdateExpression = `ADD ${entries.map((_, i) => `#c${i} :c${i}`).join(", ")}`;
  await Promise.all(
    [keys.statsGlobal(), keys.statsDay(today())].map((Key) =>
      ddb.send(new UpdateCommand({ TableName: env.tableName, Key, UpdateExpression, ExpressionAttributeNames: names, ExpressionAttributeValues: values })),
    ),
  ).catch((e) => console.error("stats update failed", e));
}

export async function getDayStats(day = today()) {
  const res = await ddb.send(new GetCommand({ TableName: env.tableName, Key: keys.statsDay(day) }));
  return (res.Item ?? {}) as { rawCostMicro?: number; freeRawCostMicro?: number; chargedMicro?: number };
}

/**
 * Charges a usage fee that isn't tied to a task (e.g. one day of an app's database). Takes what
 * the balance allows — the balance never goes below zero — and records the rest as shortfall.
 * Idempotent per `idempotencyKey`: a re-run of the same day charges nothing.
 */
export async function chargeUsage(input: { sub: string; kind: LedgerKind; chargeMicro: number; rawMicro: number; idempotencyKey: string; details: Record<string, unknown> }): Promise<{ charged: number; shortfall: number; duplicate: boolean }> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const profile = await getProfile(input.sub);
    if (!profile) return { charged: 0, shortfall: input.chargeMicro, duplicate: false };
    const take = Math.max(0, Math.min(profile.balanceMicro, input.chargeMicro));
    const shortfall = input.chargeMicro - take;
    try {
      await ddb.send(
        new TransactWriteCommand({
          TransactItems: [
            { Put: { TableName: env.tableName, Item: { PK: `USAGECHARGE#${input.idempotencyKey}`, SK: "CHARGE", sub: input.sub, createdAt: nowIso(), ttl: ttlIn(400 * 86400) }, ConditionExpression: "attribute_not_exists(PK)" } },
            {
              Update: {
                TableName: env.tableName,
                Key: keys.user(input.sub),
                UpdateExpression: "SET balanceMicro = balanceMicro - :take, updatedAt = :now ADD lifetimeSpendMicro :take, lifetimeRawCostMicro :raw",
                ConditionExpression: "attribute_exists(PK) AND balanceMicro >= :take",
                ExpressionAttributeValues: { ":take": take, ":raw": input.rawMicro, ":now": nowIso() },
              },
            },
            { Put: { TableName: env.tableName, Item: ledgerItem(input.sub, input.kind, -take, { ...input.details, rawMicro: input.rawMicro, shortfallMicro: shortfall }) } },
          ],
        }),
      );
      await addStats({ [`usage_${input.kind.toLowerCase()}_raw_micro`]: input.rawMicro, [`usage_${input.kind.toLowerCase()}_charged_micro`]: take, ...(shortfall ? { [`usage_${input.kind.toLowerCase()}_shortfall_micro`]: shortfall } : {}) });
      return { charged: take, shortfall, duplicate: false };
    } catch (err) {
      const reasons = (err as { CancellationReasons?: { Code?: string }[] }).CancellationReasons;
      if (reasons?.[0]?.Code === "ConditionalCheckFailed") return { charged: 0, shortfall: 0, duplicate: true };
      if (!isConditionalFailure(err)) throw err;
      // The balance changed between the read and the write (a task settled): retry with the new balance.
    }
  }
  throw new Error("Could not charge usage: the balance kept changing.");
}

/**
 * Gives back a usage charge (e.g. a paid video clip that failed). Idempotent per charge key; the
 * money returns to the balance and the refund is its own ledger line.
 */
export async function refundUsage(sub: string, amountMicro: number, chargeKey: string, reason: string): Promise<void> {
  if (amountMicro <= 0) return;
  try {
    await ddb.send(
      new TransactWriteCommand({
        TransactItems: [
          { Put: { TableName: env.tableName, Item: { PK: `USAGEREFUND#${chargeKey}`, SK: "REFUND", sub, createdAt: nowIso(), ttl: ttlIn(400 * 86400) }, ConditionExpression: "attribute_not_exists(PK)" } },
          { Update: { TableName: env.tableName, Key: keys.user(sub), UpdateExpression: "SET balanceMicro = balanceMicro + :amt, updatedAt = :now ADD lifetimeSpendMicro :neg", ConditionExpression: "attribute_exists(PK)", ExpressionAttributeValues: { ":amt": amountMicro, ":neg": -amountMicro, ":now": nowIso() } } },
          { Put: { TableName: env.tableName, Item: ledgerItem(sub, "USAGE_REFUND", amountMicro, { chargeKey, reason }) } },
        ],
      }),
    );
  } catch (err) {
    const reasons = (err as { CancellationReasons?: { Code?: string }[] }).CancellationReasons;
    if (reasons?.[0]?.Code === "ConditionalCheckFailed") return; // already refunded
    throw err;
  }
}

/** Admin credit top-up / deduction. Never takes a balance below zero. */
export async function adminAdjust(input: { sub: string; amountMicro: number; adminSub: string; note: string }) {
  if (!Number.isSafeInteger(input.amountMicro) || input.amountMicro === 0) throw new RangeError("Invalid amount");
  await ddb.send(
    new TransactWriteCommand({
      TransactItems: [
        {
          Update: {
            TableName: env.tableName,
            Key: keys.user(input.sub),
            UpdateExpression: "SET balanceMicro = balanceMicro + :amt, updatedAt = :now",
            ConditionExpression: "attribute_exists(PK) AND balanceMicro >= :need",
            ExpressionAttributeValues: { ":amt": input.amountMicro, ":need": Math.max(0, -input.amountMicro), ":now": nowIso() },
          },
        },
        {
          Put: {
            TableName: env.tableName,
            Item: ledgerItem(input.sub, "ADMIN_ADJUSTMENT", input.amountMicro, { adminSub: input.adminSub, note: input.note }),
          },
        },
      ],
    }),
  );
}

/** Sets the balance to a plan's credit allowance plus any bought credit kept (billing and renewals). */
export async function grantPlanCredits(input: {
  sub: string;
  plan: UserProfile["plan"];
  creditsMicro: number;
  periodEnd?: string;
  source: string;
  idempotencyKey: string;
  /** What the customer actually paid (revenue), recorded on the ledger entry. */
  paidMicro?: number;
  /** Bought pay-as-you-go credit that stays on top of the plan credit (see purchasedCreditKept). */
  purchasedKeptMicro?: number;
}) {
  const kept = Math.max(0, input.purchasedKeptMicro ?? 0);
  await ddb.send(
    new TransactWriteCommand({
      TransactItems: [
        {
          Put: {
            TableName: env.tableName,
            Item: { PK: `GRANT#${input.idempotencyKey}`, SK: "GRANT", ttl: ttlIn(90 * 86400) },
            ConditionExpression: "attribute_not_exists(PK)",
          },
        },
        {
          Update: {
            TableName: env.tableName,
            Key: keys.user(input.sub),
            // Plan credit replaces (does not stack on) the previous period's remainder. Bought
            // credit that wasn't used yet is kept on top.
            UpdateExpression:
              "SET balanceMicro = :bal, periodCreditsMicro = :c, purchasedMicro = :kept, #plan = :plan, GSI2PK = :g, currentPeriodEnd = :end, updatedAt = :now",
            ConditionExpression: "attribute_exists(PK)",
            ExpressionAttributeNames: { "#plan": "plan" },
            ExpressionAttributeValues: {
              ":c": input.creditsMicro,
              ":bal": input.creditsMicro + kept,
              ":kept": kept,
              ":plan": input.plan,
              ":g": "USERS",
              ":end": input.periodEnd ?? null,
              ":now": nowIso(),
            },
          },
        },
        {
          Put: {
            TableName: env.tableName,
            Item: ledgerItem(input.sub, "PLAN_CREDIT", input.creditsMicro, { plan: input.plan, source: input.source, paidMicro: input.paidMicro, purchasedKeptMicro: kept || undefined }),
          },
        },
      ],
    }),
  );
}

/**
 * Adds bought pay-as-you-go credit. It stacks on the balance, is remembered as bought credit (so
 * renewals and a plan ending don't remove it) and moves a Free account to Pay as you go.
 * Idempotent per payment reference.
 */
export async function addPurchasedCredit(input: { sub: string; creditMicro: number; paidMicro: number; reference: string }) {
  const profile = await getProfile(input.sub);
  if (!profile) throw new Error("account not found");
  const plan = profile.plan === "FREE" ? "PAYG" : profile.plan;
  await ddb.send(
    new TransactWriteCommand({
      TransactItems: [
        { Put: { TableName: env.tableName, Item: { PK: `GRANT#bachs:${input.reference}`, SK: "GRANT", ttl: ttlIn(400 * 86400) }, ConditionExpression: "attribute_not_exists(PK)" } },
        {
          Update: {
            TableName: env.tableName,
            Key: keys.user(input.sub),
            UpdateExpression: "SET #plan = :plan, updatedAt = :now ADD balanceMicro :c, purchasedMicro :c",
            ConditionExpression: "attribute_exists(PK)",
            ExpressionAttributeNames: { "#plan": "plan" },
            ExpressionAttributeValues: { ":plan": plan, ":c": input.creditMicro, ":now": nowIso() },
          },
        },
        { Put: { TableName: env.tableName, Item: ledgerItem(input.sub, "PAYG_CREDIT", input.creditMicro, { source: `bachs:${input.reference}`, paidMicro: input.paidMicro, note: "Pay-as-you-go credit" }) } },
      ],
    }),
  );
  return { plan };
}

/** Credit a refund takes back: the refunded share of what the payment granted (pure, tested). */
export function clawbackAmount(p: { grantedMicro: number; paidMinor: number; refundedMinor: number; alreadyClawedMicro: number }): number {
  if (!(p.grantedMicro > 0) || !(p.paidMinor > 0) || !(p.refundedMinor > 0)) return 0;
  const share = Math.min(1, p.refundedMinor / p.paidMinor);
  return Math.max(0, Math.min(p.grantedMicro - p.alreadyClawedMicro, Math.round(p.grantedMicro * share)));
}

/**
 * Takes back the credit a refunded payment granted, once per refund (`refundId`), in proportion
 * to the amount refunded, and never more than the payment granted in total. The balance never
 * goes below zero: credit the customer already used is recorded as a shortfall for staff.
 * Bought pay-as-you-go credit is reduced with it.
 */
export async function clawbackRefund(input: { reference: string; refundId: string; refundedMinor: number; actor: string }): Promise<{ applied: boolean; reason?: string; sub?: string; takenMicro?: number; shortfallMicro?: number }> {
  const pay = (await ddb.send(new GetCommand({ TableName: env.tableName, Key: { PK: `PAYMENT#${input.reference}`, SK: "DONE" }, ConsistentRead: true }))).Item;
  if (!pay?.sub) return { applied: false, reason: "unknown payment" };
  const sub = String(pay.sub);
  if (!(Number(pay.grantedMicro) > 0) || !(Number(pay.amountMinor) > 0)) return { applied: false, reason: "payment predates refund tracking", sub };
  for (let attempt = 0; attempt < 3; attempt++) {
    const [profile, cur] = await Promise.all([
      getProfile(sub),
      ddb.send(new GetCommand({ TableName: env.tableName, Key: { PK: `PAYMENT#${input.reference}`, SK: "DONE" }, ConsistentRead: true })).then((r) => r.Item!),
    ]);
    if (!profile) return { applied: false, reason: "account not found", sub };
    const clawed = Number(cur.clawedMicro ?? 0);
    const target = clawbackAmount({ grantedMicro: Number(cur.grantedMicro), paidMinor: Number(cur.amountMinor), refundedMinor: input.refundedMinor, alreadyClawedMicro: clawed });
    if (target === 0) return { applied: false, reason: "nothing left to take back", sub };
    const take = Math.min(profile.balanceMicro, target);
    const shortfall = target - take;
    const purchasedAfter = cur.kind === "topup" ? Math.max(0, Number(profile.purchasedMicro ?? 0) - take) : Number(profile.purchasedMicro ?? 0);
    try {
      await ddb.send(
        new TransactWriteCommand({
          TransactItems: [
            { Put: { TableName: env.tableName, Item: { PK: `CLAWBACK#${input.refundId}`, SK: "DONE", sub, reference: input.reference, createdAt: nowIso(), ttl: ttlIn(400 * 86400) }, ConditionExpression: "attribute_not_exists(PK)" } },
            {
              Update: {
                TableName: env.tableName,
                Key: { PK: `PAYMENT#${input.reference}`, SK: "DONE" },
                UpdateExpression: "SET clawedMicro = :after",
                ConditionExpression: clawed ? "clawedMicro = :before" : "attribute_not_exists(clawedMicro)",
                ExpressionAttributeValues: { ":after": clawed + target, ...(clawed ? { ":before": clawed } : {}) },
              },
            },
            {
              Update: {
                TableName: env.tableName,
                Key: keys.user(sub),
                UpdateExpression: "SET balanceMicro = balanceMicro - :take, purchasedMicro = :p, updatedAt = :now",
                ConditionExpression: "balanceMicro >= :take",
                ExpressionAttributeValues: { ":take": take, ":p": purchasedAfter, ":now": nowIso() },
              },
            },
            { Put: { TableName: env.tableName, Item: ledgerItem(sub, "REFUND", -take, { source: `bachs:${input.reference}`, refundId: input.refundId, refundedMinor: input.refundedMinor, shortfallMicro: shortfall || undefined, note: "Credit removed for a refunded payment" }) } },
          ],
        }),
      );
      return { applied: true, sub, takenMicro: take, shortfallMicro: shortfall };
    } catch (err) {
      const reasons = (err as { CancellationReasons?: { Code?: string }[] }).CancellationReasons;
      if (reasons?.[0]?.Code === "ConditionalCheckFailed") return { applied: false, reason: "already applied", sub };
      if (!isConditionalFailure(err)) throw err;
      // Balance or clawed total moved concurrently: re-read and retry.
    }
  }
  throw new Error("Could not apply the refund clawback: the balance kept changing.");
}

/** Moves the monthly cap counter from the reservation to the real charge, then sends warnings. */
async function settleMonth(sub: string, month: string, deltaMicro: number) {
  try {
    const r = await ddb.send(new UpdateCommand({ TableName: env.tableName, Key: SPEND_MONTH_KEY(sub, month), UpdateExpression: "ADD committedMicro :d", ExpressionAttributeValues: { ":d": deltaMicro }, ReturnValues: "ALL_NEW" }));
    const { spendingCapWarnings } = await import("./spending-caps.js");
    await spendingCapWarnings(sub, month, Number(r.Attributes?.committedMicro ?? 0), (r.Attributes?.warned as number[] | undefined) ?? []);
  } catch (e) {
    console.warn("monthly cap settle failed", e);
  }
}

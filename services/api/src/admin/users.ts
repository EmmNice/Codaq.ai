import { purgeAccount, requestAccountDeletion, restoreAccount } from "../lib/deletion.js";
/** User management: search, account detail, and account actions (status, credits, plan). */
import { DAY, hit } from "../lib/rate.js";
import {
  AdminDisableUserCommand,
  AdminEnableUserCommand,
  AdminUserGlobalSignOutCommand,
  CognitoIdentityProviderClient,
} from "@aws-sdk/client-cognito-identity-provider";
import { QueryCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { canonicalEmail, isCustomerId, keys, securityAlert, usd, type AccountStatus, type UserProfile } from "@codaq/core";
import { z } from "zod";
import { ddb, isConditionalFailure, nowIso, queryFill, ttlIn } from "../lib/db.js";
import { env } from "../lib/env.js";
import { HttpError } from "../lib/http.js";
import { adminAdjust, getProfile } from "../lib/ledger.js";
import { emailLinks, sendEmail } from "../lib/email.js";
import { encodeCursor, decodeCursor, Reason, staffAudit } from "./common.js";
import { subForCustomerId } from "../lib/customer-id.js";
import { creditLimitFor, requirePermission, type Staff } from "./rbac.js";

const cognito = new CognitoIdentityProviderClient({});

export const UserActionBody = z.discriminatedUnion("action", [
  z.object({ action: z.literal("SET_STATUS"), status: z.enum(["ACTIVE", "SUSPENDED", "BANNED"]), reason: Reason }),
  z.object({ action: z.literal("ADJUST_CREDITS"), amountUsd: z.number().min(-1000).max(1000).refine((n) => n !== 0), reason: Reason }),
  z.object({ action: z.literal("SET_PLAN"), plan: z.enum(["FREE", "PAYG", "PRO", "SCALE", "TEAM"]), reason: Reason }),
  /** Closes the account now; it is permanently deleted after 14 days unless restored. */
  z.object({ action: z.literal("DELETE_ACCOUNT"), reason: Reason, confirmEmail: z.string().trim().min(3).max(254) }),
  /** Gives a closed account back to its owner within the 14 days. */
  z.object({ action: z.literal("RESTORE_ACCOUNT"), reason: Reason }),
  /** Permanent, immediate wipe (e.g. a verified legal erasure request). Ledger is kept. */
  z.object({ action: z.literal("PURGE_ACCOUNT"), reason: Reason, confirmEmail: z.string().trim().min(3).max(254) }),
]);
export type UserAction = z.infer<typeof UserActionBody>;

/** Fields of a customer profile the console is allowed to see. */
export function toUserSummary(u: Record<string, unknown>) {
  return {
    sub: u.sub,
    customerId: u.customerId,
    email: u.email,
    name: u.name,
    username: u.username,
    purchasedMicro: u.purchasedMicro ?? 0,
    plan: u.plan,
    status: u.status,
    balanceMicro: u.balanceMicro,
    reservedMicro: u.reservedMicro,
    periodCreditsMicro: u.periodCreditsMicro,
    lifetimeSpendMicro: u.lifetimeSpendMicro,
    lifetimeRawCostMicro: u.lifetimeRawCostMicro,
    promptCount: u.promptCount,
    signupIp: u.signupIp,
    flaggedReason: u.flaggedReason,
    currentPeriodEnd: u.currentPeriodEnd,
    createdAt: u.createdAt,
    updatedAt: u.updatedAt,
    deletionRequestedAt: u.deletionRequestedAt,
    purgeAfter: u.purgeAfter,
    supersededBy: u.supersededBy,
  };
}

/**
 * A customer by customer ID (cdq_…), email or internal id (sub). Used wherever staff type in
 * "which customer", so they never need the internal id.
 */
export async function findCustomer(ref: string) {
  const q = ref.trim();
  if (isCustomerId(q)) {
    const sub = await subForCustomerId(q);
    return sub ? getProfile(sub) : null;
  }
  if (q.includes("@")) {
    const res = await ddb.send(
      new QueryCommand({ TableName: env.tableName, IndexName: "GSI1", KeyConditionExpression: "GSI1PK = :pk", ExpressionAttributeValues: { ":pk": `EMAIL#${canonicalEmail(q)}` } }),
    );
    const sub = res.Items?.[0]?.sub;
    return sub ? getProfile(String(sub)) : null;
  }
  return getProfile(q);
}

export async function listUsers(q: string | undefined, status: string | undefined, plan: string | undefined, cursor?: string) {
  if (q?.includes("@")) {
    const res = await ddb.send(
      new QueryCommand({
        TableName: env.tableName,
        IndexName: "GSI1",
        KeyConditionExpression: "GSI1PK = :pk",
        ExpressionAttributeValues: { ":pk": `EMAIL#${canonicalEmail(q)}` },
      }),
    );
    const users = (await Promise.all((res.Items ?? []).map((i) => getProfile(String(i.sub))))).filter(Boolean);
    // Not a full address ("@gmail.com", "ada@"): look for it inside emails instead.
    if (!users.length) return searchUsers(q, status, plan, cursor);
    return { users: users.map((u) => toUserSummary(u as unknown as Record<string, unknown>)), cursor: null };
  }
  if (q && (isCustomerId(q) || /^[0-9a-f-]{36}$/i.test(q))) {
    const u = await findCustomer(q);
    return { users: u ? [toUserSummary(u as unknown as Record<string, unknown>)] : [], cursor: null };
  }
  if (q) return searchUsers(q, status, plan, cursor);
  const filters: string[] = [];
  const names: Record<string, string> = {};
  const values: Record<string, unknown> = { ":pk": "USERS" };
  if (status) {
    filters.push("#s = :status");
    names["#s"] = "status";
    values[":status"] = status;
  }
  if (plan) {
    filters.push("#p = :plan");
    names["#p"] = "plan";
    values[":plan"] = plan;
  }
  // Status/plan filters apply after Limit: keep reading so a filtered page isn't empty.
  const res = await queryFill(
    {
      TableName: env.tableName,
      IndexName: "GSI2",
      KeyConditionExpression: "GSI2PK = :pk",
      FilterExpression: filters.length ? filters.join(" AND ") : undefined,
      ExpressionAttributeNames: filters.length ? names : undefined,
      ExpressionAttributeValues: values,
      ScanIndexForward: false,
      Limit: filters.length ? 200 : 50,
      ExclusiveStartKey: decodeCursor(cursor),
    },
    filters.length ? 50 : 1,
  );
  return { users: res.items.map(toUserSummary), cursor: encodeCursor(res.lastKey) };
}

export async function userDetail(sub: string) {
  const profile = await getProfile(sub);
  if (!profile) throw new HttpError(404, "USER_NOT_FOUND");
  const userItems = (prefix: string, limit: number) =>
    ddb.send(
      new QueryCommand({
        TableName: env.tableName,
        KeyConditionExpression: "PK = :pk AND begins_with(SK, :p)",
        ExpressionAttributeValues: { ":pk": `USER#${sub}`, ":p": prefix },
        ScanIndexForward: false,
        Limit: limit,
      }),
    );
  const [ledger, projects, runs, integrations, alerts] = await Promise.all([
    userItems("LEDGER#", 100),
    userItems("PROJECT#", 100),
    userItems("RUN#", 25),
    userItems("INTEGRATION#", 10),
    ddb.send(
      new QueryCommand({
        TableName: env.tableName,
        IndexName: "GSI1",
        KeyConditionExpression: "GSI1PK = :pk AND begins_with(GSI1SK, :f)",
        ExpressionAttributeValues: { ":pk": `USER#${sub}`, ":f": "FRAUD#" },
        ScanIndexForward: false,
        Limit: 50,
      }),
    ),
  ]);
  const ledgerItems = ledger.Items ?? [];
  const usage = ledgerItems.filter((e) => e.kind === "USAGE");
  return {
    user: toUserSummary(profile as unknown as Record<string, unknown>),
    usage: {
      // From the latest 100 ledger entries; lifetime totals are on the profile.
      recentGenerations: usage.filter((e) => e.modelId !== "code-runner").length,
      recentRuns: usage.filter((e) => e.modelId === "code-runner").length,
      recentChargedMicro: usage.reduce((s, e) => s - Number(e.amountMicro ?? 0), 0),
    },
    ledger: ledgerItems.map((e) => ({
      kind: e.kind,
      amountMicro: e.amountMicro,
      modelId: e.modelId,
      inputTokens: e.inputTokens,
      outputTokens: e.outputTokens,
      rawCostMicro: e.rawCostMicro,
      note: e.note,
      reason: e.reason,
      adminSub: e.adminSub,
      createdAt: e.createdAt,
    })),
    projects: (projects.Items ?? []).map((p) => ({
      projectId: p.projectId,
      name: p.name,
      version: p.version,
      fileCount: p.fileCount,
      publishedUrl: p.publishedUrl,
      deployments: Object.keys(p.deployments ?? {}),
      updatedAt: p.updatedAt,
    })),
    runs: (runs.Items ?? []).map((r) => ({ runId: r.runId, projectId: r.projectId, language: r.language, status: r.status, minutes: r.minutes, chargedMicro: r.chargedMicro, stopReason: r.stopReason, startedAt: r.startedAt })),
    // Connected providers only; tokens never leave the platform.
    integrations: (integrations.Items ?? []).map((i) => ({ provider: i.provider, account: i.account, tokenHint: i.tokenHint, connectedAt: i.connectedAt })),
    fraudAlerts: alerts.Items ?? [],
  };
}

export async function userAction(staff: Staff, sub: string, body: UserAction, idempotencyKey?: string) {
  if (sub === staff.sub) throw new HttpError(400, "CANNOT_CHANGE_SELF");
  const profile = (await getProfile(sub)) as UserProfile | null;
  if (!profile) throw new HttpError(404, "USER_NOT_FOUND");
  // Staff and customer accounts are separate (different user pools, different IDs), even with the
  // same email. A staff member may still not act on the customer account registered to their own
  // email: that's a conflict of interest, so another staff member has to do it.
  if (staff.email && canonicalEmail(staff.email) === profile.canonicalEmail) {
    throw new HttpError(403, "OWN_CUSTOMER_ACCOUNT", "This customer account uses your own email. Ask another staff member to make this change.");
  }

  if (idempotencyKey) {
    try {
      await ddb.send(
        new UpdateCommand({
          TableName: env.tableName,
          Key: { PK: `IDEMP#${staff.sub}#${idempotencyKey.slice(0, 100)}`, SK: "IDEMP" },
          UpdateExpression: "SET createdAt = :now, #ttl = :ttl",
          ConditionExpression: "attribute_not_exists(PK)",
          ExpressionAttributeNames: { "#ttl": "ttl" },
          ExpressionAttributeValues: { ":now": nowIso(), ":ttl": ttlIn(86_400) },
        }),
      );
    } catch (e) {
      if (isConditionalFailure(e)) return toUserSummary((await getProfile(sub)) as unknown as Record<string, unknown>);
      throw e;
    }
  }

  if (body.action === "DELETE_ACCOUNT" || body.action === "PURGE_ACCOUNT") {
    requirePermission(staff, "users:ban");
    if (body.confirmEmail.toLowerCase() !== profile.email.toLowerCase()) throw new HttpError(400, "CONFIRMATION_MISMATCH", "Type the customer's email exactly to confirm.");
    const summary = toUserSummary(profile as unknown as Record<string, unknown>);
    if (body.action === "DELETE_ACCOUNT") {
      const r = await requestAccountDeletion(sub, staff.sub);
      await staffAudit(staff, "DELETE_ACCOUNT", sub, { reason: body.reason, ...r });
      return { ...toUserSummary((await getProfile(sub)) as unknown as Record<string, unknown>), ...r };
    }
    const result = await purgeAccount(sub, staff.sub);
    await staffAudit(staff, "PURGE_ACCOUNT", sub, { reason: body.reason, ...result });
    return { ...summary, deleted: true, ...result };
  }
  if (body.action === "RESTORE_ACCOUNT") {
    requirePermission(staff, "users:ban");
    const r = await restoreAccount(sub, staff.sub);
    await staffAudit(staff, "RESTORE_ACCOUNT", sub, { reason: body.reason, ...r });
    return toUserSummary((await getProfile(sub)) as unknown as Record<string, unknown>);
  }

  if (body.action === "SET_STATUS") {
    if (body.status === "BANNED") requirePermission(staff, "users:ban");
    await setStatus(profile, body.status);
    if ((body.status === "SUSPENDED" || body.status === "BANNED") && profile.email) {
      // Branded account-security notice (best-effort; no-op unless SES is enabled for this stage).
      await sendEmail({
        to: profile.email,
        category: "security",
        content: securityAlert(
          {
            title: body.status === "BANNED" ? "Your Codaq account has been closed" : "Your Codaq account has been suspended",
            detail: `An administrator ${body.status === "BANNED" ? "closed" : "suspended"} your account. If you believe this is a mistake, reply to this email or contact support.`,
            actionUrl: env.publicSiteUrl,
          },
          emailLinks(),
        ),
      }).catch(() => undefined);
    }
  } else if (body.action === "ADJUST_CREDITS") {
    const limit = creditLimitFor(staff);
    if (limit === 0) throw new HttpError(403, "FORBIDDEN", "Your role cannot adjust customer credit.");
    if (Math.abs(body.amountUsd) > limit) throw new HttpError(403, "OVER_LIMIT", `Your role can adjust at most $${limit} per action.`);
    // Repeating small adjustments mustn't add up to more than one person may give without a second
    // approver: per staff member, at most 2x the per-action limit a day; per customer, the limit.
    const cents = Math.round(Math.abs(body.amountUsd) * 100);
    const [byStaff, byCustomer] = await Promise.all([hit("CREDITADJ_STAFF", staff.sub, DAY, cents), hit("CREDITADJ_CUSTOMER", sub, DAY, cents)]);
    if (byStaff > limit * 200 || byCustomer > limit * 100) {
      await Promise.all([hit("CREDITADJ_STAFF", staff.sub, DAY, -cents), hit("CREDITADJ_CUSTOMER", sub, DAY, -cents)]).catch(() => undefined);
      throw new HttpError(403, "DAILY_LIMIT", `That goes over today's limit for direct adjustments ($${limit * 2} per staff member, $${limit} per customer). Use a credit allocation request so a second person approves it.`);
    }
    await adminAdjust({ sub, amountMicro: usd(body.amountUsd), adminSub: staff.sub, note: body.reason });
  } else {
    requirePermission(staff, "users:setplan");
    await ddb.send(
      new UpdateCommand({
        TableName: env.tableName,
        Key: keys.user(sub),
        UpdateExpression: "SET #p = :p, updatedAt = :now",
        ExpressionAttributeNames: { "#p": "plan" },
        ExpressionAttributeValues: { ":p": body.plan, ":now": nowIso() },
      }),
    );
  }

  await staffAudit(staff, body.action, sub, { ...body, before: { status: profile.status, plan: profile.plan, balanceMicro: profile.balanceMicro } });
  return toUserSummary((await getProfile(sub)) as unknown as Record<string, unknown>);
}

/** Status changes are mirrored into the customer user pool so blocked users can't sign in. */
async function setStatus(profile: UserProfile, status: AccountStatus) {
  await ddb.send(
    new UpdateCommand({
      TableName: env.tableName,
      Key: keys.user(profile.sub),
      UpdateExpression: "SET #s = :s, updatedAt = :now REMOVE flaggedReason",
      ExpressionAttributeNames: { "#s": "status" },
      ExpressionAttributeValues: { ":s": status, ":now": nowIso() },
    }),
  );
  const target = { UserPoolId: env.userPoolId, Username: profile.sub };
  if (status === "ACTIVE") {
    await cognito.send(new AdminEnableUserCommand(target));
  } else {
    await cognito.send(new AdminDisableUserCommand(target));
    await cognito.send(new AdminUserGlobalSignOutCommand(target));
  }
}

/**
 * Part of a name, username or email ("ada", "gmail"): pages through the customer list (newest
 * first) and keeps matches, up to 25 per call. Case-insensitive for everyone; checks at most
 * ~2,000 accounts per call and returns a cursor to keep looking.
 */
async function searchUsers(q: string, status: string | undefined, plan: string | undefined, cursor?: string) {
  const needle = q.toLowerCase();
  const out: ReturnType<typeof toUserSummary>[] = [];
  let start = decodeCursor(cursor);
  for (let page = 0; page < 10 && out.length < 25; page++) {
    const res = await ddb.send(
      new QueryCommand({ TableName: env.tableName, IndexName: "GSI2", KeyConditionExpression: "GSI2PK = :pk", ExpressionAttributeValues: { ":pk": "USERS" }, ScanIndexForward: false, Limit: 200, ExclusiveStartKey: start }),
    );
    for (const i of res.Items ?? []) {
      if (status && i.status !== status) continue;
      if (plan && i.plan !== plan) continue;
      const hay = [i.email, i.name, i.username, i.firstName, i.lastName].filter(Boolean).join(" ").toLowerCase();
      if (hay.includes(needle)) out.push(toUserSummary(i));
    }
    start = res.LastEvaluatedKey;
    if (!start) break;
  }
  return { users: out, cursor: encodeCursor(start) };
}

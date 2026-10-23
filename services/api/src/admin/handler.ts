/**
 * Codaq Admin API (v1) — the only interface the staff console uses.
 *
 * Runs as its own API Gateway with its own JWT authorizer bound to the STAFF user pool, so
 * the console can be hosted anywhere (another cloud, an internal network) and talk to the
 * platform over HTTPS. Every mutating call is role-checked, requires a reason, and is written
 * to the audit log.
 */
import {
  AdminDisableUserCommand,
  AdminEnableUserCommand,
  AdminUserGlobalSignOutCommand,
  CognitoIdentityProviderClient,
} from "@aws-sdk/client-cognito-identity-provider";
import { GetCommand, QueryCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { canonicalEmail, keys, usd, type AccountStatus, type UserProfile } from "@codaq/core";
import { z } from "zod";
import { audit } from "../lib/audit.js";
import { ddb, isConditionalFailure, nowIso, today, ttlIn } from "../lib/db.js";
import { env } from "../lib/env.js";
import { handler, HttpError, json, parseBody, type AuthedEvent } from "../lib/http.js";
import { adminAdjust, getDayStats, getProfile } from "../lib/ledger.js";
import { creditLimitFor, requireRole, staffFrom, type Staff } from "./rbac.js";

const cognito = new CognitoIdentityProviderClient({});

const Reason = z.string().trim().min(3, "A reason is required").max(500);
const Action = z.discriminatedUnion("action", [
  z.object({ action: z.literal("SET_STATUS"), status: z.enum(["ACTIVE", "SUSPENDED", "BANNED"]), reason: Reason }),
  z.object({ action: z.literal("ADJUST_CREDITS"), amountUsd: z.number().min(-1000).max(1000).refine((n) => n !== 0), reason: Reason }),
  z.object({ action: z.literal("SET_PLAN"), plan: z.enum(["FREE", "PRO", "SCALE", "ENTERPRISE"]), reason: Reason }),
]);

/** Fields of a customer profile the console is allowed to see. */
function toUserSummary(u: Record<string, unknown>) {
  return {
    sub: u.sub,
    email: u.email,
    name: u.name,
    plan: u.plan,
    status: u.status,
    balanceMicro: u.balanceMicro,
    periodCreditsMicro: u.periodCreditsMicro,
    lifetimeSpendMicro: u.lifetimeSpendMicro,
    lifetimeRawCostMicro: u.lifetimeRawCostMicro,
    promptCount: u.promptCount,
    signupIp: u.signupIp,
    flaggedReason: u.flaggedReason,
    stripeCustomerId: u.stripeCustomerId,
    currentPeriodEnd: u.currentPeriodEnd,
    createdAt: u.createdAt,
    updatedAt: u.updatedAt,
  };
}

const encodeCursor = (k?: Record<string, unknown>) => (k ? Buffer.from(JSON.stringify(k)).toString("base64url") : null);
const decodeCursor = (c?: string) => {
  if (!c) return undefined;
  try {
    return JSON.parse(Buffer.from(c, "base64url").toString()) as Record<string, unknown>;
  } catch {
    throw new HttpError(400, "INVALID_CURSOR");
  }
};

export const main = handler(async (event: AuthedEvent) => {
  const staff = staffFrom(event);
  const route = event.routeKey;
  const params = event.pathParameters ?? {};
  const query = event.queryStringParameters ?? {};

  switch (route) {
    case "GET /v1/me":
      return json(200, { staff });

    case "GET /v1/stats":
      requireRole(staff, "VIEWER");
      return json(200, await platformStats());

    case "GET /v1/health":
      requireRole(staff, "VIEWER");
      return json(200, await platformHealth());

    case "GET /v1/users":
      requireRole(staff, "VIEWER");
      return json(200, await listUsers(query.q?.trim(), query.status, decodeCursor(query.cursor)));

    case "GET /v1/users/{sub}":
      requireRole(staff, "VIEWER");
      return json(200, await userDetail(params.sub!));

    case "POST /v1/users/{sub}/actions": {
      requireRole(staff, "SUPPORT");
      const body = parseBody(event, Action);
      const user = await userAction(staff, params.sub!, body, event.headers["idempotency-key"]);
      return json(200, { user });
    }

    case "GET /v1/fraud":
      requireRole(staff, "VIEWER");
      return json(200, await listFraud(query.status ?? "OPEN", decodeCursor(query.cursor)));

    case "POST /v1/fraud/{alertId}/resolve": {
      requireRole(staff, "SUPPORT");
      const { reason } = parseBody(event, z.object({ reason: Reason }));
      await resolveFraud(staff, decodeURIComponent(params.alertId!), reason);
      return json(200, { ok: true });
    }

    case "GET /v1/audit": {
      requireRole(staff, "ADMIN");
      const day = query.day && /^\d{4}-\d{2}-\d{2}$/.test(query.day) ? query.day : today();
      const res = await ddb.send(
        new QueryCommand({
          TableName: env.tableName,
          KeyConditionExpression: "PK = :pk",
          ExpressionAttributeValues: { ":pk": `AUDIT#${day}` },
          ScanIndexForward: false,
          Limit: 200,
          ExclusiveStartKey: decodeCursor(query.cursor),
        }),
      );
      return json(200, { day, entries: res.Items ?? [], cursor: encodeCursor(res.LastEvaluatedKey) });
    }

    default:
      throw new HttpError(404, "NOT_FOUND");
  }
});

// ───────────────────────── Queries ─────────────────────────

async function platformStats() {
  const days = Array.from({ length: 30 }, (_, i) => new Date(Date.now() - i * 86_400_000).toISOString().slice(0, 10));
  const [global, ...daily] = await Promise.all([
    ddb.send(new GetCommand({ TableName: env.tableName, Key: keys.statsGlobal() })),
    ...days.map((d) => ddb.send(new GetCommand({ TableName: env.tableName, Key: keys.statsDay(d) }))),
  ]);
  const g = (global.Item ?? {}) as Record<string, number>;
  const raw = g.rawCostMicro ?? 0;
  const charged = g.chargedMicro ?? 0;
  return {
    totalUsers: g.totalUsers ?? 0,
    generations: g.generations ?? 0,
    rawCostMicro: raw,
    chargedMicro: charged,
    freeRawCostMicro: g.freeRawCostMicro ?? 0,
    shortfallMicro: g.shortfallMicro ?? 0,
    creditsGrantedMicro: g.creditsGrantedMicro ?? 0,
    grossMarginPct: charged > 0 ? Math.round(((charged - raw) / charged) * 1000) / 10 : 0,
    daily: days
      .map((day, i) => {
        const d = (daily[i]?.Item ?? {}) as Record<string, number>;
        return { day, rawCostMicro: d.rawCostMicro ?? 0, chargedMicro: d.chargedMicro ?? 0, generations: d.generations ?? 0 };
      })
      .reverse(),
  };
}

async function platformHealth() {
  const day = await getDayStats();
  const raw = day.rawCostMicro ?? 0;
  const freeRaw = day.freeRawCostMicro ?? 0;
  return {
    stage: env.stage,
    time: nowIso(),
    spendCaps: {
      globalDailyRawCapMicro: env.globalDailyRawCapMicro,
      globalDailyRawUsedMicro: raw,
      freeDailyRawCapMicro: env.freeDailyRawCapMicro,
      freeDailyRawUsedMicro: freeRaw,
      generationPaused: raw >= env.globalDailyRawCapMicro,
      freeGenerationPaused: freeRaw >= env.freeDailyRawCapMicro,
    },
  };
}

async function listUsers(q: string | undefined, status: string | undefined, cursor?: Record<string, unknown>) {
  if (q?.includes("@")) {
    const res = await ddb.send(
      new QueryCommand({
        TableName: env.tableName,
        IndexName: "GSI1",
        KeyConditionExpression: "GSI1PK = :pk",
        ExpressionAttributeValues: { ":pk": `EMAIL#${canonicalEmail(q)}` },
      }),
    );
    const users = await Promise.all((res.Items ?? []).map((i) => getProfile(String(i.sub))));
    return { users: users.filter(Boolean).map((u) => toUserSummary(u as unknown as Record<string, unknown>)), cursor: null };
  }
  if (q) {
    const u = await getProfile(q);
    return { users: u ? [toUserSummary(u as unknown as Record<string, unknown>)] : [], cursor: null };
  }
  const res = await ddb.send(
    new QueryCommand({
      TableName: env.tableName,
      IndexName: "GSI2",
      KeyConditionExpression: "GSI2PK = :pk",
      FilterExpression: status ? "#s = :status" : undefined,
      ExpressionAttributeNames: status ? { "#s": "status" } : undefined,
      ExpressionAttributeValues: { ":pk": "USERS", ...(status ? { ":status": status } : {}) },
      ScanIndexForward: false,
      Limit: 50,
      ExclusiveStartKey: cursor,
    }),
  );
  return { users: (res.Items ?? []).map(toUserSummary), cursor: encodeCursor(res.LastEvaluatedKey) };
}

async function userDetail(sub: string) {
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
  const [ledger, projects, alerts] = await Promise.all([
    userItems("LEDGER#", 100),
    userItems("PROJECT#", 100),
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
  return {
    user: toUserSummary(profile as unknown as Record<string, unknown>),
    ledger: (ledger.Items ?? []).map((e) => ({
      kind: e.kind,
      amountMicro: e.amountMicro,
      modelId: e.modelId,
      inputTokens: e.inputTokens,
      outputTokens: e.outputTokens,
      rawCostMicro: e.rawCostMicro,
      note: e.note,
      adminSub: e.adminSub,
      createdAt: e.createdAt,
    })),
    projects: (projects.Items ?? []).map((p) => ({
      projectId: p.projectId,
      name: p.name,
      version: p.version,
      publishedUrl: p.publishedUrl,
      updatedAt: p.updatedAt,
    })),
    fraudAlerts: alerts.Items ?? [],
  };
}

async function listFraud(status: string, cursor?: Record<string, unknown>) {
  const res = await ddb.send(
    new QueryCommand({
      TableName: env.tableName,
      KeyConditionExpression: "PK = :pk",
      FilterExpression: status === "ALL" ? undefined : "#s = :s",
      ExpressionAttributeNames: status === "ALL" ? undefined : { "#s": "status" },
      ExpressionAttributeValues: { ":pk": "FRAUD", ...(status === "ALL" ? {} : { ":s": status }) },
      ScanIndexForward: false,
      Limit: 100,
      ExclusiveStartKey: cursor,
    }),
  );
  return {
    alerts: (res.Items ?? []).map((a) => ({ id: a.SK, ...a })),
    cursor: encodeCursor(res.LastEvaluatedKey),
  };
}

// ───────────────────────── Mutations ─────────────────────────

async function userAction(staff: Staff, sub: string, body: z.infer<typeof Action>, idempotencyKey?: string) {
  if (sub === staff.sub) throw new HttpError(400, "CANNOT_CHANGE_SELF");
  const profile = (await getProfile(sub)) as UserProfile | null;
  if (!profile) throw new HttpError(404, "USER_NOT_FOUND");

  // Optional Idempotency-Key header: retries of the same request are applied once.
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

  if (body.action === "SET_STATUS") {
    if (body.status === "BANNED") requireRole(staff, "ADMIN");
    await setStatus(profile, body.status);
  } else if (body.action === "ADJUST_CREDITS") {
    const limit = creditLimitFor(staff.role);
    if (Math.abs(body.amountUsd) > limit) {
      throw new HttpError(403, "OVER_LIMIT", `Your role can adjust at most $${limit} per action.`);
    }
    await adminAdjust({ sub, amountMicro: usd(body.amountUsd), adminSub: staff.sub, note: body.reason });
  } else {
    requireRole(staff, "ADMIN");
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

  await audit({
    actor: `staff:${staff.sub}`,
    action: `STAFF_${body.action}`,
    target: sub,
    details: { ...body, staffEmail: staff.email, staffRole: staff.role, before: { status: profile.status, plan: profile.plan, balanceMicro: profile.balanceMicro } },
  });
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

async function resolveFraud(staff: Staff, alertId: string, reason: string) {
  try {
    await ddb.send(
      new UpdateCommand({
        TableName: env.tableName,
        Key: { PK: "FRAUD", SK: alertId },
        UpdateExpression: "SET #s = :r, resolvedBy = :by, resolvedAt = :now, resolution = :reason",
        ConditionExpression: "attribute_exists(PK)",
        ExpressionAttributeNames: { "#s": "status" },
        ExpressionAttributeValues: { ":r": "RESOLVED", ":by": staff.email, ":now": nowIso(), ":reason": reason },
      }),
    );
  } catch (e) {
    if (isConditionalFailure(e)) throw new HttpError(404, "ALERT_NOT_FOUND");
    throw e;
  }
  await audit({ actor: `staff:${staff.sub}`, action: "STAFF_RESOLVE_FRAUD", target: alertId, details: { reason, staffEmail: staff.email } });
}

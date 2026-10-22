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
import { ddb, nowIso } from "../lib/db.js";
import { env } from "../lib/env.js";
import { handler, HttpError, json, parseBody, requireAdmin, type AuthedEvent } from "../lib/http.js";
import { adminAdjust, getProfile } from "../lib/ledger.js";

const cognito = new CognitoIdentityProviderClient({});

const Action = z.discriminatedUnion("action", [
  z.object({ action: z.literal("SET_STATUS"), status: z.enum(["ACTIVE", "SUSPENDED", "BANNED"]), note: z.string().max(500).default("") }),
  // Max ±$1,000 per adjustment to limit the blast radius of a mistaken or compromised admin.
  z.object({ action: z.literal("ADJUST_CREDITS"), amountUsd: z.number().min(-1000).max(1000), note: z.string().min(3).max(500) }),
  z.object({ action: z.literal("SET_PLAN"), plan: z.enum(["FREE", "PRO", "SCALE", "ENTERPRISE"]), note: z.string().max(500).default("") }),
]);

function publicUser(u: Record<string, unknown>) {
  return {
    sub: u.sub,
    email: u.email,
    name: u.name,
    plan: u.plan,
    status: u.status,
    balanceMicro: u.balanceMicro,
    lifetimeSpendMicro: u.lifetimeSpendMicro,
    lifetimeRawCostMicro: u.lifetimeRawCostMicro,
    promptCount: u.promptCount,
    signupIp: u.signupIp,
    createdAt: u.createdAt,
    flaggedReason: u.flaggedReason,
  };
}

export const main = handler(async (event: AuthedEvent) => {
  const admin = requireAdmin(event);
  const route = event.routeKey;
  const sub = event.pathParameters?.sub;

  switch (route) {
    case "GET /admin/stats": {
      const days = Array.from({ length: 14 }, (_, i) => new Date(Date.now() - i * 86400_000).toISOString().slice(0, 10));
      const [global, ...daily] = await Promise.all([
        ddb.send(new GetCommand({ TableName: env.tableName, Key: keys.statsGlobal() })),
        ...days.map((d) => ddb.send(new GetCommand({ TableName: env.tableName, Key: keys.statsDay(d) }))),
      ]);
      const g = (global.Item ?? {}) as Record<string, number>;
      const raw = g.rawCostMicro ?? 0;
      const charged = g.chargedMicro ?? 0;
      return json(200, {
        totalUsers: g.totalUsers ?? 0,
        generations: g.generations ?? 0,
        rawCostMicro: raw,
        chargedMicro: charged,
        shortfallMicro: g.shortfallMicro ?? 0,
        creditsGrantedMicro: g.creditsGrantedMicro ?? 0,
        grossMarginPct: charged > 0 ? Math.round(((charged - raw) / charged) * 1000) / 10 : 0,
        daily: days.map((d, i) => ({ day: d, ...((daily[i]?.Item ?? {}) as Record<string, number>) })).reverse(),
      });
    }
    case "GET /admin/users": {
      const q = event.queryStringParameters?.q?.trim();
      if (q && q.includes("@")) {
        const res = await ddb.send(
          new QueryCommand({
            TableName: env.tableName,
            IndexName: "GSI1",
            KeyConditionExpression: "GSI1PK = :pk",
            ExpressionAttributeValues: { ":pk": `EMAIL#${canonicalEmail(q)}` },
          }),
        );
        const subs = (res.Items ?? []).map((i) => String(i.sub));
        const users = await Promise.all(subs.map((s) => getProfile(s)));
        return json(200, { users: users.filter(Boolean).map((u) => publicUser(u as unknown as Record<string, unknown>)) });
      }
      if (q) {
        const u = await getProfile(q);
        return json(200, { users: u ? [publicUser(u as unknown as Record<string, unknown>)] : [] });
      }
      const cursor = event.queryStringParameters?.cursor;
      const res = await ddb.send(
        new QueryCommand({
          TableName: env.tableName,
          IndexName: "GSI2",
          KeyConditionExpression: "GSI2PK = :pk",
          ExpressionAttributeValues: { ":pk": "USERS" },
          ScanIndexForward: false,
          Limit: 50,
          ExclusiveStartKey: cursor ? JSON.parse(Buffer.from(cursor, "base64url").toString()) : undefined,
        }),
      );
      return json(200, {
        users: (res.Items ?? []).map(publicUser),
        cursor: res.LastEvaluatedKey ? Buffer.from(JSON.stringify(res.LastEvaluatedKey)).toString("base64url") : null,
      });
    }
    case "GET /admin/users/{sub}": {
      const profile = await getProfile(sub!);
      if (!profile) throw new HttpError(404, "USER_NOT_FOUND");
      const [ledger, alerts] = await Promise.all([
        ddb.send(
          new QueryCommand({
            TableName: env.tableName,
            KeyConditionExpression: "PK = :pk AND begins_with(SK, :l)",
            ExpressionAttributeValues: { ":pk": `USER#${sub}`, ":l": "LEDGER#" },
            ScanIndexForward: false,
            Limit: 50,
          }),
        ),
        ddb.send(
          new QueryCommand({
            TableName: env.tableName,
            IndexName: "GSI1",
            KeyConditionExpression: "GSI1PK = :pk AND begins_with(GSI1SK, :f)",
            ExpressionAttributeValues: { ":pk": `USER#${sub}`, ":f": "FRAUD#" },
            ScanIndexForward: false,
            Limit: 20,
          }),
        ),
      ]);
      return json(200, {
        user: publicUser(profile as unknown as Record<string, unknown>),
        ledger: ledger.Items ?? [],
        fraudAlerts: alerts.Items ?? [],
      });
    }
    case "POST /admin/users/{sub}/actions": {
      const body = parseBody(event, Action);
      const profile = (await getProfile(sub!)) as UserProfile | null;
      if (!profile) throw new HttpError(404, "USER_NOT_FOUND");
      if (sub === admin.sub && body.action === "SET_STATUS") throw new HttpError(400, "CANNOT_CHANGE_SELF");

      if (body.action === "SET_STATUS") {
        await setStatus(profile, body.status);
      } else if (body.action === "ADJUST_CREDITS") {
        await adminAdjust({ sub: sub!, amountMicro: usd(body.amountUsd), adminSub: admin.sub, note: body.note });
      } else {
        await ddb.send(
          new UpdateCommand({
            TableName: env.tableName,
            Key: keys.user(sub!),
            UpdateExpression: "SET #p = :p, updatedAt = :now",
            ExpressionAttributeNames: { "#p": "plan" },
            ExpressionAttributeValues: { ":p": body.plan, ":now": nowIso() },
          }),
        );
      }
      await audit({ actor: admin.sub, action: `ADMIN_${body.action}`, target: sub, details: { ...body, by: admin.email } });
      return json(200, { user: publicUser((await getProfile(sub!)) as unknown as Record<string, unknown>) });
    }
    case "GET /admin/fraud": {
      const res = await ddb.send(
        new QueryCommand({
          TableName: env.tableName,
          KeyConditionExpression: "PK = :pk",
          ExpressionAttributeValues: { ":pk": "FRAUD" },
          ScanIndexForward: false,
          Limit: 100,
        }),
      );
      return json(200, { alerts: res.Items ?? [] });
    }
    default:
      throw new HttpError(404, "NOT_FOUND");
  }
});

/** Status changes are mirrored into Cognito so suspended/banned users can't sign in at all. */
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
  const Username = profile.sub;
  if (status === "ACTIVE") {
    await cognito.send(new AdminEnableUserCommand({ UserPoolId: env.userPoolId, Username })).catch(() => undefined);
  } else {
    await cognito.send(new AdminDisableUserCommand({ UserPoolId: env.userPoolId, Username }));
    await cognito.send(new AdminUserGlobalSignOutCommand({ UserPoolId: env.userPoolId, Username }));
  }
}

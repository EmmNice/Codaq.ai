/**
 * Workspace activity (telemetry for the weekly recap). One small item per action:
 *   ACTIVITY#<user> / <iso>#<id>          the user's own timeline (the recap reads a week of it)
 *   GSI1: WSACT#<workspace> / <iso>       the same events by workspace ("personal:<user>" for personal)
 *   ACTIVEDAY#<day> / <user>              who was active that day (the Sunday job's list of people)
 * Best effort: recording activity never fails or slows the action it describes. Kept 35 days.
 */
import { PutCommand, QueryCommand } from "@aws-sdk/lib-dynamodb";
import { ACTIVITY_TTL_DAYS, keys, type ActivityKind } from "@codaq/core";
import { ddb, newId, nowIso, today, ttlIn } from "./db.js";
import { env } from "./env.js";

export interface ActivityInput {
  sub: string;
  kind: ActivityKind;
  projectId?: string;
  projectName?: string;
  workspaceId?: string;
  /** Short detail: the request for an agent task, the provider for a deploy… (never secrets). */
  detail?: string;
  /** Number of files, for edits and agent tasks. */
  count?: number;
  /**
   * Collapse repeated events (e.g. editor autosaves) into one per window: same key in the same
   * hour = one item.
   */
  dedupeKey?: string;
}

export async function recordActivity(a: ActivityInput): Promise<void> {
  try {
    const iso = nowIso();
    const hour = iso.slice(0, 13);
    const id = a.dedupeKey ? `${a.kind}-${a.dedupeKey}` : newId();
    const sk = a.dedupeKey ? `${hour}:00:00.000Z#${id}` : `${iso}#${id}`;
    const ttl = ttlIn(ACTIVITY_TTL_DAYS * 86_400);
    await Promise.all([
      ddb.send(
        new PutCommand({
          TableName: env.tableName,
          Item: {
            PK: keys.activity(a.sub, iso, id).PK,
            SK: sk,
            GSI1PK: `WSACT#${a.workspaceId ?? `personal:${a.sub}`}`,
            GSI1SK: sk,
            type: "ACTIVITY",
            sub: a.sub,
            kind: a.kind,
            projectId: a.projectId,
            projectName: a.projectName?.slice(0, 80),
            workspaceId: a.workspaceId,
            detail: a.detail?.slice(0, 300),
            count: a.count,
            createdAt: iso,
            ttl,
          },
        }),
      ),
      ddb.send(new PutCommand({ TableName: env.tableName, Item: { ...keys.activeDay(today(), a.sub), type: "ACTIVEDAY", ttl: ttlIn(10 * 86_400) } })),
    ]);
  } catch (e) {
    console.warn("activity not recorded", (e as Error).message);
  }
}

export interface ActivityItem {
  kind: ActivityKind;
  projectId?: string;
  projectName?: string;
  workspaceId?: string;
  detail?: string;
  count?: number;
  createdAt: string;
}

/** A user's activity since `fromIso`, oldest first (bounded). */
export async function activitySince(sub: string, fromIso: string, limit = 500): Promise<ActivityItem[]> {
  const out: ActivityItem[] = [];
  let start: Record<string, unknown> | undefined;
  do {
    const r = await ddb.send(
      new QueryCommand({
        TableName: env.tableName,
        KeyConditionExpression: "PK = :p AND SK >= :f",
        ExpressionAttributeValues: { ":p": `ACTIVITY#${sub}`, ":f": fromIso },
        ExclusiveStartKey: start,
      }),
    );
    out.push(...((r.Items ?? []) as ActivityItem[]));
    start = r.LastEvaluatedKey;
  } while (start && out.length < limit);
  return out.slice(0, limit);
}

/** Everyone active on any of the given UTC days. */
export async function activeUsers(days: string[]): Promise<string[]> {
  const subs = new Set<string>();
  for (const day of days) {
    let start: Record<string, unknown> | undefined;
    do {
      const r = await ddb.send(new QueryCommand({ TableName: env.tableName, KeyConditionExpression: "PK = :p", ExpressionAttributeValues: { ":p": `ACTIVEDAY#${day}` }, ProjectionExpression: "SK", ExclusiveStartKey: start }));
      for (const i of r.Items ?? []) subs.add(String(i.SK));
      start = r.LastEvaluatedKey;
    } while (start);
  }
  return [...subs];
}

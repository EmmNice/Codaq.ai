/**
 * In-app notification center: USER#<sub> / NOTIF#<iso>#<id>, kept 60 days. Best effort to write.
 */
import { BatchWriteCommand, PutCommand, QueryCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { keys, type AppNotification, type NotificationKind } from "@codaq/core";
import { ddb, newId, nowIso, ttlIn } from "./db.js";
import { env } from "./env.js";

export async function notify(sub: string, n: { kind: NotificationKind; title: string; body: string; url?: string }): Promise<void> {
  try {
    const iso = nowIso();
    const id = newId();
    await ddb.send(
      new PutCommand({
        TableName: env.tableName,
        Item: { ...keys.notification(sub, iso, id), type: "NOTIFICATION", id, kind: n.kind, title: n.title.slice(0, 140), body: n.body.slice(0, 600), url: n.url, read: false, createdAt: iso, ttl: ttlIn(60 * 86_400) },
      }),
    );
  } catch (e) {
    console.warn("notification not saved", (e as Error).message);
  }
}

export async function listNotifications(sub: string, limit = 30): Promise<{ items: AppNotification[]; unread: number }> {
  const r = await ddb.send(
    new QueryCommand({
      TableName: env.tableName,
      KeyConditionExpression: "PK = :p AND begins_with(SK, :n)",
      ExpressionAttributeValues: { ":p": `USER#${sub}`, ":n": "NOTIF#" },
      ScanIndexForward: false,
      Limit: limit,
    }),
  );
  const items = (r.Items ?? [])
    .filter((i) => i.kind !== "agent_run") // build updates aren't bell notifications any more
    .map((i) => ({ id: String(i.id), kind: i.kind, title: i.title, body: i.body, url: i.url, read: Boolean(i.read), createdAt: i.createdAt }) as AppNotification);
  return { items, unread: items.filter((i) => !i.read).length };
}

/** Marks the user's notifications read (all of the latest page, or the given ids). */
export async function markRead(sub: string, ids?: string[]): Promise<number> {
  const r = await ddb.send(
    new QueryCommand({ TableName: env.tableName, KeyConditionExpression: "PK = :p AND begins_with(SK, :n)", ExpressionAttributeValues: { ":p": `USER#${sub}`, ":n": "NOTIF#" }, ScanIndexForward: false, Limit: 100 }),
  );
  const targets = (r.Items ?? []).filter((i) => !i.read && (!ids || ids.includes(String(i.id))));
  await Promise.all(targets.map((i) => ddb.send(new UpdateCommand({ TableName: env.tableName, Key: { PK: i.PK, SK: i.SK }, UpdateExpression: "SET #r = :t", ExpressionAttributeNames: { "#r": "read" }, ExpressionAttributeValues: { ":t": true } }))));
  return targets.length;
}

/** Removes every notification (account deletion). */
export async function deleteNotifications(sub: string): Promise<void> {
  const r = await ddb.send(new QueryCommand({ TableName: env.tableName, KeyConditionExpression: "PK = :p AND begins_with(SK, :n)", ExpressionAttributeValues: { ":p": `USER#${sub}`, ":n": "NOTIF#" }, ProjectionExpression: "PK, SK" }));
  const items = r.Items ?? [];
  for (let i = 0; i < items.length; i += 25)
    await ddb.send(new BatchWriteCommand({ RequestItems: { [env.tableName]: items.slice(i, i + 25).map((k) => ({ DeleteRequest: { Key: { PK: k.PK, SK: k.SK } } })) } }));
}

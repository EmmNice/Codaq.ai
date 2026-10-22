import { GetCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { keys, windowBucket } from "@codaq/core";
import { ddb, ttlIn } from "./db.js";
import { env } from "./env.js";

/** Atomically increments a fixed-window counter and returns the new count. Items expire via TTL. */
export async function hit(kind: string, key: string, windowMs: number, by = 1): Promise<number> {
  const bucket = windowBucket(Date.now(), windowMs);
  const res = await ddb.send(
    new UpdateCommand({
      TableName: env.tableName,
      Key: keys.rate(kind, key, bucket),
      UpdateExpression: "ADD #c :by SET #ttl = if_not_exists(#ttl, :ttl)",
      ExpressionAttributeNames: { "#c": "count", "#ttl": "ttl" },
      ExpressionAttributeValues: { ":by": by, ":ttl": ttlIn(Math.ceil(windowMs / 1000) * 2 + 60) },
      ReturnValues: "UPDATED_NEW",
    }),
  );
  return Number(res.Attributes?.count ?? by);
}

/**
 * Sliding-window estimate: current window + the previous window weighted by how much of it
 * still overlaps the last `windowMs`. Prevents bursts that straddle a window boundary from
 * slipping under the limit (a fixed window would allow up to 2x the limit).
 */
export async function slidingHit(kind: string, key: string, windowMs: number): Promise<number> {
  const now = Date.now();
  const bucket = windowBucket(now, windowMs);
  const [current, prev] = await Promise.all([
    hit(kind, key, windowMs),
    ddb.send(new GetCommand({ TableName: env.tableName, Key: keys.rate(kind, key, bucket - 1) })),
  ]);
  const elapsed = (now % windowMs) / windowMs;
  return current + Math.floor(Number(prev.Item?.count ?? 0) * (1 - elapsed));
}

export const MINUTE = 60_000;
export const HOUR = 3_600_000;
export const DAY = 86_400_000;

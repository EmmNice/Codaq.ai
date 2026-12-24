/**
 * Visitor analytics for published apps (Codaq Cloud → Monitoring). The published page carries a
 * tiny beacon (publish-build.ts) that reports one page view per load and up to three JavaScript
 * errors. Stored as daily counters per project; no cookies, no IP addresses, no personal data.
 *
 *   APPSTATS#<projectId> / DAY#yyyy-mm-dd   { views, errors, paths: { "/": n } }  (kept 400 days)
 *   APPSTATS#<projectId> / ERR#<iso>#<id>   { message, path }                     (kept 7 days)
 */
import { GetCommand, PutCommand, QueryCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { ddb, newId, nowIso, ttlIn } from "./db.js";
import { env } from "./env.js";
import { DAY, hit, MINUTE } from "./rate.js";

const pk = (projectId: string) => `APPSTATS#${projectId}`;
const today = () => new Date().toISOString().slice(0, 10);

/** Projects known to be published (beacons for anything else are dropped). Cached per container. */
const published = new Map<string, { at: number; ok: boolean }>();
async function isPublished(projectId: string): Promise<boolean> {
  const c = published.get(projectId);
  if (c && Date.now() - c.at < 5 * MINUTE) return c.ok;
  const item = (await ddb.send(new GetCommand({ TableName: env.tableName, Key: { PK: "PUBLISHED", SK: projectId }, ProjectionExpression: "PK" }))).Item;
  published.set(projectId, { at: Date.now(), ok: Boolean(item) });
  return Boolean(item);
}

/** One beacon. Abuse bounds: 60 per minute per visitor IP and app, 50,000 views a day per app. */
export async function recordBeacon(projectId: string, ip: string, body: { t?: unknown; m?: unknown; p?: unknown }): Promise<void> {
  if (!/^[0-9a-f]{20}$/.test(projectId)) return;
  const kind = body.t === "e" ? "e" : body.t === "v" ? "v" : null;
  if (!kind) return;
  if (!(await isPublished(projectId))) return;
  if ((await hit("BEACON", `${projectId}#${ip}`, MINUTE)) > 60) return;
  if ((await hit("BEACON_DAY", projectId, DAY)) > 50_000) return;
  const path = typeof body.p === "string" ? body.p.replace(/[^\w/#.-]/g, "").slice(0, 60) || "/" : "/";
  const day = today();
  if (kind === "v") {
    await ddb
      .send(
        new UpdateCommand({
          TableName: env.tableName,
          Key: { PK: pk(projectId), SK: `DAY#${day}` },
          UpdateExpression: "ADD #v :one SET #ttl = if_not_exists(#ttl, :ttl)",
          ExpressionAttributeNames: { "#v": "views", "#ttl": "ttl" },
          ExpressionAttributeValues: { ":one": 1, ":ttl": ttlIn((400 * DAY) / 1000) },
        }),
      );
    return;
  }
  const message = typeof body.m === "string" ? body.m.slice(0, 300) : "Unknown error";
  await ddb.send(
    new UpdateCommand({
      TableName: env.tableName,
      Key: { PK: pk(projectId), SK: `DAY#${day}` },
      UpdateExpression: "ADD #e :one SET #ttl = if_not_exists(#ttl, :ttl)",
      ExpressionAttributeNames: { "#e": "errors", "#ttl": "ttl" },
      ExpressionAttributeValues: { ":one": 1, ":ttl": ttlIn((400 * DAY) / 1000) },
    }),
  );
  // A sample of error messages (at most 200 a day per app).
  if ((await hit("BEACON_ERR", projectId, DAY)) <= 200) {
    await ddb.send(new PutCommand({ TableName: env.tableName, Item: { PK: pk(projectId), SK: `ERR#${nowIso()}#${newId().slice(0, 6)}`, message, path, ttl: ttlIn((7 * DAY) / 1000) } }));
  }
}

export interface AppAnalytics {
  days: { day: string; views: number; errors: number }[];
  totals: { views7: number; views30: number; errors7: number };
  recentErrors: { at: string; message: string; path: string; count: number }[];
}

/** Last 30 days of counters and the most common recent errors. */
export async function appAnalytics(projectId: string): Promise<AppAnalytics> {
  const since = new Date(Date.now() - 29 * DAY).toISOString().slice(0, 10);
  const [days, errs] = await Promise.all([
    ddb.send(new QueryCommand({ TableName: env.tableName, KeyConditionExpression: "PK = :pk AND SK BETWEEN :a AND :b", ExpressionAttributeValues: { ":pk": pk(projectId), ":a": `DAY#${since}`, ":b": "DAY#9999" } })),
    ddb.send(new QueryCommand({ TableName: env.tableName, KeyConditionExpression: "PK = :pk AND begins_with(SK, :e)", ExpressionAttributeValues: { ":pk": pk(projectId), ":e": "ERR#" }, ScanIndexForward: false, Limit: 100 })),
  ]);
  const byDay = new Map((days.Items ?? []).map((i) => [String(i.SK).slice(4), { views: Number(i.views ?? 0), errors: Number(i.errors ?? 0) }]));
  const series: AppAnalytics["days"] = [];
  for (let d = 29; d >= 0; d--) {
    const day = new Date(Date.now() - d * DAY).toISOString().slice(0, 10);
    series.push({ day, ...(byDay.get(day) ?? { views: 0, errors: 0 }) });
  }
  const last = (n: number, k: "views" | "errors") => series.slice(-n).reduce((s, d) => s + d[k], 0);
  const grouped = new Map<string, { at: string; message: string; path: string; count: number }>();
  for (const e of errs.Items ?? []) {
    const message = String(e.message);
    const g = grouped.get(message);
    if (g) g.count++;
    else grouped.set(message, { at: String(e.SK).split("#")[1]!, message, path: String(e.path ?? "/"), count: 1 });
  }
  return {
    days: series,
    totals: { views7: last(7, "views"), views30: last(30, "views"), errors7: last(7, "errors") },
    recentErrors: [...grouped.values()].sort((a, b) => b.count - a.count).slice(0, 8),
  };
}

/** Shared helpers for the Admin API modules. */
import { GetCommand, QueryCommand, type QueryCommandInput } from "@aws-sdk/lib-dynamodb";
import { keys } from "@codaq/core";
import { z } from "zod";
import { audit } from "../lib/audit.js";
import { ddb } from "../lib/db.js";
import { env } from "../lib/env.js";
import { HttpError } from "../lib/http.js";
import type { Staff } from "./rbac.js";

/** Every change made from the console needs a written reason; it goes into the audit log. */
export const Reason = z.string().trim().min(3, "A reason is required").max(500);

export const encodeCursor = (k?: Record<string, unknown>) => (k ? Buffer.from(JSON.stringify(k)).toString("base64url") : null);
export function decodeCursor(c?: string): Record<string, unknown> | undefined {
  if (!c) return undefined;
  try {
    return JSON.parse(Buffer.from(c, "base64url").toString()) as Record<string, unknown>;
  } catch {
    throw new HttpError(400, "INVALID_CURSOR");
  }
}

/** One page of a query, returned as { items, cursor } for the console. */
export async function page(input: Omit<QueryCommandInput, "TableName">, cursor?: string) {
  const res = await ddb.send(new QueryCommand({ TableName: env.tableName, ...input, ExclusiveStartKey: decodeCursor(cursor) }));
  return { items: (res.Items ?? []) as Record<string, any>[], cursor: encodeCursor(res.LastEvaluatedKey) };
}

/** Newest-first page of a global listing kept on GSI2 (PROJECTS, RUNS, DEPLOYS, GEN#day…). */
export function gsi2Page(pk: string, cursor?: string, limit = 50) {
  return page({ IndexName: "GSI2", KeyConditionExpression: "GSI2PK = :pk", ExpressionAttributeValues: { ":pk": pk }, ScanIndexForward: false, Limit: limit }, cursor);
}

export const isDay = (d?: string) => Boolean(d && /^\d{4}-\d{2}-\d{2}$/.test(d));

export function lastDays(n: number): string[] {
  return Array.from({ length: n }, (_, i) => new Date(Date.now() - i * 86_400_000).toISOString().slice(0, 10));
}

/** Counters for the last `n` UTC days (oldest first), plus their sum. */
export async function dailyCounters(n = 30) {
  const days = lastDays(n);
  const items = await Promise.all(days.map((d) => ddb.send(new GetCommand({ TableName: env.tableName, Key: keys.statsDay(d) }))));
  const daily = days.map((day, i) => ({ ...numbers(items[i]?.Item), day }) as Record<string, number> & { day: string }).reverse();
  const total: Record<string, number> = {};
  for (const d of daily) for (const [k, v] of Object.entries(d)) if (k !== "day" && typeof v === "number") total[k] = (total[k] ?? 0) + v;
  return { daily, total };
}

export async function globalCounters(): Promise<Record<string, number>> {
  const res = await ddb.send(new GetCommand({ TableName: env.tableName, Key: keys.statsGlobal() }));
  return numbers(res.Item);
}

function numbers(item?: Record<string, unknown>): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(item ?? {})) if (typeof v === "number") out[k] = v;
  return out;
}

export function rate(n: number, d: number): number | null {
  return d > 0 ? Math.round((n / d) * 1000) / 10 : null;
}

export function staffAudit(staff: Staff, action: string, target: string, details: Record<string, unknown>) {
  return audit({ actor: `staff:${staff.sub}`, action: `STAFF_${action}`, target, details: { ...details, staffName: staff.name, staffEmail: staff.email, staffRole: staff.role } });
}

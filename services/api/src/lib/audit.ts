import { PutCommand } from "@aws-sdk/lib-dynamodb";
import { keys } from "@codaq/core";
import { ddb, newId, nowIso, ttlIn } from "./db.js";
import { env } from "./env.js";

/**
 * The staff member handling the current request (one request per Lambda instance at a time), so
 * every audit entry they cause carries their name, wherever in the code it's written.
 */
let currentStaff: { actor: string; name: string; email: string } | null = null;
export function setAuditStaff(s: { sub: string; name?: string; email: string } | null) {
  currentStaff = s ? { actor: `staff:${s.sub}`, name: s.name ?? "", email: s.email } : null;
}

/** Append-only audit log for admin and security-relevant actions (kept 400 days). */
export async function audit(entry: { actor: string; action: string; target?: string; details?: Record<string, unknown> }) {
  const iso = nowIso();
  if (currentStaff && entry.actor === currentStaff.actor) {
    entry = { ...entry, details: { ...(entry.details ?? {}), staffName: entry.details?.staffName ?? (currentStaff.name || undefined), staffEmail: entry.details?.staffEmail ?? currentStaff.email } };
  }
  await ddb.send(
    new PutCommand({
      TableName: env.tableName,
      Item: {
        ...keys.audit(iso, newId()),
        type: "AUDIT",
        GSI1PK: `ACTOR#${entry.actor}`,
        GSI1SK: iso,
        createdAt: iso,
        ttl: ttlIn(400 * 86400),
        ...entry,
      },
    }),
  );
}

export type FraudKind = "PROMPT_RATE" | "SIGNUP_IP_RATE" | "LOOP_BREAKER" | "DUPLICATE_EMAIL" | "DISPOSABLE_EMAIL" | "SECURITY_REVIEW" | "SECURITY_APPEAL" | "PAYMENT_DISPUTE";

export async function fraudAlert(alert: { sub?: string; kind: FraudKind; ip?: string; details?: Record<string, unknown> }) {
  const iso = nowIso();
  await ddb.send(
    new PutCommand({
      TableName: env.tableName,
      Item: {
        ...keys.fraudAlert(iso, newId()),
        type: "FRAUD_ALERT",
        GSI1PK: alert.sub ? `USER#${alert.sub}` : `IP#${alert.ip ?? "unknown"}`,
        GSI1SK: `FRAUD#${iso}`,
        status: "OPEN",
        createdAt: iso,
        ttl: ttlIn(180 * 86400),
        ...alert,
      },
    }),
  );
}

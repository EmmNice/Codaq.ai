import { PutCommand } from "@aws-sdk/lib-dynamodb";
import { keys } from "@codaq/core";
import { ddb, newId, nowIso, ttlIn } from "./db.js";
import { env } from "./env.js";

/** Append-only audit log for admin and security-relevant actions (kept 400 days). */
export async function audit(entry: { actor: string; action: string; target?: string; details?: Record<string, unknown> }) {
  const iso = nowIso();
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

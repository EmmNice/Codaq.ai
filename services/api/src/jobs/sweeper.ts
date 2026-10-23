import { safeRate } from "@codaq/core";
import { QueryCommand } from "@aws-sdk/lib-dynamodb";
import { ddb } from "../lib/db.js";
import { env } from "../lib/env.js";
import { getProfile, RESERVATION_TTL_SECONDS, settle } from "../lib/ledger.js";
import { pruneWafIpSet } from "../lib/waf.js";
import { sweepExpiredCredits } from "../admin/credit-allocation.js";

/**
 * Runs every 10 minutes:
 *  1. Settles reservations whose worker died (crash/timeout) at the last metered amount and
 *     refunds the rest — users are never left with credit stuck "in flight".
 *  2. Removes expired IP blocks from the WAF IP set.
 */
export async function main() {
  const cutoff = new Date(Date.now() - RESERVATION_TTL_SECONDS * 1000).toISOString();
  let settled = 0;
  let lastKey: Record<string, unknown> | undefined;
  do {
    const res = await ddb.send(
      new QueryCommand({
        TableName: env.tableName,
        IndexName: "GSI1",
        KeyConditionExpression: "GSI1PK = :pk AND GSI1SK < :cutoff",
        ExpressionAttributeValues: { ":pk": "RESV", ":cutoff": cutoff },
        ExclusiveStartKey: lastKey,
        Limit: 100,
      }),
    );
    for (const r of res.Items ?? []) {
      // Code-runner reservations last as long as the run; the runner reaper settles them.
      if (r.modelId === "code-runner") continue;
      const profile = await getProfile(String(r.sub));
      const metered = Math.min(Number(r.meteredMicro ?? 0), Number(r.amountMicro));
      // Use the exact rate this reservation was priced at (falls back to 3× for older records).
      const rate = safeRate({ numerator: Number(r.rateNum), denominator: Number(r.rateDen) });
      await settle({
        sub: String(r.sub),
        generationId: String(r.generationId),
        reservedMicro: Number(r.amountMicro),
        chargeMicro: metered,
        // Raw cost unknown after a crash; derive from the task's own markup for analytics only.
        rawCostMicro: Math.ceil((metered * rate.denominator) / rate.numerator),
        modelId: String(r.modelId),
        projectId: String(r.projectId),
        inputTokens: 0,
        outputTokens: 0,
        plan: profile?.plan ?? "FREE",
        reason: "swept",
      });
      settled++;
    }
    lastKey = res.LastEvaluatedKey;
  } while (lastKey);

  const blocks = await ddb.send(
    new QueryCommand({
      TableName: env.tableName,
      IndexName: "GSI1",
      KeyConditionExpression: "GSI1PK = :pk",
      ExpressionAttributeValues: { ":pk": "BLOCKIP" },
    }),
  );
  const now = Date.now() / 1000;
  const active = new Set((blocks.Items ?? []).filter((b) => Number(b.ttl) > now).map((b) => String(b.ip)));
  const pruned = await pruneWafIpSet(active);

  // Expire overdue credit allocations: reclaim unspent credit from expired grants and mark
  // never-approved requests expired, so expired credits can never be spent.
  const credits = await sweepExpiredCredits().catch((e) => {
    console.error("credit expiry sweep failed", e);
    return { grantsExpired: 0, requestsExpired: 0 };
  });

  console.log(JSON.stringify({ settled, pruned, credits }));
  return { settled, pruned, credits };
}

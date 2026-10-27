import { QueryCommand } from "@aws-sdk/lib-dynamodb";
import { ddb } from "../lib/db.js";
import { env } from "../lib/env.js";
import { RESERVATION_TTL_SECONDS } from "../lib/ledger.js";
import { settleOrphan, type ReservationItem } from "./orphans.js";
import { pruneWafIpSet } from "../lib/waf.js";
import { sweepExpiredCredits } from "../admin/credit-allocation.js";
import { runSecurityAnalysis } from "../lib/security-ai.js";
import { GetCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { RUNNER_LIMITS, runnerChargeMicro, safeRate } from "@codaq/core";
import { getProfile, settle } from "../lib/ledger.js";

/** Settles a leaked Console-run reservation: the minutes the run could have used, at its own rate. */
async function settleStuckRun(r: ReservationItem & { GSI1SK?: string }) {
  const sub = String(r.sub);
  const runId = String(r.generationId);
  const run = (await ddb.send(new GetCommand({ TableName: env.tableName, Key: { PK: `USER#${sub}`, SK: `RUN#${runId}` } }))).Item;
  if (!run) return settleOrphan(r, "swept-runner");
  const start = Date.parse(String(run.startedAt ?? r.GSI1SK));
  const end = Math.min(Date.now(), Date.parse(String(run.maxEndsAt ?? "")) || Date.now());
  const minutes = Math.max(1, Math.ceil((end - start) / 60_000));
  const { rawMicro, chargeMicro } = runnerChargeMicro(minutes, safeRate({ numerator: run.rateNum, denominator: run.rateDen }));
  const profile = await getProfile(sub);
  const out = await settle({ sub, generationId: runId, reservedMicro: Number(run.reservedMicro ?? r.amountMicro ?? 0), chargeMicro, rawCostMicro: rawMicro, modelId: "code-runner", projectId: String(run.projectId ?? ""), inputTokens: 0, outputTokens: 0, plan: profile?.plan ?? "FREE", reason: "run:swept" });
  await ddb
    .send(new UpdateCommand({ TableName: env.tableName, Key: { PK: `USER#${sub}`, SK: `RUN#${runId}` }, UpdateExpression: "SET #s = :stopped, stoppedAt = :now, minutes = :m, chargedMicro = :c REMOVE GSI1PK, GSI1SK", ExpressionAttributeNames: { "#s": "status" }, ExpressionAttributeValues: { ":stopped": "STOPPED", ":now": new Date().toISOString(), ":m": minutes, ":c": out.chargedMicro } }))
    .catch(() => undefined);
}

/**
 * Runs every 10 minutes:
 *  1. Settles reservations whose worker died (crash/timeout) at the last metered amount and
 *     refunds the rest — users are never left with credit stuck "in flight".
 *  2. Removes expired IP blocks from the WAF IP set.
 *  3. Runs the optional, budgeted AI-assisted security analysis on a few queued cases.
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
      // Code-runner reservations last as long as the run, and the runner reaper settles them. One
      // still here well after the longest possible run leaked (a failed release or a run stuck in
      // STOPPING): settle it from the run record so the customer's credit and slot come back.
      if (r.modelId === "code-runner") {
        if (Date.parse(String(r.GSI1SK)) > Date.now() - (RUNNER_LIMITS.maxSessionMinutes + 60) * 60_000) continue;
        await settleStuckRun(r as ReservationItem & { GSI1SK?: string }).catch((e) => console.error("stuck runner reservation", { generationId: r.generationId, e }));
        settled++;
        continue;
      }
      await settleOrphan(r as ReservationItem, "swept");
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

  const security = await runSecurityAnalysis().catch((e) => {
    console.error("security analysis batch failed", e);
    return [];
  });

  console.log(JSON.stringify({ settled, pruned, credits, securityAnalysed: security.length }));
  return { settled, pruned, credits, securityAnalysed: security.length };
}

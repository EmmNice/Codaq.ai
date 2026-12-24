/**
 * Permanently deletes closed accounts whose 14-day grace period is over (hourly), or a single
 * account right away when a new account with the same email was verified ({ sub }).
 * An account that support restored in the meantime is skipped and its queue entry removed.
 */
import { DeleteCommand } from "@aws-sdk/lib-dynamodb";
import { ddb, nowIso } from "../lib/db.js";
import { dueForPurge, purgeAccount } from "../lib/deletion.js";
import { env } from "../lib/env.js";
import { getProfile } from "../lib/ledger.js";

async function purgeIfStillClosed(sub: string, now: string): Promise<"purged" | "skipped"> {
  const p = (await getProfile(sub)) as (Record<string, unknown> & { status?: string; purgeAfter?: string; supersededBy?: string }) | null;
  // No profile left: finish any partial purge (files, sign-in) all the same.
  const due = !p || (p.status === "PENDING_DELETION" && (Boolean(p.supersededBy) || String(p.purgeAfter ?? "") <= now));
  if (!due) {
    if (p && p.status !== "PENDING_DELETION") {
      // Restored: drop stale queue entries for this account.
      const { QueryCommand } = await import("@aws-sdk/lib-dynamodb");
      const q = await ddb.send(new QueryCommand({ TableName: env.tableName, KeyConditionExpression: "PK = :pk", FilterExpression: "#s = :sub", ExpressionAttributeNames: { "#s": "sub" }, ExpressionAttributeValues: { ":pk": "ACCOUNTDELETION", ":sub": sub } }));
      for (const i of q.Items ?? []) await ddb.send(new DeleteCommand({ TableName: env.tableName, Key: { PK: i.PK, SK: i.SK } }));
    }
    return "skipped";
  }
  await purgeAccount(sub, "account-purge");
  return "purged";
}

export async function main(event: { sub?: string } = {}) {
  const now = nowIso();
  const subs = event.sub ? [event.sub] : await dueForPurge(now);
  const result = { purged: 0, skipped: 0, failed: 0 };
  for (const sub of subs) {
    try {
      result[await purgeIfStillClosed(sub, now)]++;
    } catch (e) {
      result.failed++;
      console.error("account purge failed", { sub, error: (e as Error).message });
    }
  }
  console.log(JSON.stringify({ job: "account-purge", ...result }));
  if (result.failed) throw new Error(`${result.failed} account purge(s) failed`); // retried, and alarms
  return result;
}

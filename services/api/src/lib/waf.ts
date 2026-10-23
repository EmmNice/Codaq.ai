import { GetIPSetCommand, UpdateIPSetCommand, WAFV2Client } from "@aws-sdk/client-wafv2";
import { DeleteCommand, GetCommand, PutCommand } from "@aws-sdk/lib-dynamodb";
import { ddb, nowIso, ttlIn } from "./db.js";
import { env } from "./env.js";

const waf = new WAFV2Client({});
const BLOCK_DAYS = 7;

export async function isIpBlocked(ip: string): Promise<boolean> {
  const res = await ddb.send(new GetCommand({ TableName: env.tableName, Key: { PK: `BLOCKIP#${ip}`, SK: "BLOCK" } }));
  return Boolean(res.Item && Number(res.Item.ttl) > Date.now() / 1000);
}

/**
 * Blocks an IP for 7 days: recorded in DynamoDB (enforced by our API immediately) and added
 * to the WAF IP set (enforced at the edge for every API). A scheduled job removes expired IPs.
 */
export async function blockIp(ip: string, reason: string, blockedBy = "FraudShield") {
  await ddb.send(
    new PutCommand({
      TableName: env.tableName,
      Item: { PK: `BLOCKIP#${ip}`, SK: "BLOCK", GSI1PK: "BLOCKIP", GSI1SK: nowIso(), ip, reason, blockedBy, ttl: ttlIn(BLOCK_DAYS * 86400) },
    }),
  );
  const set = env.wafIpSet;
  if (!set) return;
  const cidr = ip.includes(":") ? `${ip}/128` : `${ip}/32`;
  for (let attempt = 0; attempt < 3; attempt++) {
    const cur = await waf.send(new GetIPSetCommand({ Id: set.id, Name: set.name, Scope: set.scope }));
    const addresses = new Set(cur.IPSet?.Addresses ?? []);
    if (addresses.has(cidr) || addresses.size >= 9_000) return;
    addresses.add(cidr);
    try {
      await waf.send(
        new UpdateIPSetCommand({
          Id: set.id,
          Name: set.name,
          Scope: set.scope,
          Addresses: [...addresses],
          LockToken: cur.LockToken!,
        }),
      );
      return;
    } catch (e) {
      if ((e as { name?: string }).name !== "WAFOptimisticLockException") throw e;
    }
  }
}

/** Removes IPs whose DynamoDB block has expired from the WAF IP set. */
export async function pruneWafIpSet(activeIps: Set<string>) {
  const set = env.wafIpSet;
  if (!set) return 0;
  const cur = await waf.send(new GetIPSetCommand({ Id: set.id, Name: set.name, Scope: set.scope }));
  const keep = (cur.IPSet?.Addresses ?? []).filter((c) => activeIps.has(c.replace(/\/(32|128)$/, "")));
  const removed = (cur.IPSet?.Addresses?.length ?? 0) - keep.length;
  if (removed > 0) {
    await waf.send(
      new UpdateIPSetCommand({ Id: set.id, Name: set.name, Scope: set.scope, Addresses: keep, LockToken: cur.LockToken! }),
    );
  }
  return removed;
}

/** Lifts a block immediately: removed from DynamoDB (our API) and from the WAF IP set (the edge). */
export async function unblockIp(ip: string) {
  await ddb.send(new DeleteCommand({ TableName: env.tableName, Key: { PK: `BLOCKIP#${ip}`, SK: "BLOCK" } }));
  const set = env.wafIpSet;
  if (!set) return;
  const cidr = ip.includes(":") ? `${ip}/128` : `${ip}/32`;
  for (let attempt = 0; attempt < 3; attempt++) {
    const cur = await waf.send(new GetIPSetCommand({ Id: set.id, Name: set.name, Scope: set.scope }));
    const addresses = (cur.IPSet?.Addresses ?? []).filter((a) => a !== cidr);
    if (addresses.length === (cur.IPSet?.Addresses ?? []).length) return;
    try {
      await waf.send(new UpdateIPSetCommand({ Id: set.id, Name: set.name, Scope: set.scope, Addresses: addresses, LockToken: cur.LockToken! }));
      return;
    } catch (e) {
      if ((e as { name?: string }).name !== "WAFOptimisticLockException") throw e;
    }
  }
}

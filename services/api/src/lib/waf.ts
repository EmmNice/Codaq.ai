import { GetIPSetCommand, UpdateIPSetCommand, WAFV2Client } from "@aws-sdk/client-wafv2";
import { DeleteCommand, GetCommand, PutCommand } from "@aws-sdk/lib-dynamodb";
import { ddb, nowIso, ttlIn } from "./db.js";
import { env } from "./env.js";

const waf = new WAFV2Client({});
const BLOCK_DAYS = 7;

/** The WAF IP set for this address family, and the CIDR form WAF expects. */
const setFor = (ip: string) => (ip.includes(":") ? { set: env.wafIpSet6, cidr: `${ip.toLowerCase()}/128` } : { set: env.wafIpSet, cidr: `${ip}/32` });

export async function isIpBlocked(ip: string): Promise<boolean> {
  const res = await ddb.send(new GetCommand({ TableName: env.tableName, Key: { PK: `BLOCKIP#${ip}`, SK: "BLOCK" } }));
  return Boolean(res.Item && Number(res.Item.ttl) > Date.now() / 1000);
}

/**
 * Blocks an IP for 7 days: recorded in DynamoDB (enforced by our API immediately) and added
 * to the WAF IP set (enforced at the edge on the customer sign-in pool). A scheduled job removes
 * expired IPs. Only staff block IPs (Console → Security): automated abuse handling challenges and
 * throttles instead, because one IP is often shared by many real people.
 */
export async function blockIp(ip: string, reason: string, blockedBy = "FraudShield") {
  await ddb.send(
    new PutCommand({
      TableName: env.tableName,
      Item: { PK: `BLOCKIP#${ip}`, SK: "BLOCK", GSI1PK: "BLOCKIP", GSI1SK: nowIso(), ip, reason, blockedBy, ttl: ttlIn(BLOCK_DAYS * 86400) },
    }),
  );
  const { set, cidr } = setFor(ip);
  if (!set) return;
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
  const active = new Set([...activeIps].map((i) => i.toLowerCase()));
  let removed = 0;
  for (const set of [env.wafIpSet, env.wafIpSet6]) {
    if (!set) continue;
    const cur = await waf.send(new GetIPSetCommand({ Id: set.id, Name: set.name, Scope: set.scope }));
    const keep = (cur.IPSet?.Addresses ?? []).filter((c) => active.has(c.replace(/\/(32|128)$/, "").toLowerCase()));
    const n = (cur.IPSet?.Addresses?.length ?? 0) - keep.length;
    if (n > 0) {
      await waf.send(new UpdateIPSetCommand({ Id: set.id, Name: set.name, Scope: set.scope, Addresses: keep, LockToken: cur.LockToken! }));
      removed += n;
    }
  }
  return removed;
}

/** Lifts a block immediately: removed from DynamoDB (our API) and from the WAF IP set (the edge). */
export async function unblockIp(ip: string) {
  await ddb.send(new DeleteCommand({ TableName: env.tableName, Key: { PK: `BLOCKIP#${ip}`, SK: "BLOCK" } }));
  const { set, cidr } = setFor(ip);
  if (!set) return;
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

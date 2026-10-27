/**
 * Write sharding for busy global listings on a GSI (the ledger, reservations, the support inbox,
 * the day's generations…). One constant partition key takes every write of its kind, and a
 * DynamoDB partition tops out around 1,000 writes a second; a throttled GSI write throttles the
 * table write too. So writers spread items over SHARDS keys (`LEDGER#0` … `LEDGER#7`), picked from
 * a stable id so an item that's rewritten stays in its shard, and readers query every shard plus
 * the old unsharded key (items written before sharding) and merge them in sort-key order.
 */
import type { QueryCommandInput } from "@aws-sdk/lib-dynamodb";
import { queryFill } from "./db.js";
import { env } from "./env.js";
import { HttpError } from "./http.js";

export const SHARDS = 8;

/** A stable shard number for `id` (FNV-1a). */
export function shardOf(id: string, n = SHARDS): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < id.length; i++) {
    h ^= id.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0) % n;
}

/** The partition key to write an item with id `id` under. */
export const sharded = (base: string, id: string) => `${base}#${shardOf(id)}`;

/** Every partition key a reader must query: the legacy unsharded one first, then each shard. */
export const shardPartitions = (base: string) => [base, ...Array.from({ length: SHARDS }, (_, i) => `${base}#${i}`)];

type Index = "GSI1" | "GSI2";
// Items as the console reads them (like admin/common page()).
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Item = Record<string, any>;
/**
 * Where each partition continues on the next page: "start" (from the beginning, nothing of it used
 * yet), the key of the last item used (continue after it), or null (read to the end).
 */
type Position = "start" | Item | null;
interface ShardCursor {
  v: 1;
  s: Record<string, Position>;
}

const encode = (c: ShardCursor) => Buffer.from(JSON.stringify(c)).toString("base64url");
function decode(cursor: string | undefined, parts: string[]): ShardCursor | null {
  if (!cursor) return null;
  try {
    const c = JSON.parse(Buffer.from(cursor, "base64url").toString()) as ShardCursor;
    if (c?.v !== 1 || typeof c.s !== "object" || !c.s || Object.keys(c.s).some((k) => !parts.includes(k))) throw new Error("shape");
    return c;
  } catch {
    throw new HttpError(400, "INVALID_CURSOR");
  }
}

/**
 * One merged page across every shard of `base` on `index`, in sort-key order (newest first unless
 * `forward`). `sk` adds a sort-key condition (e.g. "GSI1SK < :cutoff"); `filter` applies after the
 * read like any FilterExpression (each shard keeps reading until it has `limit` matches).
 */
export async function queryShards(opts: {
  index: Index;
  base: string;
  limit: number;
  cursor?: string;
  forward?: boolean;
  sk?: string;
  filter?: string;
  names?: Record<string, string>;
  values?: Record<string, unknown>;
}): Promise<{ items: Item[]; cursor: string | null }> {
  const pkAttr = `${opts.index}PK`;
  const skAttr = `${opts.index}SK`;
  const parts = shardPartitions(opts.base);
  const prev = decode(opts.cursor, parts);
  const reads = await Promise.all(
    parts.map(async (pk) => {
      const at: Position = prev ? (prev.s[pk] ?? null) : "start";
      if (at === null) return { pk, at, items: [] as Item[], lastKey: undefined as Item | undefined };
      const r = await queryFill(
        {
          TableName: env.tableName,
          IndexName: opts.index,
          KeyConditionExpression: `${pkAttr} = :shardPk${opts.sk ? ` AND ${opts.sk}` : ""}`,
          ...(opts.filter ? { FilterExpression: opts.filter } : {}),
          ...(opts.names ? { ExpressionAttributeNames: opts.names } : {}),
          ExpressionAttributeValues: { ":shardPk": pk, ...(opts.values ?? {}) },
          ScanIndexForward: Boolean(opts.forward),
          Limit: opts.limit,
          ...(at === "start" ? {} : { ExclusiveStartKey: at }),
        },
        opts.limit,
        opts.filter ? 5 : 1,
      );
      return { pk, at, items: r.items, lastKey: r.lastKey };
    }),
  );
  // Merge in sort-key order (plain code-unit order, like DynamoDB's for these ASCII keys). Ties go
  // by partition, then by the order DynamoDB returned them in, so the items of each partition on a
  // page are always a prefix of what was read from it (the cursor relies on that).
  const dir = opts.forward ? 1 : -1;
  const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  const merged = reads
    .flatMap((r, pi) => r.items.map((item, idx) => ({ pk: r.pk, item, pi, idx })))
    .sort((a, b) => cmp(String(a.item[skAttr] ?? ""), String(b.item[skAttr] ?? "")) * dir || a.pi - b.pi || a.idx - b.idx);
  const page = merged.slice(0, opts.limit);
  const keyOf = (it: Item): Item => ({ PK: it.PK, SK: it.SK, [pkAttr]: it[pkAttr], [skAttr]: it[skAttr] });
  const next: ShardCursor = { v: 1, s: {} };
  for (const r of reads) {
    if (r.at === null) {
      next.s[r.pk] = null;
      continue;
    }
    // Each partition's items are already in page order, so the ones used are a prefix of them.
    const used = page.filter((t) => t.pk === r.pk).length;
    if (used === r.items.length) next.s[r.pk] = r.lastKey ?? null;
    else next.s[r.pk] = used > 0 ? keyOf(r.items[used - 1]!) : r.at;
  }
  const more = Object.values(next.s).some((v) => v !== null);
  return { items: page.map((t) => t.item), cursor: more ? encode(next) : null };
}

/** Every item of every shard of `base` (for jobs that must see them all: the sweeper, the reaper). */
export async function queryAllShards(opts: { index: Index; base: string; sk?: string; values?: Record<string, unknown>; filter?: string; names?: Record<string, string> }): Promise<Item[]> {
  const pkAttr = `${opts.index}PK`;
  const all = await Promise.all(
    shardPartitions(opts.base).map(
      async (pk) =>
        (
          await queryFill(
            {
              TableName: env.tableName,
              IndexName: opts.index,
              KeyConditionExpression: `${pkAttr} = :shardPk${opts.sk ? ` AND ${opts.sk}` : ""}`,
              ...(opts.filter ? { FilterExpression: opts.filter } : {}),
              ...(opts.names ? { ExpressionAttributeNames: opts.names } : {}),
              ExpressionAttributeValues: { ":shardPk": pk, ...(opts.values ?? {}) },
            },
            Number.POSITIVE_INFINITY,
            50,
          )
        ).items,
    ),
  );
  return all.flat();
}

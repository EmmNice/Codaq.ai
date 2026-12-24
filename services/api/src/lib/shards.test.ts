import { describe, expect, it, vi } from "vitest";

// An in-memory GSI: every partition's items, read with the same Limit/ExclusiveStartKey semantics
// (sorted by sort key, then by insertion for ties, which is what queryShards must not depend on).
const store = new Map<string, Record<string, unknown>[]>();
vi.mock("./env.js", () => ({ env: { tableName: "t" } }));
vi.mock("./db.js", () => ({
  queryFill: async (input: { ExpressionAttributeValues: Record<string, unknown>; ExclusiveStartKey?: Record<string, unknown>; Limit?: number; ScanIndexForward?: boolean }) => {
    const pk = String(input.ExpressionAttributeValues[":shardPk"]);
    const rows = [...(store.get(pk) ?? [])].sort((a, b) => (String(a.GSI2SK) < String(b.GSI2SK) ? -1 : String(a.GSI2SK) > String(b.GSI2SK) ? 1 : 0));
    if (!input.ScanIndexForward) rows.reverse();
    let start = 0;
    if (input.ExclusiveStartKey) start = rows.findIndex((r) => r.PK === input.ExclusiveStartKey!.PK && r.SK === input.ExclusiveStartKey!.SK) + 1;
    const page = rows.slice(start, start + (input.Limit ?? rows.length));
    const more = start + page.length < rows.length;
    return { items: page, lastKey: more ? { PK: page.at(-1)!.PK, SK: page.at(-1)!.SK, GSI2PK: pk, GSI2SK: page.at(-1)!.GSI2SK } : undefined };
  },
}));
const { queryShards, sharded, shardPartitions } = await import("./shards.js");

function seed(base: string, n: number, opts: { ties?: boolean; legacy?: number } = {}) {
  store.clear();
  const all: string[] = [];
  for (let i = 0; i < n; i++) {
    const id = `item${String(i).padStart(4, "0")}`;
    const pk = i < (opts.legacy ?? 0) ? base : sharded(base, id);
    // With ties, groups of 3 items share one timestamp.
    const sk = opts.ties ? `2026-10-27T10:00:${String(Math.floor(i / 3)).padStart(2, "0")}Z` : `2026-10-27T10:${String(Math.floor(i / 60)).padStart(2, "0")}:${String(i % 60).padStart(2, "0")}Z#${id}`;
    store.set(pk, [...(store.get(pk) ?? []), { PK: `X#${id}`, SK: "META", GSI2PK: pk, GSI2SK: sk, id }]);
    all.push(id);
  }
  return all;
}
async function readAll(base: string, limit: number) {
  const seen: string[] = [];
  const sks: string[] = [];
  let cursor: string | undefined;
  for (let i = 0; i < 1000; i++) {
    const r = await queryShards({ index: "GSI2", base, limit, cursor });
    seen.push(...r.items.map((x) => String(x.id)));
    sks.push(...r.items.map((x) => String(x.GSI2SK)));
    expect(r.items.length).toBeLessThanOrEqual(limit);
    if (!r.cursor) break;
    cursor = r.cursor;
  }
  return { seen, sks };
}

describe("sharded listings", () => {
  it("spreads ids over every shard and readers query them all plus the old key", () => {
    const used = new Set(Array.from({ length: 400 }, (_, i) => sharded("LEDGER", `id-${i}`)));
    expect(used.size).toBe(8);
    expect(shardPartitions("LEDGER")).toEqual(["LEDGER", ...Array.from({ length: 8 }, (_, i) => `LEDGER#${i}`)]);
    expect(sharded("LEDGER", "same")).toBe(sharded("LEDGER", "same"));
  });

  for (const [name, opts, limit] of [
    ["unique sort keys", {}, 7],
    ["tied sort keys", { ties: true }, 5],
    ["legacy unsharded items", { legacy: 40 }, 11],
    ["one big page", {}, 500],
  ] as const) {
    it(`pages through everything exactly once, newest first (${name})`, async () => {
      const all = seed("TICKETS", 173, opts);
      const { seen, sks } = await readAll("TICKETS", limit);
      expect(seen.length).toBe(all.length);
      expect(new Set(seen).size).toBe(all.length);
      expect([...sks].sort().reverse()).toEqual(sks);
    });
  }

  it("rejects a cursor that isn't one of ours", async () => {
    await expect(queryShards({ index: "GSI2", base: "TICKETS", limit: 5, cursor: "bm9wZQ" })).rejects.toThrow();
  });
});

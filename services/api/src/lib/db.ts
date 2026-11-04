import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { BatchGetCommand, DynamoDBDocumentClient, QueryCommand, type QueryCommandInput } from "@aws-sdk/lib-dynamodb";

export const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({ maxAttempts: 4 }), {
  marshallOptions: { removeUndefinedValues: true },
});

export const nowIso = () => new Date().toISOString();
export const today = () => new Date().toISOString().slice(0, 10);
export const ttlIn = (seconds: number) => Math.floor(Date.now() / 1000) + seconds;

export function newId(): string {
  return crypto.randomUUID().replace(/-/g, "").slice(0, 20);
}

export function isConditionalFailure(err: unknown): boolean {
  const name = (err as { name?: string })?.name;
  return name === "ConditionalCheckFailedException" || name === "TransactionCanceledException";
}

/**
 * Runs a query until it has at least `want` items (or nothing is left, or `maxReads` pages were
 * read). A FilterExpression is applied after Limit, so one page can come back short or empty
 * even though more matches exist further on.
 */
export async function queryFill(input: QueryCommandInput, want: number, maxReads = 10): Promise<{ items: Record<string, unknown>[]; lastKey?: Record<string, unknown> }> {
  const items: Record<string, unknown>[] = [];
  let lastKey = input.ExclusiveStartKey as Record<string, unknown> | undefined;
  for (let i = 0; i < maxReads; i++) {
    const r = await ddb.send(new QueryCommand({ ...input, ExclusiveStartKey: lastKey }));
    items.push(...((r.Items ?? []) as Record<string, unknown>[]));
    lastKey = r.LastEvaluatedKey as Record<string, unknown> | undefined;
    if (!lastKey || items.length >= want) break;
  }
  return { items, lastKey };
}

export const encodeCursor = (k?: Record<string, unknown>) => (k ? Buffer.from(JSON.stringify(k)).toString("base64url") : null);

/**
 * Reads many items by key, 100 per request, retrying keys DynamoDB leaves unprocessed (it does
 * under load) so nothing silently goes missing. Duplicate keys are read once. Order isn't kept.
 */
export async function batchGetAll(table: string, keyList: Record<string, unknown>[], opts: { consistent?: boolean } = {}): Promise<Record<string, unknown>[]> {
  const seen = new Set<string>();
  const unique = keyList.filter((k) => {
    const id = JSON.stringify([k.PK, k.SK]);
    return seen.has(id) ? false : (seen.add(id), true);
  });
  const out: Record<string, unknown>[] = [];
  for (let i = 0; i < unique.length; i += 100) {
    let pending: Record<string, unknown>[] | undefined = unique.slice(i, i + 100);
    for (let attempt = 0; pending?.length; attempt++) {
      if (attempt > 0) await new Promise((r) => setTimeout(r, Math.min(1000, 50 * 2 ** attempt) * (0.5 + Math.random())));
      if (attempt > 8) throw new Error("BatchGet kept returning unprocessed keys");
      const r = await ddb.send(new BatchGetCommand({ RequestItems: { [table]: { Keys: pending, ...(opts.consistent ? { ConsistentRead: true } : {}) } } }));
      out.push(...((r.Responses?.[table] ?? []) as Record<string, unknown>[]));
      pending = r.UnprocessedKeys?.[table]?.Keys as Record<string, unknown>[] | undefined;
    }
  }
  return out;
}

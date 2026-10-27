import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, QueryCommand, type QueryCommandInput } from "@aws-sdk/lib-dynamodb";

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

/**
 * Gives every existing account a customer ID (accounts created before IDs existed).
 *   TABLE_NAME=codaq-dev-main npx tsx scripts/backfill-customer-ids.ts
 * Safe to rerun: accounts that already have an ID are left alone.
 */
import { QueryCommand } from "@aws-sdk/lib-dynamodb";
import { ddb } from "../src/lib/db.js";
import { env } from "../src/lib/env.js";
import { ensureCustomerId } from "../src/lib/customer-id.js";

let start: Record<string, unknown> | undefined;
let assigned = 0;
let kept = 0;
do {
  const page = await ddb.send(
    new QueryCommand({
      TableName: env.tableName,
      IndexName: "GSI2",
      KeyConditionExpression: "GSI2PK = :pk",
      ExpressionAttributeValues: { ":pk": "USERS" },
      ProjectionExpression: "#s, customerId",
      ExpressionAttributeNames: { "#s": "sub" },
      ExclusiveStartKey: start,
    }),
  );
  for (const u of page.Items ?? []) {
    if (u.customerId) {
      kept++;
      continue;
    }
    const id = await ensureCustomerId(String(u.sub));
    if (id) assigned++;
  }
  start = page.LastEvaluatedKey;
} while (start);
console.log(JSON.stringify({ table: env.tableName, assigned, alreadyHad: kept }));

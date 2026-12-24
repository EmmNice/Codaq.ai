/**
 * Customer IDs (cdq_…, see packages/core/src/customer-id.ts). The reservation item
 * CUSTOMERID#<id> is written with a condition, so an ID can belong to only one account, and it is
 * kept after the account is deleted so the ID is never handed out again.
 */
import { randomBytes } from "node:crypto";
import { GetCommand, PutCommand, TransactWriteCommand } from "@aws-sdk/lib-dynamodb";
import { isCustomerId, keys, newCustomerId } from "@codaq/core";
import { ddb, nowIso } from "./db.js";
import { env } from "./env.js";

export const generateCustomerId = () => newCustomerId((n) => randomBytes(n));
export const customerIdKey = (id: string) => ({ PK: `CUSTOMERID#${id}`, SK: "OWNER" });

/** The reservation item for a new ID, for use inside the account-creation transaction. */
export const customerIdReservation = (id: string, sub: string) => ({
  TableName: env.tableName,
  Item: { ...customerIdKey(id), type: "CUSTOMER_ID", sub, createdAt: nowIso() },
  ConditionExpression: "attribute_not_exists(PK)",
});

/** The account (sub) a customer ID belongs to, or null. */
export async function subForCustomerId(id: string): Promise<string | null> {
  if (!isCustomerId(id)) return null;
  const r = await ddb.send(new GetCommand({ TableName: env.tableName, Key: customerIdKey(id.trim()) }));
  return (r.Item?.sub as string | undefined) ?? null;
}

/**
 * Gives an existing account its ID if it has none (accounts created before IDs existed). Safe to
 * call repeatedly and concurrently: the profile only accepts an ID when it has none.
 */
export async function ensureCustomerId(sub: string, current?: string): Promise<string | null> {
  if (current) return current;
  for (let attempt = 0; attempt < 3; attempt++) {
    const id = generateCustomerId();
    try {
      await ddb.send(
        new TransactWriteCommand({
          TransactItems: [
            { Put: customerIdReservation(id, sub) },
            {
              Update: {
                TableName: env.tableName,
                Key: keys.user(sub),
                UpdateExpression: "SET customerId = :id",
                ConditionExpression: "attribute_exists(PK) AND attribute_not_exists(customerId)",
                ExpressionAttributeValues: { ":id": id },
              },
            },
          ],
        }),
      );
      return id;
    } catch (e) {
      if ((e as { name?: string }).name !== "TransactionCanceledException") throw e;
      // Either the ID was taken (retry with a new one) or the profile got one meanwhile.
      const now = (await ddb.send(new GetCommand({ TableName: env.tableName, Key: keys.user(sub), ProjectionExpression: "customerId" }))).Item;
      if (now?.customerId) return String(now.customerId);
      if (!now) return null;
    }
  }
  throw new Error("could not assign a customer ID");
}

/** For backfills: the reservation alone (used when the profile write happens elsewhere). */
export async function reserveCustomerId(id: string, sub: string) {
  await ddb.send(new PutCommand(customerIdReservation(id, sub)));
}

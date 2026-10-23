/**
 * Immediate session revocation for staff.
 *
 * API Gateway's JWT authorizer validates a token's signature and expiry but does not consult
 * Cognito for revocation, so a still-valid (≤30 min) access token would otherwise keep working
 * after an admin is revoked. To make revocation take effect immediately, revoking writes a short
 * tombstone keyed by the staff sub, and every admin request checks it. The tombstone auto-expires
 * (DynamoDB TTL) after the maximum access-token lifetime, by which point the token is dead anyway.
 */
import { DeleteCommand, GetCommand, PutCommand } from "@aws-sdk/lib-dynamodb";
import { ddb, nowIso, ttlIn } from "../lib/db.js";
import { env } from "../lib/env.js";
import { HttpError } from "../lib/http.js";

/** Covers the 30-min access-token lifetime with margin. */
const REVOKE_WINDOW_SECONDS = 35 * 60;
const key = (sub: string) => ({ PK: `STAFFREVOKED#${sub}`, SK: "REVOKED" });

/** Called on revoke: any live token for this sub is rejected until it expires. */
export async function markSessionRevoked(sub: string, by: string) {
  await ddb.send(
    new PutCommand({
      TableName: env.tableName,
      Item: { ...key(sub), type: "STAFF_REVOKED", revokedBy: by, revokedAt: nowIso(), ttl: ttlIn(REVOKE_WINDOW_SECONDS) },
    }),
  );
}

/** Lets a re-invited/re-enabled account sign back in before the tombstone would expire. */
export async function clearSessionRevoked(sub: string) {
  await ddb.send(new DeleteCommand({ TableName: env.tableName, Key: key(sub) })).catch(() => undefined);
}

/** Throws 401 if this staff session was revoked. Called on every admin request. */
export async function assertSessionActive(sub: string) {
  const res = await ddb.send(new GetCommand({ TableName: env.tableName, Key: key(sub), ConsistentRead: true }));
  if (res.Item) throw new HttpError(401, "SESSION_REVOKED", "Your access has been revoked. Please contact a super admin.");
}

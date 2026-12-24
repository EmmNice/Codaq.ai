/**
 * Sign-up proof-of-work challenge (server side). See @codaq/core pow.ts for the client solver.
 *
 * Token: `v1.<expSec>.<bits>.<salt>.<mac>`; mac = HMAC-SHA256(key, "pow:" + payload), base64url.
 * Stateless to issue; single-use on redemption (conditional put on POW#<salt>), so one solved
 * challenge can't be replayed for many sign-ups.
 */
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { PutCommand } from "@aws-sdk/lib-dynamodb";
import { checkPowSolution, parsePowToken, type PowChallenge } from "@codaq/core";
import { ddb, isConditionalFailure } from "./db.js";
import { env } from "./env.js";
import { appSecret } from "./secrets.js";

const mac = (key: string, payload: string) => createHmac("sha256", key).update(`pow:${payload}`).digest("base64url").slice(0, 32);

export async function issueChallenge(bits: number, ttlSeconds: number, now = Date.now()): Promise<PowChallenge> {
  const { signupHmacKey } = await appSecret();
  const exp = Math.floor(now / 1000) + ttlSeconds;
  const payload = `v1.${exp}.${Math.round(bits)}.${randomBytes(12).toString("base64url")}`;
  return { token: `${payload}.${mac(signupHmacKey, payload)}`, bits: Math.round(bits), expiresAt: new Date(exp * 1000).toISOString() };
}

export type ChallengeResult = "ok" | "invalid" | "expired" | "too_easy" | "reused" | "unsolved";

/** Verifies a solution: genuine token, not expired, hard enough, solved, and never used before. */
export async function redeemChallenge(token: string, nonce: string, minBits: number, now = Date.now()): Promise<ChallengeResult> {
  const p = parsePowToken(token);
  if (!p) return "invalid";
  const { signupHmacKey } = await appSecret();
  const expected = Buffer.from(mac(signupHmacKey, p.payload));
  const got = Buffer.from(p.mac);
  if (expected.length !== got.length || !timingSafeEqual(expected, got)) return "invalid";
  if (p.exp * 1000 < now) return "expired";
  if (p.bits < minBits) return "too_easy";
  if (!checkPowSolution(token, nonce)) return "unsolved";
  try {
    await ddb.send(
      new PutCommand({
        TableName: env.tableName,
        Item: { PK: `POW#${p.salt}`, SK: "USED", type: "POW_USED", ttl: p.exp + 3600 },
        ConditionExpression: "attribute_not_exists(PK)",
      }),
    );
  } catch (e) {
    if (isConditionalFailure(e)) return "reused";
    throw e;
  }
  return "ok";
}

import {
  AdminGetUserCommand,
  CognitoIdentityProviderClient,
  ResendConfirmationCodeCommand,
  SignUpCommand,
} from "@aws-sdk/client-cognito-identity-provider";
import { DeleteCommand, GetCommand, PutCommand, QueryCommand } from "@aws-sdk/lib-dynamodb";
import { canonicalEmail, decideSignup, FRAUD_LIMITS } from "@codaq/core";
import { requireFeature } from "../lib/platform-config.js";
import type { APIGatewayProxyEventV2 } from "aws-lambda";
import { z } from "zod";
import { fraudAlert } from "../lib/audit.js";
import { ddb, isConditionalFailure, ttlIn } from "../lib/db.js";
import { env } from "../lib/env.js";
import { clientIp, handler, HttpError, json, parseBody } from "../lib/http.js";
import { DAY, hit, HOUR } from "../lib/rate.js";
import { appSecret, signSignup } from "../lib/secrets.js";
import { blockIp, isIpBlocked } from "../lib/waf.js";

// SignUp is not idempotent: an automatic retry after a slow-but-successful call fails with
// "User already exists". Never retry it at the SDK level.
const cognito = new CognitoIdentityProviderClient({ maxAttempts: 1 });
const cognitoAdmin = new CognitoIdentityProviderClient({});

/** If the email belongs to an account that never finished verification, resend its code. */
async function resendIfUnconfirmed(email: string): Promise<boolean> {
  try {
    const u = await cognitoAdmin.send(new AdminGetUserCommand({ UserPoolId: env.userPoolId, Username: email.toLowerCase() }));
    if (u.UserStatus !== "UNCONFIRMED") return false;
    await cognitoAdmin.send(new ResendConfirmationCodeCommand({ ClientId: env.userPoolClientId, Username: email.toLowerCase() }));
    return true;
  } catch (e) {
    console.warn("resend check failed", e);
    return false;
  }
}

const Body = z.object({
  email: z.email().max(254),
  password: z.string().min(10).max(128),
  name: z.string().trim().min(1).max(80).optional(),
  /** The person saw the "recently closed account" warning and chose to start fresh. */
  replaceDeleted: z.boolean().optional(),
  /** Version of the Terms of Service shown on the sign-up page, recorded as accepted. */
  termsVersion: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
});

/** How long an unverified sign-up holds its email before another variant may take it over. */
const PENDING_HOLD_SECONDS = 24 * 3600;

/**
 * Atomically reserves the canonical email for this exact address before Cognito creates the
 * user. Two variants of one inbox ("john.doe@" / "johndoe+x@gmail.com") or two simultaneous
 * requests can therefore never both create an account. Re-sending for the same address is fine.
 */
async function reservePending(email: string, ip: string, replacesDeleted = false, termsVersion?: string): Promise<boolean> {
  const now = Math.floor(Date.now() / 1000);
  try {
    await ddb.send(
      new PutCommand({
        TableName: env.tableName,
        Item: { PK: `PENDING#${canonicalEmail(email)}`, SK: "SIGNUP", email: email.toLowerCase(), ip, createdAtEpoch: now, ttl: ttlIn(7 * 86400), ...(replacesDeleted ? { replacesDeleted: true } : {}), ...(termsVersion ? { termsVersion, termsAcceptedAt: new Date().toISOString() } : {}) },
        ConditionExpression: "attribute_not_exists(PK) OR attribute_not_exists(email) OR email = :email OR createdAtEpoch < :cutoff",
        ExpressionAttributeValues: { ":email": email.toLowerCase(), ":cutoff": now - PENDING_HOLD_SECONDS },
      }),
    );
    return true;
  } catch (e) {
    if (isConditionalFailure(e)) return false;
    throw e;
  }
}

async function releasePending(email: string) {
  await ddb
    .send(
      new DeleteCommand({
        TableName: env.tableName,
        Key: { PK: `PENDING#${canonicalEmail(email)}`, SK: "SIGNUP" },
        ConditionExpression: "email = :email",
        ExpressionAttributeValues: { ":email": email.toLowerCase() },
      }),
    )
    .catch(() => undefined);
}

/** Accounts registered to this (canonical) email, with their status. */
async function emailOwners(email: string): Promise<{ sub: string; status: string; purgeAfter?: string }[]> {
  const res = await ddb.send(
    new QueryCommand({
      TableName: env.tableName,
      IndexName: "GSI1",
      KeyConditionExpression: "GSI1PK = :pk",
      ExpressionAttributeValues: { ":pk": `EMAIL#${canonicalEmail(email)}` },
      Limit: 5,
    }),
  );
  const out = [];
  for (const i of res.Items ?? []) {
    if (i.SK !== "PROFILE") continue;
    const p = (await ddb.send(new GetCommand({ TableName: env.tableName, Key: { PK: i.PK, SK: "PROFILE" }, ConsistentRead: true }))).Item;
    if (p) out.push({ sub: String(p.sub), status: String(p.status), purgeAfter: p.purgeAfter as string | undefined });
  }
  return out;
}

export const main = handler(async (event: APIGatewayProxyEventV2) => {
  const { email, password, name, replaceDeleted, termsVersion } = parseBody(event, Body);
  await requireFeature("signups");
  const ip = clientIp(event);

  const [ipBlocked, owners, recent] = await Promise.all([
    isIpBlocked(ip),
    emailOwners(email),
    // Read the current count without incrementing: +0.
    hit("SIGNUP_IP", ip, HOUR, 0),
  ]);

  const closed = owners.filter((o) => o.status === "PENDING_DELETION");
  const decision = decideSignup({ email, signupsFromIpLastHour: recent, ipBlocked, canonicalEmailExists: owners.length > closed.length });
  if (!decision.allow) {
    if (decision.reason === "IP_RATE_LIMIT") {
      const offences = await hit("SIGNUP_BLOCKED", ip, DAY);
      await fraudAlert({ kind: "SIGNUP_IP_RATE", ip, details: { email, offences } });
      // Shared IPs (offices, campuses) get rate-limited first; repeat offenders get an edge block.
      if (offences >= FRAUD_LIMITS.ipBlockAfterOffences) await blockIp(ip, "Repeated sign-up abuse");
      throw new HttpError(429, "TOO_MANY_SIGNUPS", "Too many accounts were created from your network. Try again later.");
    }
    if (decision.reason === "DISPOSABLE_EMAIL") {
      throw new HttpError(400, "DISPOSABLE_EMAIL", "Please use a permanent email address.");
    }
    if (decision.reason === "DUPLICATE_EMAIL") {
      throw new HttpError(409, "EMAIL_EXISTS", "An account with this email already exists. Try logging in.");
    }
    throw new HttpError(403, "SIGNUP_BLOCKED", "Sign-ups from your network are temporarily blocked.");
  }

  // The email belongs to an account closed in the last 14 days: say so before anything happens.
  if (closed.length && !replaceDeleted) {
    throw new HttpError(409, "RECENTLY_DELETED", "An account with this email was closed recently. It can still be restored by support until it is permanently deleted.", {
      purgeAfter: closed.map((c) => c.purgeAfter).filter(Boolean).sort()[0],
    });
  }

  if (!(await reservePending(email, ip, Boolean(closed.length && replaceDeleted), termsVersion))) {
    throw new HttpError(409, "EMAIL_EXISTS", "An account with this email is already being set up. Check your inbox for the verification code, or log in.");
  }

  const { signupHmacKey } = await appSecret();
  let keepReservation = false;
  try {
    const res = await cognito.send(
      new SignUpCommand({
        ClientId: env.userPoolClientId,
        Username: email.toLowerCase(),
        Password: password,
        UserAttributes: [{ Name: "email", Value: email.toLowerCase() }, ...(name ? [{ Name: "name", Value: name }] : [])],
        ClientMetadata: { signupToken: signSignup(signupHmacKey, email, ip), ...(closed.length && replaceDeleted ? { replaceDeleted: "1" } : {}) },
      }),
    );
    keepReservation = true;
    await hit("SIGNUP_IP", ip, HOUR);
    return json(200, {
      userConfirmed: res.UserConfirmed ?? false,
      delivery: res.CodeDeliveryDetails?.DeliveryMedium ?? "EMAIL",
      destination: res.CodeDeliveryDetails?.Destination,
    });
  } catch (err) {
    const n = (err as { name?: string }).name;
    console.warn("cognito signup rejected", { name: n, message: (err as Error).message });
    if (n === "UsernameExistsException") {
      keepReservation = true; // the same address already has a Cognito user
      if (await resendIfUnconfirmed(email)) return json(200, { userConfirmed: false, delivery: "EMAIL", resent: true });
      throw new HttpError(409, "EMAIL_EXISTS", "An account with this email already exists. Try logging in.");
    }
    if (n === "InvalidPasswordException") {
      throw new HttpError(400, "WEAK_PASSWORD", "Password needs 10+ characters with upper, lower case and a number.");
    }
    if (n === "UserLambdaValidationException") {
      if (/already exists/i.test((err as Error).message)) throw new HttpError(409, "EMAIL_EXISTS", "An account with this email already exists. Try logging in.");
      throw new HttpError(403, "SIGNUP_BLOCKED", "Sign-up was not allowed.");
    }
    if (n === "TooManyRequestsException" || n === "LimitExceededException") {
      throw new HttpError(429, "RATE_LIMITED", "Too many attempts. Please wait a minute and try again.");
    }
    throw err;
  } finally {
    if (!keepReservation) await releasePending(email);
  }
});

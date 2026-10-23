import {
  AdminGetUserCommand,
  CognitoIdentityProviderClient,
  ResendConfirmationCodeCommand,
  SignUpCommand,
} from "@aws-sdk/client-cognito-identity-provider";
import { PutCommand, QueryCommand } from "@aws-sdk/lib-dynamodb";
import { canonicalEmail, decideSignup, FRAUD_LIMITS } from "@codaq/core";
import { requireFeature } from "../lib/platform-config.js";
import type { APIGatewayProxyEventV2 } from "aws-lambda";
import { z } from "zod";
import { fraudAlert } from "../lib/audit.js";
import { ddb, ttlIn } from "../lib/db.js";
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
});

async function canonicalEmailExists(email: string): Promise<boolean> {
  const res = await ddb.send(
    new QueryCommand({
      TableName: env.tableName,
      IndexName: "GSI1",
      KeyConditionExpression: "GSI1PK = :pk",
      ExpressionAttributeValues: { ":pk": `EMAIL#${canonicalEmail(email)}` },
      Limit: 1,
    }),
  );
  return (res.Count ?? 0) > 0;
}

export const main = handler(async (event: APIGatewayProxyEventV2) => {
  const { email, password, name } = parseBody(event, Body);
  await requireFeature("signups");
  const ip = clientIp(event);

  const [ipBlocked, exists, recent] = await Promise.all([
    isIpBlocked(ip),
    canonicalEmailExists(email),
    // Read the current count without incrementing: +0.
    hit("SIGNUP_IP", ip, HOUR, 0),
  ]);

  const decision = decideSignup({ email, signupsFromIpLastHour: recent, ipBlocked, canonicalEmailExists: exists });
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

  const { signupHmacKey } = await appSecret();
  try {
    const res = await cognito.send(
      new SignUpCommand({
        ClientId: env.userPoolClientId,
        Username: email.toLowerCase(),
        Password: password,
        UserAttributes: [{ Name: "email", Value: email.toLowerCase() }, ...(name ? [{ Name: "name", Value: name }] : [])],
        ClientMetadata: { signupToken: signSignup(signupHmacKey, email, ip) },
      }),
    );
    await Promise.all([
      hit("SIGNUP_IP", ip, HOUR),
      ddb.send(
        new PutCommand({
          TableName: env.tableName,
          Item: { PK: `PENDING#${canonicalEmail(email)}`, SK: "SIGNUP", ip, ttl: ttlIn(7 * 86400) },
        }),
      ),
    ]);
    return json(200, {
      userConfirmed: res.UserConfirmed ?? false,
      delivery: res.CodeDeliveryDetails?.DeliveryMedium ?? "EMAIL",
      destination: res.CodeDeliveryDetails?.Destination,
    });
  } catch (err) {
    const n = (err as { name?: string }).name;
    console.warn("cognito signup rejected", { name: n, message: (err as Error).message });
    if (n === "UsernameExistsException") {
      if (await resendIfUnconfirmed(email)) return json(200, { userConfirmed: false, delivery: "EMAIL", resent: true });
      throw new HttpError(409, "EMAIL_EXISTS", "An account with this email already exists. Try logging in.");
    }
    if (n === "InvalidPasswordException") {
      throw new HttpError(400, "WEAK_PASSWORD", "Password needs 10+ characters with upper, lower case and a number.");
    }
    if (n === "UserLambdaValidationException") throw new HttpError(403, "SIGNUP_BLOCKED", "Sign-up was not allowed.");
    if (n === "TooManyRequestsException" || n === "LimitExceededException") {
      throw new HttpError(429, "RATE_LIMITED", "Too many attempts. Please wait a minute and try again.");
    }
    throw err;
  }
});

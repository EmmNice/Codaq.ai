import { GetCommand } from "@aws-sdk/lib-dynamodb";
import { canonicalEmail, isDisposableEmail } from "@codaq/core";
import type { PostConfirmationTriggerEvent, PreSignUpTriggerEvent } from "aws-lambda";
import { ddb } from "../lib/db.js";
import { env } from "../lib/env.js";
import { createProfileWithSignupCredit } from "../lib/ledger.js";
import { appSecret, verifySignup } from "../lib/secrets.js";

/**
 * Cognito Pre Sign-up. Self sign-ups must carry a fresh token issued by POST /auth/signup,
 * so nobody can bypass FraudShield by calling Cognito's public SignUp API directly.
 */
export async function preSignUp(event: PreSignUpTriggerEvent): Promise<PreSignUpTriggerEvent> {
  const email = String(event.request.userAttributes.email ?? "");
  if (isDisposableEmail(email)) throw new Error("Please use a permanent email address.");

  if (event.triggerSource === "PreSignUp_SignUp") {
    const token = event.request.clientMetadata?.signupToken;
    const { signupHmacKey } = await appSecret();
    if (!token || !verifySignup(signupHmacKey, email, token)) {
      throw new Error(`Please sign up at ${new URL(env.publicSiteUrl).host}.`);
    }
  }
  // External providers (Google) verify the email themselves.
  if (event.triggerSource === "PreSignUp_ExternalProvider") {
    event.response.autoVerifyEmail = true;
  }
  return event;
}

/** Cognito Post Confirmation: create the profile and grant the one-time $5 credit. */
export async function postConfirmation(event: PostConfirmationTriggerEvent): Promise<PostConfirmationTriggerEvent> {
  if (event.triggerSource !== "PostConfirmation_ConfirmSignUp") return event;
  const attrs = event.request.userAttributes;
  const email = String(attrs.email ?? "");
  const pending = await ddb.send(
    new GetCommand({ TableName: env.tableName, Key: { PK: `PENDING#${canonicalEmail(email)}`, SK: "SIGNUP" } }),
  );
  await createProfileWithSignupCredit({
    sub: String(attrs.sub),
    email,
    name: attrs.name,
    signupIp: pending.Item?.ip as string | undefined,
  });
  return event;
}

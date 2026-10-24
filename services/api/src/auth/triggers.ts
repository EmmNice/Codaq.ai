import { AdminDeleteUserCommand, CognitoIdentityProviderClient } from "@aws-sdk/client-cognito-identity-provider";
import { GetCommand, QueryCommand } from "@aws-sdk/lib-dynamodb";
import { canonicalEmail, isDisposableEmail, passwordResetCode, verifyEmailCode, welcome } from "@codaq/core";
import type { CustomMessageTriggerEvent, PostConfirmationTriggerEvent, PreSignUpTriggerEvent } from "aws-lambda";
import { ddb } from "../lib/db.js";
import { env } from "../lib/env.js";
import { createProfileWithSignupCredit, getProfile } from "../lib/ledger.js";
import { appSecret, verifySignup } from "../lib/secrets.js";
import { sendEmail } from "../lib/email.js";

const cognito = new CognitoIdentityProviderClient({});

/** Message Cognito shows when a sign-up is refused because the email already has an account. */
export const DUPLICATE_ACCOUNT_MESSAGE = "An account with this email already exists. Log in instead.";

/**
 * The account (Cognito sub) that already owns this email, if any. Compares CANONICAL emails
 * (case, gmail dots and +tags ignored), so "John.Doe+x@gmail.com" and "johndoe@gmail.com"
 * are the same person and can only ever have one Codaq account.
 */
export async function existingOwner(email: string, exceptSub?: string): Promise<string | null> {
  const res = await ddb.send(
    new QueryCommand({
      TableName: env.tableName,
      IndexName: "GSI1",
      KeyConditionExpression: "GSI1PK = :pk",
      ExpressionAttributeValues: { ":pk": `EMAIL#${canonicalEmail(email)}` },
      Limit: 5,
    }),
  );
  const owner = (res.Items ?? []).map((i) => String(i.sub ?? "")).find((s) => s && s !== exceptSub);
  return owner ?? null;
}

/**
 * Cognito Pre Sign-up. Self sign-ups must carry a fresh token issued by POST /auth/signup,
 * so nobody can bypass FraudShield by calling Cognito's public SignUp API directly. Every
 * route into the pool (self sign-up, admin-created users, future Google/GitHub sign-in) is
 * refused when the email already belongs to an account.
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
  if (email && (await existingOwner(email))) throw new Error(DUPLICATE_ACCOUNT_MESSAGE);

  // External providers (Google) verify the email themselves.
  if (event.triggerSource === "PreSignUp_ExternalProvider") {
    event.response.autoVerifyEmail = true;
  }
  return event;
}

/**
 * Cognito Post Confirmation: create the profile and grant the one-time $5 credit.
 *
 * Last line of defence for one-account-per-email: if another account already owns this
 * (canonical) email — e.g. two variants were registered before either was verified — the new
 * Cognito user is deleted again and confirmation fails with a clear message, so no second
 * account can exist.
 */
export async function postConfirmation(event: PostConfirmationTriggerEvent): Promise<PostConfirmationTriggerEvent> {
  if (event.triggerSource !== "PostConfirmation_ConfirmSignUp") return event;
  const attrs = event.request.userAttributes;
  const email = String(attrs.email ?? "");
  const sub = String(attrs.sub);

  const rejectDuplicate = async (owner: string) => {
    console.warn("duplicate account refused", { sub, owner });
    await cognito.send(new AdminDeleteUserCommand({ UserPoolId: event.userPoolId, Username: event.userName })).catch((e) => console.error("delete duplicate failed", e));
    throw new Error(DUPLICATE_ACCOUNT_MESSAGE);
  };

  const owner = await existingOwner(email, sub);
  if (owner) await rejectDuplicate(owner);

  const pending = await ddb.send(
    new GetCommand({ TableName: env.tableName, Key: { PK: `PENDING#${canonicalEmail(email)}`, SK: "SIGNUP" } }),
  );
  const { created } = await createProfileWithSignupCredit({ sub, email, name: attrs.name, signupIp: pending.Item?.ip as string | undefined });
  // Not created and no profile of our own: the atomic email-owner record belongs to someone else.
  if (!created && !(await getProfile(sub))) await rejectDuplicate("email-owner-record");
  if (created) await sendWelcome(sub, email, attrs.name);
  return event;
}

/**
 * Cognito Custom Message. Passes every message through unchanged, except a request to change
 * a signed-in user's email: the email is the account's identity (one account per email), so it
 * can't be changed by the user. Refusing here stops Cognito sending the verification code, so
 * the change never completes; the pool also keeps the original email until a change is verified.
 */
export async function customMessage(event: CustomMessageTriggerEvent): Promise<CustomMessageTriggerEvent> {
  if (event.triggerSource === "CustomMessage_UpdateUserAttribute" || event.triggerSource === "CustomMessage_VerifyUserAttribute") {
    throw new Error("Your email address can't be changed. Contact support if you need to move your account.");
  }
  // Branded versions of Cognito's own emails. Cognito replaces {####} with the code.
  const code = event.request.codeParameter;
  const links = brandLinks();
  const name = event.request.userAttributes?.name;
  const content =
    event.triggerSource === "CustomMessage_SignUp" || event.triggerSource === "CustomMessage_ResendCode" ? verifyEmailCode({ code, name, minutes: 24 * 60 }, links)
    : event.triggerSource === "CustomMessage_ForgotPassword" ? passwordResetCode({ code, minutes: 60 }, links)
    : null;
  // Cognito limits: subject 140 characters, message 20,000. Fall back to its plain default if a
  // template ever outgrows that, rather than failing the sign-up.
  if (content && code && content.html.includes(code) && content.html.length <= 20_000) {
    event.response.emailSubject = content.subject.slice(0, 140);
    event.response.emailMessage = content.html;
  }
  return event;
}

function brandLinks() {
  const site = env.publicSiteUrl;
  return { appUrl: site, supportEmail: process.env.SUPPORT_EMAIL || "support@getcodaq.com", assetsUrl: process.env.EMAIL_ASSETS_URL || site };
}

/** Best-effort welcome email after the account is confirmed (never blocks confirmation). */
async function sendWelcome(sub: string, email: string, name?: string) {
  try {
    await sendEmail({ to: email, category: "noreply", content: welcome({ name }, brandLinks()), idempotencyKey: `welcome-${sub}` });
  } catch (e) {
    console.warn("welcome email failed", (e as Error).message);
  }
}

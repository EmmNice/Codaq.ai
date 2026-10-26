import { AdminDeleteUserCommand, CognitoIdentityProviderClient } from "@aws-sdk/client-cognito-identity-provider";
import { recordReferral } from "../lib/referrals.js";
import { DeleteCommand, GetCommand, QueryCommand } from "@aws-sdk/lib-dynamodb";
import { canonicalEmail, isDisposableEmail, passwordResetCode, verifyEmailCode, welcome } from "@codaq/core";
import type { CustomMessageTriggerEvent, PostAuthenticationTriggerEvent, PostConfirmationTriggerEvent, PreAuthenticationTriggerEvent, PreSignUpTriggerEvent } from "aws-lambda";
import { hit, HOUR, MINUTE } from "../lib/rate.js";
import { securityAlert, securityPolicy, signal } from "../lib/security.js";
import { ddb } from "../lib/db.js";
import { env } from "../lib/env.js";
import { createProfileWithSignupCredit, getProfile } from "../lib/ledger.js";
import { appSecret, verifySignup } from "../lib/secrets.js";
import { sendEmail } from "../lib/email.js";
import { supersedeDeletedAccount } from "../lib/deletion.js";

const cognito = new CognitoIdentityProviderClient({});

/** Message Cognito shows when a sign-up is refused because the email already has an account. */
export const DUPLICATE_ACCOUNT_MESSAGE = "An account with this email already exists. Log in instead.";

/**
 * The account (Cognito sub) that already owns this email, if any. Compares CANONICAL emails
 * (case, gmail dots and +tags ignored), so "John.Doe+x@gmail.com" and "johndoe@gmail.com"
 * are the same person and can only ever have one Codaq account.
 */
export async function emailOwners(email: string, exceptSub?: string): Promise<{ sub: string; status: string }[]> {
  const res = await ddb.send(
    new QueryCommand({
      TableName: env.tableName,
      IndexName: "GSI1",
      KeyConditionExpression: "GSI1PK = :pk",
      ExpressionAttributeValues: { ":pk": `EMAIL#${canonicalEmail(email)}` },
      Limit: 5,
    }),
  );
  const out: { sub: string; status: string }[] = [];
  for (const i of res.Items ?? []) {
    const sub = String(i.sub ?? "");
    if (!sub || sub === exceptSub || i.SK !== "PROFILE") continue;
    const p = await getProfile(sub);
    if (p) out.push({ sub, status: p.status });
  }
  return out;
}

/** The account (other than exceptSub) that still uses this email, ignoring closed accounts. */
export async function existingOwner(email: string, exceptSub?: string): Promise<string | null> {
  return (await emailOwners(email, exceptSub)).find((o) => o.status !== "PENDING_DELETION")?.sub ?? null;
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
  if (email) {
    const owners = await emailOwners(email);
    if (owners.some((o) => o.status !== "PENDING_DELETION")) throw new Error(DUPLICATE_ACCOUNT_MESSAGE);
    // A recently closed account: only a self sign-up that saw the warning and chose to continue.
    if (owners.length && !(event.triggerSource === "PreSignUp_SignUp" && event.request.clientMetadata?.replaceDeleted === "1")) {
      throw new Error("An account with this email was closed recently. Contact support to restore it.");
    }
  }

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

  const pending = (await ddb.send(new GetCommand({ TableName: env.tableName, Key: { PK: `PENDING#${canonicalEmail(email)}`, SK: "SIGNUP" }, ConsistentRead: true }))).Item;
  // Only this exact address's own reservation counts (never another variant's).
  const mine = pending && String(pending.email ?? "") === email.toLowerCase() ? pending : undefined;

  const owners = await emailOwners(email, sub);
  const live = owners.find((o) => o.status !== "PENDING_DELETION");
  if (live) await rejectDuplicate(live.sub);
  const closed = owners.filter((o) => o.status === "PENDING_DELETION");
  if (closed.length) {
    // The person chose to start over: the closed account is wiped for good, starting now.
    if (!mine?.replacesDeleted) await rejectDuplicate(closed[0]!.sub);
    for (const c of closed) await supersedeDeletedAccount(c.sub, sub);
  }

  const { created, credited } = await createProfileWithSignupCredit({ sub, email, name: attrs.name, signupIp: mine?.ip as string | undefined, termsVersion: mine?.termsVersion as string | undefined, termsAcceptedAt: mine?.termsAcceptedAt as string | undefined });
  // Not created and no profile of our own: the atomic email-owner record belongs to someone else.
  if (!created && !(await getProfile(sub))) await rejectDuplicate("email-owner-record");
  // The sign-up hold on this email has done its job once the account exists.
  if (mine) await ddb.send(new DeleteCommand({ TableName: env.tableName, Key: { PK: `PENDING#${canonicalEmail(email)}`, SK: "SIGNUP" }, ConditionExpression: "email = :e", ExpressionAttributeValues: { ":e": email.toLowerCase() } })).catch(() => undefined);
  if (created && mine?.referralCode) {
    // Never let a referral problem stop the sign-up.
    await recordReferral({ refereeSub: sub, refereeEmail: email, code: mine.referralCode, signupIp: mine.ip as string | undefined, credited }).catch((e) => console.error("referral not recorded", e));
  }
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
  // Password-reset emails per account per hour (stops reset-email flooding of someone's inbox).
  if (event.triggerSource === "CustomMessage_ForgotPassword") {
    const sub = String(event.request.userAttributes?.sub ?? event.userName);
    const n = await quick(hit("RESET_EMAIL", sub, HOUR), 0);
    const limit = (await quick(securityPolicy(), null))?.login.resetEmailsPerHour ?? Number.POSITIVE_INFINITY;
    // Recorded, not refused: a refusal here would let anyone block someone's password reset, and
    // its distinct error would reveal that the email has an account. Cognito limits reset
    // requests per user itself.
    if (n === limit + 1) void signal({ kind: "password_reset_burst", sub, note: `${n} reset emails/h`, recordOnly: true }).catch(() => undefined);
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

/** Sign-in bookkeeping must never slow or fail a sign-in: each step gets 800 ms, then gives up. */
const quick = <T>(p: Promise<T>, fallback: T): Promise<T> => Promise.race([p.catch(() => fallback), new Promise<T>((r) => setTimeout(() => r(fallback), 800))]);
/** The platform-wide counters are sampled (1 in SAMPLE sign-ins, counted SAMPLE times) so they
 *  don't become one hot DynamoDB item during credential stuffing. */
const SAMPLE = 10;

/**
 * Cognito Pre Authentication: observes, never blocks. It runs before Cognito checks the password,
 * so refusing here would let anyone who knows an email lock that account out, and a distinct error
 * would reveal which emails have accounts. Password guessing is stopped by Cognito's own lockout
 * (and threat protection, stage flag cognitoThreatProtection); here we record per-account failure
 * bursts as a risk signal and alert staff on platform-wide credential stuffing.
 */
export async function preAuthentication(event: PreAuthenticationTriggerEvent): Promise<PreAuthenticationTriggerEvent> {
  const sub = String(event.request.userAttributes?.sub ?? event.userName);
  const sampled = Math.random() < 1 / SAMPLE;
  const [policy, attempts, okCount, all, ok] = await Promise.all([
    quick(securityPolicy(), null),
    quick(hit("LOGIN_ATTEMPT", sub, HOUR), 0),
    quick(hit("LOGIN_OK", sub, HOUR, 0), 0),
    sampled ? quick(hit("LOGIN_ALL", "all", 10 * MINUTE, SAMPLE), 0) : Promise.resolve(0),
    sampled ? quick(hit("LOGIN_OK_ALL", "all", 10 * MINUTE, 0), 0) : Promise.resolve(0),
  ]);
  if (!policy) return event;
  const failures = attempts - okCount;
  if (failures === policy.login.attemptsPerAccountPerHour + 1) void quick(signal({ kind: "login_failures", sub, note: `${failures} failed sign-ins/h`, recordOnly: true }), undefined);
  // >= with alert dedup: two sampled counters never land exactly on the threshold.
  if (sampled && all - ok >= policy.login.globalFailuresPer10Min) {
    void quick(securityAlert({ kind: "credential_stuffing", severity: "high", subject: "platform", summary: `About ${all - ok} failed sign-ins across Codaq in 10 minutes: possible credential stuffing. Consider Cognito threat protection (infra flag cognitoThreatProtection) and check WAF metrics.` }), undefined);
  }
  return event;
}

/** Cognito Post Authentication: counts successful sign-ins (see preAuthentication). */
export async function postAuthentication(event: PostAuthenticationTriggerEvent): Promise<PostAuthenticationTriggerEvent> {
  const sub = String(event.request.userAttributes?.sub ?? event.userName);
  await Promise.all([quick(hit("LOGIN_OK", sub, HOUR), 0), Math.random() < 1 / SAMPLE ? quick(hit("LOGIN_OK_ALL", "all", 10 * MINUTE, SAMPLE), 0) : 0]);
  return event;
}

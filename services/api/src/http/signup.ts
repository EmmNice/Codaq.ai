import {
  AdminGetUserCommand,
  CognitoIdentityProviderClient,
  ResendConfirmationCodeCommand,
  SignUpCommand,
} from "@aws-sdk/client-cognito-identity-provider";
import { DeleteCommand, GetCommand, PutCommand, QueryCommand } from "@aws-sdk/lib-dynamodb";
import { automationClient, canonicalEmail, normalizeReferralCode, decideSignup, farmedEmailPattern, ipAllowed, isDisposableEmail, subnetOf, type SecurityPolicy } from "@codaq/core";
import { requireFeature } from "../lib/platform-config.js";
import type { APIGatewayProxyEventV2 } from "aws-lambda";
import { z } from "zod";
import { fraudAlert } from "../lib/audit.js";
import { ddb, isConditionalFailure, ttlIn } from "../lib/db.js";
import { env } from "../lib/env.js";
import { clientIp, handler, HttpError, json, parseBody } from "../lib/http.js";
import { hit, HOUR, MINUTE } from "../lib/rate.js";
import { appSecret, signSignup } from "../lib/secrets.js";
import { isIpBlocked } from "../lib/waf.js";
import { issueChallenge, redeemChallenge } from "../lib/challenge.js";
import { verifyTurnstile } from "../lib/turnstile.js";
import { bumpRisk, evaluate, netSubject, securityPolicy, signal } from "../lib/security.js";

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
  /** Solved proof-of-work challenge, when the previous attempt answered 428 CHALLENGE_REQUIRED. */
  challenge: z.object({ token: z.string().max(300), nonce: z.string().max(16) }).optional(),
  /** Hidden form field real people never see (bots fill every field). */
  website: z.string().max(200).optional(),
  /** Cloudflare Turnstile token, when the previous answer asked for a CAPTCHA. */
  captchaToken: z.string().max(2048).optional(),
  /** Referral code from a shared link (?ref=). Checked when the account is created. */
  ref: z.string().max(32).optional(),
});

export interface GateInput {
  policy: SecurityPolicy;
  ip: string;
  ipAttempts: number;
  netAttempts: number;
  globalAttempts10m: number;
  honeypot: boolean;
  automation: boolean;
  farmed: boolean;
  riskOutcome: string;
}

/**
 * Sign-up gate (pure). Never blocks a person outright for being on a busy network: it asks for a
 * proof-of-work challenge (a second or two on a phone) when something looks automated or many
 * sign-ups come from one place, and makes it harder as evidence adds up. Only a hard per-IP limit
 * (default 30 attempts an hour) makes a network wait.
 */
export function signupGate(g: GateInput): { hardLimit: boolean; challengeBits: number | null; reasons: string[]; captcha: boolean } {
  const s = g.policy.signup;
  const allow = ipAllowed(g.ip, g.policy.allowlist.ips);
  // Many real people share one IPv4 address (mobile carriers' CGNAT): above the limit they get the
  // hardest challenge plus the CAPTCHA (when configured) instead of a wall; only far above it (3x)
  // does the network have to wait.
  if (!allow && g.ipAttempts > 3 * s.ipHardLimitPerHour) return { hardLimit: true, challengeBits: null, reasons: ["ip_hard_limit"], captcha: false };
  if (!allow && g.ipAttempts > s.ipHardLimitPerHour) return { hardLimit: false, challengeBits: s.challengeMaxBits, reasons: ["ip_hard_limit_challenge"], captcha: s.captcha !== "off" };
  const reasons: string[] = [];
  if (s.challengeAll) reasons.push("challenge_all");
  if (!allow) {
    if (g.ipAttempts > s.ipAttemptsPerHour) reasons.push("ip_velocity");
    if (g.netAttempts > s.subnetAttemptsPerHour) reasons.push("subnet_velocity");
    if (g.riskOutcome === "challenge" || g.riskOutcome === "throttle" || g.riskOutcome === "block_action" || g.riskOutcome === "restrict") reasons.push("risk");
  }
  if (g.globalAttempts10m > s.globalBurstPer10Min) reasons.push("global_burst");
  if (g.honeypot) reasons.push("honeypot", "honeypot"); // counts double for difficulty
  if (g.automation) reasons.push("automation_client");
  if (g.farmed) reasons.push("email_pattern");
  const always = s.captcha === "always";
  if (!reasons.length) return always ? { hardLimit: false, challengeBits: s.challengeBits, reasons: ["captcha_always"], captcha: true } : { hardLimit: false, challengeBits: null, reasons, captcha: false };
  const bits = Math.min(s.challengeMaxBits, s.challengeBits + 2 * (reasons.length - 1));
  const distinct = [...new Set(reasons)];
  // A CAPTCHA only when it clearly looks automated: proof-of-work alone is enough for busy networks.
  const highRisk = g.honeypot || reasons.includes("risk") || distinct.length >= 3;
  return { hardLimit: false, challengeBits: bits, reasons: distinct, captcha: always || (s.captcha === "high_risk" && highRisk) };
}

/** Recent sign-up local parts from one network (for the account-farming pattern), last 24 h. */
async function recentLocalParts(net: string): Promise<string[]> {
  const i = (await ddb.send(new GetCommand({ TableName: env.tableName, Key: { PK: `SIGNUPNET#${net}`, SK: "RECENT" } }))).Item;
  return Array.isArray(i?.locals) ? (i!.locals as string[]) : [];
}
async function rememberLocalPart(net: string, prev: string[], local: string) {
  await ddb
    .send(new PutCommand({ TableName: env.tableName, Item: { PK: `SIGNUPNET#${net}`, SK: "RECENT", locals: [local, ...prev.filter((x) => x !== local)].slice(0, 30), ttl: ttlIn(86400) } }))
    .catch(() => undefined);
}

/** How long an unverified sign-up holds its email before another variant may take it over. */
const PENDING_HOLD_SECONDS = 24 * 3600;

/**
 * Atomically reserves the canonical email for this exact address before Cognito creates the
 * user. Two variants of one inbox ("john.doe@" / "johndoe+x@gmail.com") or two simultaneous
 * requests can therefore never both create an account. Re-sending for the same address is fine.
 */
async function reservePending(email: string, ip: string, replacesDeleted = false, termsVersion?: string, referralCode?: string | null): Promise<boolean> {
  const now = Math.floor(Date.now() / 1000);
  try {
    await ddb.send(
      new PutCommand({
        TableName: env.tableName,
        Item: { PK: `PENDING#${canonicalEmail(email)}`, SK: "SIGNUP", email: email.toLowerCase(), ip, createdAtEpoch: now, ttl: ttlIn(7 * 86400), ...(replacesDeleted ? { replacesDeleted: true } : {}), ...(termsVersion ? { termsVersion, termsAcceptedAt: new Date().toISOString() } : {}), ...(referralCode ? { referralCode } : {}) },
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
  const { email, password, name, replaceDeleted, termsVersion, challenge, website, captchaToken, ref } = parseBody(event, Body);
  await requireFeature("signups");
  const ip = clientIp(event);
  const net = subnetOf(ip);
  const ua = event.headers?.["user-agent"];

  // Every attempt counts (not just successful ones): attempts are what automation produces.
  const [policy, ipBlocked, owners, ipAttempts, netAttempts, globalAttempts10m, locals] = await Promise.all([
    securityPolicy(),
    isIpBlocked(ip), // staff blocks only (Console → Security); nothing blocks IPs automatically
    emailOwners(email),
    // One sign-up = one attempt: the retry that carries a solved challenge isn't counted again.
    // IPv6 is counted per /64 (one customer's whole allocation), so rotating addresses doesn't help.
    hit("SIGNUP_ATTEMPT_IP", ip.includes(":") ? net : ip, HOUR, challenge ? 0 : 1),
    hit("SIGNUP_ATTEMPT_NET", net, HOUR, challenge ? 0 : 1),
    hit("SIGNUP_ATTEMPT_ALL", "all", 10 * MINUTE),
    recentLocalParts(net),
  ]);

  const closed = owners.filter((o) => o.status === "PENDING_DELETION");
  // Rate limits moved to signupGate below; decideSignup keeps the disposable / duplicate / staff-block rules.
  const decision = decideSignup({ email, signupsFromIpLastHour: 0, ipBlocked, canonicalEmailExists: owners.length > closed.length });
  if (!decision.allow) {
    if (decision.reason === "DISPOSABLE_EMAIL") {
      void signal({ kind: "disposable_email", ip, note: email.split("@")[1], action: "signup" });
      throw new HttpError(400, "DISPOSABLE_EMAIL", "Please use a permanent email address.");
    }
    if (decision.reason === "DUPLICATE_EMAIL") {
      throw new HttpError(409, "EMAIL_EXISTS", "An account with this email already exists. Try logging in.");
    }
    throw new HttpError(403, "SIGNUP_BLOCKED", "Sign-ups from your network are temporarily blocked. Contact support if you need help.");
  }

  const local = email.split("@")[0]!.toLowerCase();
  const trustedDomain = policy.allowlist.emailDomains.includes(email.split("@")[1]!.toLowerCase());
  const farmed = farmedEmailPattern(local, locals);
  const risk = await evaluate({ action: "signup", ip });
  const gate = signupGate({
    policy,
    ip,
    ipAttempts,
    netAttempts,
    globalAttempts10m,
    honeypot: Boolean(website?.trim()),
    automation: automationClient(ua),
    farmed,
    riskOutcome: trustedDomain ? "allow" : risk.outcome,
  });

  // Signals (each once per window, so a busy office doesn't snowball its own score).
  if (ipAttempts === policy.signup.ipAttemptsPerHour + 1) void signal({ kind: "signup_ip_velocity", ip, note: `${ipAttempts} attempts/h`, action: "signup" });
  if (netAttempts === policy.signup.subnetAttemptsPerHour + 1) void bumpRisk(netSubject(ip), "signup_subnet_velocity", policy).catch(() => undefined);
  if (globalAttempts10m === policy.signup.globalBurstPer10Min + 1) void signal({ kind: "signup_global_burst", ip, note: `${globalAttempts10m} sign-up attempts in 10 min`, action: "signup", recordOnly: true });
  if (website?.trim()) void signal({ kind: "signup_honeypot", ip, action: "signup" });
  if (farmed) void signal({ kind: "signup_email_pattern", ip, note: local.slice(0, 40), action: "signup" });

  // A request carrying a challenge wasn't counted above (it's the retry of a counted one). If
  // that challenge isn't redeemed successfully below, it counts after all: sending a made-up
  // challenge must not be a way to skip the count.
  let redeemed = false;
  const countLate = () =>
    challenge && !redeemed
      ? Promise.all([hit("SIGNUP_ATTEMPT_IP", ip.includes(":") ? net : ip, HOUR), hit("SIGNUP_ATTEMPT_NET", net, HOUR)]).catch(() => undefined)
      : undefined;
  if (gate.hardLimit) {
    await countLate();
    await fraudAlert({ kind: "SIGNUP_IP_RATE", ip, details: { email, ipAttempts } }).catch(() => undefined);
    throw new HttpError(429, "TOO_MANY_SIGNUPS", "Too many sign-up attempts from your network in the last hour. Please try again a little later.");
  }
  if (gate.challengeBits !== null) {
    const keys = gate.captcha ? await appSecret() : null;
    const captcha = keys?.turnstileSiteKey && keys.turnstileSecretKey ? { provider: "turnstile" as const, siteKey: keys.turnstileSiteKey } : null;
    const ask = async (message: string) => new HttpError(428, "CHALLENGE_REQUIRED", message, { challenge: await issueChallenge(gate.challengeBits!, policy.signup.challengeTtlSeconds), ...(captcha ? { captcha } : {}) });
    if (!challenge || (captcha && !captchaToken)) {
      await countLate();
      throw await ask("Confirming you're not a robot…");
    }
    // CAPTCHA first (cheap to check, and the proof-of-work stays unspent if it fails). An outage
    // at Cloudflare never blocks a sign-up: the proof-of-work still has to be valid.
    if (captcha) {
      const v = await verifyTurnstile(captchaToken!, keys!.turnstileSecretKey!, ip);
      if (v === "invalid") {
        await countLate();
        void signal({ kind: "signup_challenge_failed", ip, note: "captcha", action: "signup" });
        throw await ask("That check didn't work. Please try again.");
      }
    }
    const result = await redeemChallenge(challenge.token, challenge.nonce, gate.challengeBits);
    redeemed = result === "ok";
    if (result !== "ok") {
      await countLate();
      if (result === "invalid" || result === "unsolved" || result === "reused") void signal({ kind: "signup_challenge_failed", ip, note: result, action: "signup" });
      throw await ask(result === "expired" ? "That check expired. Trying again…" : "Confirming you're not a robot…");
    }
  }
  if (gate.challengeBits === null) await countLate();
  void rememberLocalPart(net, locals, local);

  // The email belongs to an account closed in the last 14 days: say so before anything happens.
  if (closed.length && !replaceDeleted) {
    throw new HttpError(409, "RECENTLY_DELETED", "An account with this email was closed recently. It can still be restored by support until it is permanently deleted.", {
      purgeAfter: closed.map((c) => c.purgeAfter).filter(Boolean).sort()[0],
    });
  }

  if (!(await reservePending(email, ip, Boolean(closed.length && replaceDeleted), termsVersion, normalizeReferralCode(ref)))) {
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
    if (gate.reasons.length) console.log(JSON.stringify({ SECURITY_EVENT: "signup_challenged", ip, reasons: gate.reasons, bits: gate.challengeBits }));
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
    // Cognito threat protection: the password is in a known breach.
    if (/compromised|breach|leaked/i.test((err as Error).message ?? "")) {
      throw new HttpError(400, "PASSWORD_COMPROMISED", "That password has appeared in a data breach elsewhere, so it can't be used. Please choose a different one.");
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

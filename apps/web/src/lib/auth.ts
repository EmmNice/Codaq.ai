"use client";

import {
  AuthenticationDetails,
  CognitoUser,
  CognitoUserPool,
  CognitoUserSession,
} from "amazon-cognito-identity-js";
import { getConfig } from "./config";

/**
 * Cognito auth (SRP — the password never leaves the browser in plain form).
 * Sign-up goes through POST /auth/signup so FraudShield can check it first.
 */

let pool: CognitoUserPool | null = null;
async function userPool() {
  if (pool) return pool;
  const c = await getConfig();
  pool = new CognitoUserPool({ UserPoolId: c.userPoolId, ClientId: c.userPoolClientId });
  return pool;
}

const user = async (email: string) => new CognitoUser({ Username: email.trim().toLowerCase(), Pool: await userPool() });

export class AuthError extends Error {
  constructor(
    public code: string,
    message: string,
  ) {
    super(message);
  }
}

function friendly(err: unknown): AuthError {
  const e = err as { code?: string; name?: string; message?: string };
  const code = e.code ?? e.name ?? "UNKNOWN";
  const map: Record<string, string> = {
    NotAuthorizedException: "Incorrect email or password.",
    UserNotFoundException: "Incorrect email or password.",
    UserNotConfirmedException: "Please verify your email first.",
    CodeMismatchException: "That code isn't right. Check your email and try again.",
    ExpiredCodeException: "That code has expired. Request a new one.",
    LimitExceededException: "Too many attempts. Please wait a few minutes.",
    TooManyRequestsException: "Too many attempts. Please wait a few minutes.",
    InvalidPasswordException: "Password needs 10+ characters with upper and lower case letters and a number.",
  };
  let message = map[code] ?? e.message ?? "Something went wrong.";
  // Cognito threat protection: a leaked password at sign-up / password change, or a sign-in it
  // considers unsafe. Say so plainly instead of "incorrect password".
  if (/compromised|found in a (data )?breach|leaked/i.test(e.message ?? "")) {
    message = "That password has appeared in a data breach elsewhere, so it can't be used. Please choose a different one.";
  } else if (code === "NotAuthorizedException" && /security reasons/i.test(e.message ?? "")) {
    message = "We couldn't sign you in from this device for security reasons. Reset your password with \"Forgot password?\", or contact support.";
  }
  if (code === "NotAuthorizedException" && /disabled/i.test(e.message ?? "")) {
    message = "This account has been suspended. Contact support@getcodaq.com.";
  }
  return new AuthError(code, message);
}

export type SignInResult = { status: "SIGNED_IN" } | { status: "MFA_REQUIRED"; submit: (code: string) => Promise<void> };

export async function signIn(email: string, password: string): Promise<SignInResult> {
  const u = await user(email);
  return new Promise((resolve, reject) => {
    u.authenticateUser(new AuthenticationDetails({ Username: email.trim().toLowerCase(), Password: password }), {
      onSuccess: () => resolve({ status: "SIGNED_IN" }),
      onFailure: (e) => reject(friendly(e)),
      totpRequired: () =>
        resolve({
          status: "MFA_REQUIRED",
          submit: (code: string) =>
            new Promise<void>((res, rej) =>
              u.sendMFACode(code, { onSuccess: () => res(), onFailure: (e) => rej(friendly(e)) }, "SOFTWARE_TOKEN_MFA"),
            ),
        }),
    });
  });
}

export async function confirmSignUp(email: string, code: string) {
  const u = await user(email);
  await new Promise<void>((resolve, reject) =>
    u.confirmRegistration(code.trim(), true, (err) => (err ? reject(friendly(err)) : resolve())),
  );
}

export async function resendCode(email: string) {
  const u = await user(email);
  await new Promise<void>((resolve, reject) => u.resendConfirmationCode((err) => (err ? reject(friendly(err)) : resolve())));
}

export async function forgotPassword(email: string) {
  const u = await user(email);
  await new Promise<void>((resolve, reject) =>
    u.forgotPassword({ onSuccess: () => resolve(), onFailure: (e) => reject(friendly(e)), inputVerificationCode: () => resolve() }),
  );
}

export async function confirmNewPassword(email: string, code: string, password: string) {
  const u = await user(email);
  await new Promise<void>((resolve, reject) =>
    u.confirmPassword(code.trim(), password, { onSuccess: () => resolve(), onFailure: (e) => reject(friendly(e)) }),
  );
}

/** Returns a valid (auto-refreshed) session or null. */
export async function currentSession(): Promise<CognitoUserSession | null> {
  const u = (await userPool()).getCurrentUser();
  if (!u) return null;
  return new Promise((resolve) => {
    u.getSession((err: Error | null, session: CognitoUserSession | null) => {
      resolve(err || !session?.isValid() ? null : session);
    });
  });
}

export async function idToken(): Promise<string | null> {
  return (await currentSession())?.getIdToken().getJwtToken() ?? null;
}

export async function signOut() {
  const u = (await userPool()).getCurrentUser();
  if (!u) return;
  await new Promise<void>((resolve) => u.globalSignOut({ onSuccess: () => resolve(), onFailure: () => resolve() }));
  u.signOut();
}

/** TOTP MFA enrolment (authenticator app). */
export async function startTotpSetup(): Promise<{ secret: string; associate: (code: string) => Promise<void> }> {
  const u = (await userPool()).getCurrentUser();
  const session = await currentSession();
  if (!u || !session) throw new AuthError("NO_SESSION", "Please log in again.");
  u.setSignInUserSession(session);
  return new Promise((resolve, reject) => {
    u.associateSoftwareToken({
      associateSecretCode: (secret) =>
        resolve({
          secret,
          associate: (code) =>
            new Promise<void>((res, rej) =>
              u.verifySoftwareToken(code, "Codaq", {
                onSuccess: () =>
                  u.setUserMfaPreference(null, { PreferredMfa: true, Enabled: true }, (err) => (err ? rej(friendly(err)) : res())),
                onFailure: (e) => rej(friendly(e)),
              }),
            ),
        }),
      onFailure: (e) => reject(friendly(e)),
    });
  });
}

/** The signed-in Cognito user with its session attached (needed for account calls). */
async function sessionUser(): Promise<CognitoUser> {
  const u = (await userPool()).getCurrentUser();
  const session = await currentSession();
  if (!u || !session) throw new AuthError("NO_SESSION", "Please log in again.");
  u.setSignInUserSession(session);
  return u;
}

export async function changePassword(oldPassword: string, newPassword: string) {
  const u = await sessionUser();
  await new Promise<void>((resolve, reject) => u.changePassword(oldPassword, newPassword, (err) => (err ? reject(friendly(err)) : resolve())));
}

/** Whether an authenticator app (TOTP) is turned on for this account. */
export async function totpEnabled(): Promise<boolean> {
  const u = await sessionUser();
  return new Promise((resolve, reject) =>
    u.getUserData(
      (err, data) => {
        if (err) return reject(friendly(err));
        resolve(Boolean(data?.UserMFASettingList?.includes("SOFTWARE_TOKEN_MFA")));
      },
      { bypassCache: true },
    ),
  );
}

export async function disableTotp() {
  const u = await sessionUser();
  await new Promise<void>((resolve, reject) =>
    u.setUserMfaPreference(null, { PreferredMfa: false, Enabled: false }, (err) => (err ? reject(friendly(err)) : resolve())),
  );
}

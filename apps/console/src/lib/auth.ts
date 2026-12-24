"use client";

import {
  AuthenticationDetails,
  CognitoUser,
  CognitoUserPool,
  type CognitoUserSession,
  type IAuthenticationCallback,
} from "amazon-cognito-identity-js";
import { getConfig } from "./config";

/**
 * Staff sign-in against the STAFF user pool (separate from customers).
 * First sign-in walks through: temporary password → new password → authenticator setup.
 * Every later sign-in requires an authenticator code (MFA is mandatory for staff).
 */

export type SignInStep =
  | { kind: "DONE" }
  | { kind: "NEW_PASSWORD"; submit: (newPassword: string) => Promise<SignInStep> }
  | { kind: "MFA_SETUP"; secret: string; email: string; submit: (code: string) => Promise<SignInStep> }
  | { kind: "MFA_CODE"; submit: (code: string) => Promise<SignInStep> };

let pool: CognitoUserPool | null = null;
async function staffPool() {
  if (pool) return pool;
  const c = await getConfig();
  // Tokens live only in this tab (sessionStorage): closing it ends the session, and other tabs or
  // pages on the domain can't read them later.
  pool = new CognitoUserPool({ UserPoolId: c.staffPoolId, ClientId: c.staffClientId, Storage: window.sessionStorage });
  return pool;
}

function message(err: unknown): Error {
  const e = err as { code?: string; name?: string; message?: string };
  const code = e.code ?? e.name;
  if (code === "NotAuthorizedException") return new Error(/disabled/i.test(e.message ?? "") ? "This staff account is disabled." : "Incorrect email or password.");
  if (code === "CodeMismatchException" || code === "EnableSoftwareTokenMFAException") return new Error("That code isn't valid. Try the latest code from your app.");
  if (code === "InvalidPasswordException") return new Error("Password needs 14+ characters with upper and lower case, a number and a symbol.");
  if (code === "LimitExceededException" || code === "TooManyRequestsException") return new Error("Too many attempts. Wait a few minutes.");
  return new Error(e.message ?? "Sign-in failed.");
}

function callbacks(user: CognitoUser, email: string, resolve: (s: SignInStep) => void, reject: (e: Error) => void): IAuthenticationCallback {
  const next = (fn: (cb: IAuthenticationCallback) => void) =>
    new Promise<SignInStep>((res, rej) => fn(callbacks(user, email, res, rej)));
  return {
    onSuccess: () => resolve({ kind: "DONE" }),
    onFailure: (e) => reject(message(e)),
    newPasswordRequired: () =>
      resolve({
        kind: "NEW_PASSWORD",
        submit: (newPassword) => next((cb) => user.completeNewPasswordChallenge(newPassword, {}, cb)),
      }),
    mfaSetup: () =>
      user.associateSoftwareToken({
        associateSecretCode: (secret) =>
          resolve({
            kind: "MFA_SETUP",
            secret,
            email,
            submit: (code) =>
              new Promise<SignInStep>((res, rej) =>
                user.verifySoftwareToken(code, "Codaq Console", {
                  onSuccess: () => res({ kind: "DONE" }),
                  onFailure: (e) => rej(message(e)),
                }),
              ),
          }),
        onFailure: (e) => reject(message(e)),
      }),
    totpRequired: () =>
      resolve({
        kind: "MFA_CODE",
        submit: (code) => next((cb) => user.sendMFACode(code, cb, "SOFTWARE_TOKEN_MFA")),
      }),
  };
}

/** Cognito's raw errors in plain words ("User does not exist." confused staff who used another console). */
export function signInError(e: unknown): Error {
  const code = (e as { code?: string; name?: string })?.code ?? (e as { name?: string })?.name ?? "";
  const msg = (e as Error)?.message ?? "";
  if (code === "UserNotFoundException" || /does not exist/i.test(msg)) return new Error("No staff account with that email on this console. Check the address, and that this is the right console (dev and production have separate staff accounts).");
  if (code === "NotAuthorizedException" && /attempts exceeded/i.test(msg)) return new Error("Too many attempts. Wait 15 minutes, then try again.");
  if (code === "NotAuthorizedException" && /expired/i.test(msg)) return new Error("Your temporary password has expired. Ask a super admin to resend your invitation.");
  if (code === "NotAuthorizedException") return new Error("Email or password is incorrect.");
  if (code === "CodeMismatchException" || code === "EnableSoftwareTokenMFAException") return new Error("That code didn't match. Use the newest 6-digit code from your authenticator app.");
  if (code === "ExpiredCodeException" || /session is expired|Invalid session/i.test(msg)) return new Error("This sign-in took too long. Start again with your email and password.");
  return e instanceof Error ? e : new Error(String(msg || "Sign-in failed. Try again."));
}

export async function signIn(email: string, password: string): Promise<SignInStep> {
  const normalized = email.trim().toLowerCase();
  const user = new CognitoUser({ Username: normalized, Pool: await staffPool(), Storage: window.sessionStorage });
  return new Promise((resolve, reject) =>
    user.authenticateUser(new AuthenticationDetails({ Username: normalized, Password: password }), callbacks(user, normalized, resolve, reject)),
  );
}

export async function session(): Promise<CognitoUserSession | null> {
  const user = (await staffPool()).getCurrentUser();
  if (!user) return null;
  return new Promise((resolve) => user.getSession((err: Error | null, s: CognitoUserSession | null) => resolve(err || !s?.isValid() ? null : s)));
}

export async function idToken(): Promise<string | null> {
  return (await session())?.getIdToken().getJwtToken() ?? null;
}

/** When the console was last used in this tab (idle timeout). Shared with components/staff-session.tsx. */
export const LAST_ACTIVE_KEY = "codaq-console-last-active";
/** A fresh sign-in starts the idle clock again (an old stamp signed people straight back out). */
export const markSignedIn = () => window.sessionStorage.setItem(LAST_ACTIVE_KEY, String(Date.now()));

export async function signOut() {
  window.sessionStorage.removeItem(LAST_ACTIVE_KEY);
  const user = (await staffPool()).getCurrentUser();
  if (!user) return;
  await new Promise<void>((resolve) => user.globalSignOut({ onSuccess: () => resolve(), onFailure: () => resolve() }));
  user.signOut();
}

import { AuthenticationDetails, CognitoUser, CognitoUserPool, type CognitoUserSession } from "amazon-cognito-identity-js";
import { config } from "./config";
import { getAppConfig } from "./app-config";
import { isNetworkError, userMessage } from "./errors";
import { hydrate, secureStorage } from "./secure-storage";

/**
 * Cognito auth, same flows as apps/web/src/lib/auth.ts: SRP sign-in (password never sent in
 * plain form), optional TOTP, email code confirmation. Sign-up itself goes through
 * POST /auth/signup (FraudShield) — see api.ts. The API and WebSocket expect the ID token.
 */

let pool: CognitoUserPool | null = null;
async function userPool() {
  await hydrate();
  pool ??= new CognitoUserPool({ UserPoolId: config.userPoolId, ClientId: config.userPoolClientId, Storage: secureStorage });
  return pool;
}

const normalize = (email: string) => email.trim().toLowerCase();
const user = async (email: string) => new CognitoUser({ Username: normalize(email), Pool: await userPool(), Storage: secureStorage });

export class AuthError extends Error {
  constructor(
    public code: string,
    message: string,
  ) {
    super(message);
  }
}

function friendly(err: unknown): AuthError {
  const e = (err ?? {}) as { code?: string; name?: string; message?: string };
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
    UsernameExistsException: "An account with this email already exists.",
    InvalidParameterException: "Check the details you entered and try again.",
    PasswordResetRequiredException: "You need to reset your password. Use \"Forgot password?\" to choose a new one.",
    UserLambdaValidationException: "We couldn't complete that right now. Please try again in a moment.",
    CodeDeliveryFailureException: "We couldn't send the code. Check the email address and try again.",
    NO_SESSION: "Please log in again.",
  };
  let message = userMessage(err, map);
  // Cognito threat protection: a leaked password at sign-up / password change, or a sign-in it
  // considers unsafe. Say so plainly instead of "incorrect password".
  if (/compromised|found in a (data )?breach|leaked/i.test(e.message ?? "")) {
    message = "That password has appeared in a data breach elsewhere, so it can't be used. Please choose a different one.";
  } else if (code === "NotAuthorizedException" && /security reasons/i.test(e.message ?? "")) {
    message = "We couldn't sign you in from this device for security reasons. Reset your password with \"Forgot password?\", or contact support.";
  }
  if (code === "NotAuthorizedException" && /disabled/i.test(e.message ?? "")) {
    message = `This account has been suspended. Contact ${getAppConfig().supportEmail}.`;
  }
  return new AuthError(code, message);
}

export type SignInResult = { status: "SIGNED_IN" } | { status: "MFA_REQUIRED"; submit: (code: string) => Promise<void> };

export async function signIn(email: string, password: string): Promise<SignInResult> {
  const u = await user(email);
  return new Promise((resolve, reject) => {
    u.authenticateUser(new AuthenticationDetails({ Username: normalize(email), Password: password }), {
      onSuccess: () => resolve({ status: "SIGNED_IN" }),
      onFailure: (e) => reject(friendly(e)),
      totpRequired: () =>
        resolve({
          status: "MFA_REQUIRED",
          submit: (code: string) =>
            new Promise<void>((res, rej) =>
              u.sendMFACode(code.trim(), { onSuccess: () => res(), onFailure: (e) => rej(friendly(e)) }, "SOFTWARE_TOKEN_MFA"),
            ),
        }),
    });
  });
}

export async function confirmSignUp(email: string, code: string) {
  const u = await user(email);
  await new Promise<void>((resolve, reject) => u.confirmRegistration(code.trim(), true, (err) => (err ? reject(friendly(err)) : resolve())));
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

/** A valid (auto-refreshed) session, or null when signed out or the refresh token expired. */
export async function currentSession(): Promise<CognitoUserSession | null> {
  const u = (await userPool()).getCurrentUser();
  if (!u) return null;
  return new Promise((resolve) => {
    u.getSession((err: Error | null, session: CognitoUserSession | null) => resolve(err || !session?.isValid() ? null : session));
  });
}

/**
 * Like currentSession, but tells "signed out" apart from "signed in, can't refresh right now".
 * The ID token lasts an hour; opening the app offline after that must not look like a sign-out
 * (the refresh token is still stored and works once the phone is back online).
 */
export async function sessionState(): Promise<"valid" | "none" | "offline"> {
  const u = (await userPool()).getCurrentUser();
  if (!u) return "none";
  return new Promise((resolve) => {
    u.getSession((err: Error | null, session: CognitoUserSession | null) => {
      if (!err && session?.isValid()) return resolve("valid");
      resolve(err && isNetworkError(err) ? "offline" : "none");
    });
  });
}

export async function idToken(): Promise<string | null> {
  return (await currentSession())?.getIdToken().getJwtToken() ?? null;
}

export async function signOut() {
  const u = (await userPool()).getCurrentUser();
  if (!u) return;
  const session = await currentSession();
  if (session) {
    u.setSignInUserSession(session);
    await new Promise<void>((resolve) => u.globalSignOut({ onSuccess: () => resolve(), onFailure: () => resolve() }));
  }
  u.signOut();
}

/** Same as the web's changePassword (Settings → Security → Password). */
export async function changePassword(oldPassword: string, newPassword: string) {
  const u = (await userPool()).getCurrentUser();
  const session = await currentSession();
  if (!u || !session) throw new AuthError("NO_SESSION", "Please log in again.");
  u.setSignInUserSession(session);
  await new Promise<void>((resolve, reject) => u.changePassword(oldPassword, newPassword, (err) => (err ? reject(friendly(err)) : resolve())));
}

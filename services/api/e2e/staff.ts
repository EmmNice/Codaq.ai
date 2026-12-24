/**
 * Test helper: creates a staff account in the STAFF pool and signs it in, completing the
 * mandatory authenticator (TOTP) setup programmatically. Only used by the E2E suite.
 */
import {
  AdminAddUserToGroupCommand,
  AdminCreateUserCommand,
  AdminDeleteUserCommand,
  AdminSetUserPasswordCommand,
  CognitoIdentityProviderClient,
} from "@aws-sdk/client-cognito-identity-provider";
import { AuthenticationDetails, CognitoUser, CognitoUserPool } from "amazon-cognito-identity-js";
import { createHmac } from "node:crypto";

const BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

function base32Decode(s: string): Buffer {
  let bits = "";
  for (const c of s.replace(/=+$/, "").toUpperCase()) bits += BASE32.indexOf(c).toString(2).padStart(5, "0");
  const bytes = bits.match(/.{8}/g) ?? [];
  return Buffer.from(bytes.map((b) => parseInt(b, 2)));
}

/** RFC 6238 TOTP (SHA-1, 30s, 6 digits) — what authenticator apps compute. */
export function totp(secret: string, at = Date.now()): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(at / 30_000)));
  const h = createHmac("sha1", base32Decode(secret)).update(counter).digest();
  const offset = h[h.length - 1]! & 0xf;
  const code = (h.readUInt32BE(offset) & 0x7fffffff) % 1_000_000;
  return String(code).padStart(6, "0");
}

export async function createStaff(poolId: string, email: string, password: string, role: "VIEWER" | "SUPPORT" | "ADMIN") {
  const c = new CognitoIdentityProviderClient({});
  await c.send(
    new AdminCreateUserCommand({
      UserPoolId: poolId,
      Username: email,
      MessageAction: "SUPPRESS",
      UserAttributes: [
        { Name: "email", Value: email },
        { Name: "email_verified", Value: "true" },
      ],
    }),
  );
  await c.send(new AdminSetUserPasswordCommand({ UserPoolId: poolId, Username: email, Password: password, Permanent: true }));
  await c.send(new AdminAddUserToGroupCommand({ UserPoolId: poolId, Username: email, GroupName: role }));
}

export async function deleteStaff(poolId: string, email: string) {
  await new CognitoIdentityProviderClient({}).send(new AdminDeleteUserCommand({ UserPoolId: poolId, Username: email })).catch(() => undefined);
}

/** Signs in; on first sign-in enrolls TOTP. Returns the ID token and the TOTP secret. */
export function staffSignIn(poolId: string, clientId: string, email: string, password: string, secret?: string): Promise<{ idToken: string; secret: string }> {
  const user = new CognitoUser({ Username: email, Pool: new CognitoUserPool({ UserPoolId: poolId, ClientId: clientId }) });
  let enrolled = secret ?? "";
  return new Promise((resolve, reject) => {
    const cb = {
      onSuccess: (s: { getIdToken(): { getJwtToken(): string } }) => resolve({ idToken: s.getIdToken().getJwtToken(), secret: enrolled }),
      onFailure: reject,
      mfaSetup: () =>
        user.associateSoftwareToken({
          associateSecretCode: (code: string) => {
            enrolled = code;
            user.verifySoftwareToken(totp(code), "e2e", {
              onSuccess: (s) => resolve({ idToken: s.getIdToken().getJwtToken(), secret: enrolled }),
              onFailure: reject,
            });
          },
          onFailure: reject,
        }),
      totpRequired: () => user.sendMFACode(totp(enrolled), cb, "SOFTWARE_TOKEN_MFA"),
    };
    user.authenticateUser(new AuthenticationDetails({ Username: email, Password: password }), cb);
  });
}

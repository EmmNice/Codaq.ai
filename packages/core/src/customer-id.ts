/**
 * Public customer ID: "cdq_" + 12 random base62 characters, e.g. cdq_7Kp4N9xQ2mR8.
 *
 * Assigned once when the account is created and never changed or reused (a reservation record
 * outlives the account). Staff use it to find a customer; customers quote it to support. The
 * Cognito sub stays the internal key.
 */
export const CUSTOMER_ID_PREFIX = "cdq_";
const ALPHABET = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
const LENGTH = 12;
const PATTERN = /^cdq_[0-9A-Za-z]{12}$/;

export function isCustomerId(value: string | null | undefined): boolean {
  return PATTERN.test(String(value ?? "").trim());
}

/** `randomBytes(n)` must return cryptographically random bytes (node:crypto or Web Crypto). */
export function newCustomerId(randomBytes: (n: number) => Uint8Array): string {
  let out = "";
  // Rejection sampling keeps every character equally likely (256 isn't a multiple of 62).
  while (out.length < LENGTH) {
    for (const b of randomBytes(LENGTH * 2)) {
      if (b < 248 && out.length < LENGTH) out += ALPHABET[b % 62];
    }
  }
  return CUSTOMER_ID_PREFIX + out;
}

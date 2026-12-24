// Small crypto helpers. Codaq module: server-core.
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

/** Constant-time comparison of two strings (signatures, hashes, codes). */
export function safeEqual(a, b) {
  const x = Buffer.from(String(a ?? ""), "utf8");
  const y = Buffer.from(String(b ?? ""), "utf8");
  return x.length === y.length && x.length > 0 && timingSafeEqual(x, y);
}

export const sha256 = (value) => createHash("sha256").update(value).digest("hex");

/** URL-safe random token (default 32 bytes = 256 bits). */
export const randomToken = (bytes = 32) => randomBytes(bytes).toString("base64url");

// One-time sign-in codes: phone (SMS/WhatsApp) first, email as the fallback.
// - 6-digit codes from a CSPRNG, stored as HMAC hashes (OTP_SECRET), valid for 5 minutes
// - at most 5 wrong attempts per code, then it's locked
// - resend cooldown (60 s) and hourly limits per number/email and per IP
// - single use: a code can sign in once
// Codaq module: auth-otp.
import { createHmac, randomInt, randomUUID } from "node:crypto";
import { normalizeEmail, normalizePhone } from "../../shared/validation.js";
import { HttpError } from "../lib/http.js";
import { hit } from "../lib/rate-limit.js";
import { nowIso, query } from "../lib/sql.js";
import { sendEmail } from "../notify/email.js";
import { notify } from "../notify/index.js";
import { safeEqual } from "../lib/crypto.js";

export const OTP = {
  ttlSec: Number(process.env.OTP_TTL_SEC ?? 300),
  maxAttempts: Number(process.env.OTP_MAX_ATTEMPTS ?? 5),
  resendSec: Number(process.env.OTP_RESEND_SEC ?? 60),
  perDestinationPerHour: 5,
  perIpPerHour: 20,
};

let warned = false;
function secret() {
  const s = process.env.OTP_SECRET;
  if (s && s.length >= 32) return s;
  if (process.env.NODE_ENV === "production") throw new Error("OTP_SECRET (32+ random characters) must be set in production.");
  if (!warned) {
    warned = true;
    console.log("[auth] OTP_SECRET not set: using a development secret. Set it before going live.");
  }
  return "development-only-otp-secret-change-me-0000";
}

const hashCode = (challengeId, code) => createHmac("sha256", secret()).update(`${challengeId}:${code}`).digest("hex");

/** Sends a code. Says nothing about whether an account exists (no account enumeration). */
export async function requestCode({ phone, email, channel = "sms", ip }) {
  const destination = phone ? normalizePhone(phone, process.env.DEFAULT_COUNTRY ?? "NG") : normalizeEmail(email);
  if (!destination) throw new HttpError(400, "INVALID_DESTINATION", phone ? "Enter a valid mobile number, e.g. 0803 123 4567." : "Enter a valid email address.");
  const via = phone ? (channel === "whatsapp" ? "whatsapp" : "sms") : "email";

  const recent = (await query("SELECT created_at FROM otp_challenges WHERE destination = $1 ORDER BY created_at DESC LIMIT 1", [destination]))[0];
  if (recent) {
    const wait = OTP.resendSec - Math.floor((Date.now() - new Date(recent.created_at).getTime()) / 1000);
    if (wait > 0) throw new HttpError(429, "RESEND_TOO_SOON", `Please wait ${wait} seconds before asking for another code.`, { retryAfterSec: wait });
  }
  await hit(`otp:dest:${destination}`, { limit: OTP.perDestinationPerHour, windowSec: 3600 });
  await hit(`otp:ip:${ip ?? "unknown"}`, { limit: OTP.perIpPerHour, windowSec: 3600 });

  const id = randomUUID();
  const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
  const now = Date.now();
  await query(
    "INSERT INTO otp_challenges (id, channel, destination, code_hash, max_attempts, expires_at, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7)",
    [id, via, destination, hashCode(id, code), OTP.maxAttempts, new Date(now + OTP.ttlSec * 1000).toISOString(), new Date(now).toISOString()],
  );
  const minutes = Math.round(OTP.ttlSec / 60);
  try {
    if (via === "email") {
      await sendEmail({ to: destination, subject: `Your ${process.env.APP_NAME ?? "sign-in"} code`, text: `Your code is ${code}. It expires in ${minutes} minutes. If you didn't ask for it, ignore this email.` });
    } else {
      await notify({ to: destination, template: "otp_code", data: { code, minutes }, channel: via });
    }
  } catch {
    await query("DELETE FROM otp_challenges WHERE id = $1", [id]);
    // Phone delivery failed: offer email instead.
    throw new HttpError(503, "CODE_NOT_SENT", via === "email" ? "We couldn't send the email. Please try again." : "We couldn't send the SMS. Try again, or use your email instead.", { fallback: via === "email" ? null : "email" });
  }
  return { challengeId: id, channel: via, expiresInSec: OTP.ttlSec, resendInSec: OTP.resendSec };
}

/** Checks a code. Returns the verified destination ({ phone } or { email }) or throws. */
export async function verifyCode({ challengeId, code }) {
  if (typeof challengeId !== "string" || !/^[0-9a-f-]{36}$/.test(challengeId) || typeof code !== "string" || !/^\d{6}$/.test(code.trim())) {
    throw new HttpError(400, "INVALID_CODE", "Enter the 6-digit code we sent you.");
  }
  // Count the attempt first (atomically), so parallel guesses can't exceed the limit.
  const rows = await query(
    `UPDATE otp_challenges SET attempts = attempts + 1
     WHERE id = $1 AND consumed_at IS NULL AND attempts < max_attempts AND expires_at > $2
     RETURNING id, channel, destination, code_hash, attempts, max_attempts`,
    [challengeId, nowIso()],
  );
  const c = rows[0];
  if (!c) {
    const existing = (await query("SELECT attempts, max_attempts, expires_at, consumed_at FROM otp_challenges WHERE id = $1", [challengeId]))[0];
    if (existing && existing.attempts >= existing.max_attempts) throw new HttpError(429, "TOO_MANY_ATTEMPTS", "Too many wrong codes. Ask for a new code.");
    throw new HttpError(400, "CODE_EXPIRED", "This code has expired or was already used. Ask for a new code.");
  }
  if (!safeEqual(hashCode(c.id, code.trim()), c.code_hash)) {
    const left = c.max_attempts - c.attempts;
    throw new HttpError(400, "WRONG_CODE", left > 0 ? `That code isn't right. ${left} attempt${left === 1 ? "" : "s"} left.` : "Too many wrong codes. Ask for a new code.");
  }
  const consumed = await query("UPDATE otp_challenges SET consumed_at = $2 WHERE id = $1 AND consumed_at IS NULL RETURNING id", [c.id, nowIso()]);
  if (!consumed.length) throw new HttpError(400, "CODE_EXPIRED", "This code was already used. Ask for a new code.");
  return c.channel === "email" ? { email: c.destination } : { phone: c.destination };
}

/** Deletes old challenges (call daily). */
export async function sweepChallenges() {
  await query("DELETE FROM otp_challenges WHERE expires_at < $1", [new Date(Date.now() - 86_400_000).toISOString()]);
}

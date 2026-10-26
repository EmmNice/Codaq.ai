/**
 * Referrals: every account has one unique, unguessable code. When someone signs up with it, BOTH
 * people get a PENDING $10; both rewards become building credit automatically as soon as EITHER
 * of them has a paid subscription (the new account subscribes, or the person who shared the link
 * is subscribed). Credit is used only for building on Codaq (never paid out), each referred
 * account rewards once, and the server decides everything (amount, status, checks).
 */
import { usd, type MicroUsd } from "./money.js";

export const REFERRAL = {
  /** What each of the two people gets per qualifying referral (the sharer and the new account). */
  rewardMicro: usd(10) as MicroUsd,
  /** Referrals one sharer can have activated automatically per 30 days; more go to staff review. */
  maxActivationsPer30Days: 20,
  /**
   * Of those, how many may be activated by the SHARER's own subscription (no payment from the new
   * account). Kept low: otherwise one paid account could create free accounts to collect credit.
   */
  maxSharerTriggeredPer30Days: 5,
  /** Sign-ups through one link per day before the rest are held for review. */
  maxSignupsPerDay: 25,
  /** A refund or chargeback of the qualifying payment within this many days takes the reward back. */
  clawbackDays: 60,
} as const;

export type ReferralStatus = "pending" | "review" | "active" | "rejected" | "revoked";

/** Why a referral is held for review or rejected (shown to staff; a plain version to customers). */
export type ReferralFlag =
  | "same_ip" // the new account signed up from the referrer's own sign-up address
  | "same_card" // the qualifying payment used the referrer's own card
  | "email_reused" // that email (or a variant) already had an account
  | "many_signups" // unusually many sign-ups through one link in a day
  | "activation_cap" // more qualifying referrals in 30 days than are activated automatically
  | "referrer_inactive"; // the referrer is suspended or restricted

// Crockford base32 without look-alikes (no I, L, O, U): easy to read out and type.
const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
export const REFERRAL_CODE_LENGTH = 10;
export const REFERRAL_CODE_PATTERN = /^[0-9ABCDEFGHJKMNPQRSTVWXYZ]{10}$/;

/** A new random code (50 bits). `random` must be a CSPRNG in production. */
export function newReferralCode(random: (n: number) => Uint8Array = (n) => crypto.getRandomValues(new Uint8Array(n))): string {
  const bytes = random(REFERRAL_CODE_LENGTH);
  let out = "";
  for (let i = 0; i < REFERRAL_CODE_LENGTH; i++) out += ALPHABET[bytes[i]! & 31];
  return out;
}

/** Cleans what a person typed or a link carried; null when it can't be a code. */
export function normalizeReferralCode(input: unknown): string | null {
  if (typeof input !== "string") return null;
  const c = input.trim().toUpperCase().replace(/[\s-]/g, "").replace(/O/g, "0").replace(/[IL]/g, "1");
  return REFERRAL_CODE_PATTERN.test(c) ? c : null;
}

export const referralLink = (siteUrl: string, code: string) => `${siteUrl.replace(/\/+$/, "")}/signup?ref=${code}`;

/** "ada.obi@gmail.com" → "a***i@gmail.com": enough to recognise a friend, not to contact them. */
export function maskEmail(email: string): string {
  const [local = "", domain = ""] = email.split("@");
  if (!domain) return "***";
  const shown = local.length <= 2 ? `${local[0] ?? ""}*` : `${local[0]}***${local[local.length - 1]}`;
  return `${shown}@${domain}`;
}

/** Plain explanation of a status for the customer's dashboard. */
export function referralStatusText(status: ReferralStatus): string {
  switch (status) {
    case "pending":
      return "Signed up. You both get $10 when either of you subscribes to a paid plan.";
    case "review":
      return "Qualified. We're doing a quick check before the $10 is added.";
    case "active":
      return "$10 building credit added to each of you.";
    case "rejected":
      return "Not eligible (for example, the email had an account before).";
    case "revoked":
      return "Their payment was refunded or disputed, so the $10 was removed.";
  }
}

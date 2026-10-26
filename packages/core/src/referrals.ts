/**
 * Referrals: every account has one unique, unguessable code. When B signs up with A's code, A and
 * B each get their own PENDING $10. Each person's $10 activates only when THAT person is on a paid
 * plan (their own paid subscription): B paying doesn't activate A's, and A paying doesn't activate
 * B's. Credit is used only for building on Codaq (never paid out), each side pays once, and the
 * server decides everything (amount, status, checks).
 */
import { usd, type MicroUsd } from "./money.js";

export const REFERRAL = {
  /** What each of the two people gets (the sharer and the new account), each on their own plan. */
  rewardMicro: usd(10) as MicroUsd,
  /** Referrals one sharer can have activated automatically per 30 days; more go to staff review. */
  maxActivationsPer30Days: 20,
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

export type ReferralSide = "referrer" | "referee";

/**
 * Plain explanation of one person's reward for their dashboard. `side` is whose $10 it is:
 * "referrer" = the person who shared the link, "referee" = the person who joined with it.
 */
export function referralStatusText(status: ReferralStatus, side: ReferralSide = "referrer"): string {
  switch (status) {
    case "pending":
      return side === "referrer" ? "Signed up. Your $10 activates once they've subscribed and you're on a paid plan too." : "Your $10 activates when you subscribe to a paid plan.";
    case "review":
      return "Qualified. We're doing a quick check before the $10 is added.";
    case "active":
      return "$10 building credit added to your balance.";
    case "rejected":
      return "Not eligible (for example, the email had an account before).";
    case "revoked":
      return "The payment that unlocked it was refunded or disputed, so the $10 was removed.";
  }
}

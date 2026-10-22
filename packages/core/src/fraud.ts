/**
 * FraudShield — pure decision logic. Persistence (DynamoDB counters) and enforcement
 * (Cognito pre-sign-up trigger, WAF IP sets, account status) live in the services.
 */

export const FRAUD_LIMITS = {
  /** Sign-ups allowed from one IP in a rolling hour before new sign-ups are blocked. */
  signupsPerIpPerHour: 3,
  /** Repeat offences (blocked sign-up attempts) before the IP goes into the WAF block list. */
  ipBlockAfterOffences: 3,
  /** Prompts per rolling minute before the account is paused and flagged. */
  promptsPerMinute: 10,
  /** Times the agent may attempt to fix the same error before we stop and ask the user. */
  maxSameErrorFixAttempts: 5,
} as const;

/**
 * Common disposable / temporary email providers. The pre-sign-up Lambda also checks the
 * domain's MX host against this list, which catches most white-labelled aliases.
 */
export const DISPOSABLE_EMAIL_DOMAINS: ReadonlySet<string> = new Set([
  "10minutemail.com", "10minutemail.net", "20minutemail.com", "33mail.com", "anonaddy.me",
  "burnermail.io", "byom.de", "capitalistdomain.com", "chacuo.net", "cock.li", "dispostable.com",
  "discard.email", "dropmail.me", "emailondeck.com", "emailfake.com", "fakeinbox.com", "fakemail.net",
  "getairmail.com", "getnada.com", "guerrillamail.biz", "guerrillamail.com", "guerrillamail.de",
  "guerrillamail.info", "guerrillamail.net", "guerrillamail.org", "guerrillamailblock.com",
  "harakirimail.com", "inboxbear.com", "inboxkitten.com", "incognitomail.org", "jetable.org",
  "linshiyouxiang.net", "mail.tm", "mail-temp.com", "mail7.io", "mailcatch.com", "maildrop.cc",
  "mailinator.com", "mailinator.net", "mailinator2.com", "mailnesia.com", "mailpoof.com",
  "mailsac.com", "mailtemp.net", "mintemail.com", "mohmal.com", "moakt.com", "mytemp.email",
  "mytrashmail.com", "nada.email", "throwawaymail.com", "temp-mail.io", "temp-mail.org",
  "tempail.com", "tempinbox.com", "tempmail.com", "tempmail.dev", "tempmail.net", "tempmail.plus",
  "tempmailo.com", "tempr.email", "temporary-mail.net", "trash-mail.com", "trashmail.com",
  "trashmail.de", "trashmail.net", "tmail.ws", "tmailor.com", "tmpmail.net", "tmpmail.org",
  "sharklasers.com", "spam4.me", "spamgourmet.com", "spambox.us", "spamdecoy.net", "yopmail.com",
  "yopmail.fr", "yopmail.net", "minuteinbox.com", "emailtemporanea.com", "fakemailgenerator.com",
  "grr.la", "pokemail.net", "vomoto.com", "wegwerfmail.de", "einrot.com", "luxusmail.org",
  "rootfest.net", "zetmail.com", "1secmail.com", "1secmail.net", "1secmail.org", "esiix.com",
  "wwjmp.com", "xojxe.com", "yoggm.com", "kzccv.com", "qiott.com", "laafd.com", "txcct.com",
  "cuvox.de", "dayrep.com", "armyspy.com", "fleckens.hu", "gustr.com", "jourrapide.com",
  "rhyta.com", "superrito.com", "teleworm.us", "mailnull.com", "spamex.com", "e4ward.com",
  "deadaddress.com", "tempmailaddress.com", "emltmp.com", "mailbox.in.ua", "crazymailing.com",
  "disposablemail.com", "throwam.com", "anonbox.net", "boun.cr", "hidemail.de", "owlymail.com",
]);

export function emailDomain(email: string): string {
  const at = email.lastIndexOf("@");
  return at === -1 ? "" : email.slice(at + 1).trim().toLowerCase();
}

export function isDisposableEmail(email: string): boolean {
  const domain = emailDomain(email);
  if (!domain) return true;
  if (DISPOSABLE_EMAIL_DOMAINS.has(domain)) return true;
  // Subdomains of disposable providers (e.g. "x.mailinator.com").
  const parts = domain.split(".");
  for (let i = 1; i < parts.length - 1; i++) {
    if (DISPOSABLE_EMAIL_DOMAINS.has(parts.slice(i).join("."))) return true;
  }
  return false;
}

/** Normalizes an email for duplicate-account detection (Gmail dots and +tags). */
export function canonicalEmail(email: string): string {
  const lower = email.trim().toLowerCase();
  const at = lower.lastIndexOf("@");
  if (at === -1) return lower;
  let local = lower.slice(0, at);
  let domain = lower.slice(at + 1);
  if (domain === "googlemail.com") domain = "gmail.com";
  const plus = local.indexOf("+");
  if (plus !== -1) local = local.slice(0, plus);
  if (domain === "gmail.com") local = local.replace(/\./g, "");
  return `${local}@${domain}`;
}

export type SignupDecision =
  | { allow: true }
  | { allow: false; reason: "DISPOSABLE_EMAIL" | "IP_RATE_LIMIT" | "IP_BLOCKED" | "DUPLICATE_EMAIL" };

export function decideSignup(input: {
  email: string;
  signupsFromIpLastHour: number;
  ipBlocked: boolean;
  canonicalEmailExists: boolean;
}): SignupDecision {
  if (input.ipBlocked) return { allow: false, reason: "IP_BLOCKED" };
  if (isDisposableEmail(input.email)) return { allow: false, reason: "DISPOSABLE_EMAIL" };
  if (input.canonicalEmailExists) return { allow: false, reason: "DUPLICATE_EMAIL" };
  if (input.signupsFromIpLastHour >= FRAUD_LIMITS.signupsPerIpPerHour) return { allow: false, reason: "IP_RATE_LIMIT" };
  return { allow: true };
}

/** Bucket key for fixed-window counters (minute / hour). */
export function windowBucket(nowMs: number, windowMs: number): number {
  return Math.floor(nowMs / windowMs);
}

/**
 * Normalizes an error message into a stable signature so "the same error" is recognized
 * across attempts even if line numbers, paths, hashes or timestamps change.
 */
export function errorSignature(error: string): string {
  const normalized = error
    .toLowerCase()
    .replace(/\x1b\[[0-9;]*m/g, "")
    .replace(/(\/[\w.-]+)+/g, "<path>")
    .replace(/:\d+(:\d+)?/g, ":<n>")
    .replace(/\b0x[0-9a-f]+\b/g, "<hex>")
    .replace(/\b[0-9a-f]{8,}\b/g, "<hash>")
    .replace(/\d+/g, "<n>")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 300);
  // FNV-1a 32-bit — tiny, deterministic, good enough for de-duplication.
  let h = 0x811c9dc5;
  for (let i = 0; i < normalized.length; i++) {
    h ^= normalized.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, "0");
}

export function shouldBreakLoop(attemptsForSignature: number): boolean {
  return attemptsForSignature >= FRAUD_LIMITS.maxSameErrorFixAttempts;
}

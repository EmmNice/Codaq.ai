/**
 * Outreach: personal, plain-text emails staff send from the Console ("Michael from Codaq").
 * Pure logic shared by the admin API, the sending worker and the Console: placeholders, safe
 * per-recipient rendering, the compliance footer and audience filters. Delivery is in
 * services/api/src/lib/outreach.ts.
 */

/** Placeholders a template may use. Anything else is rejected when the template is saved. */
export const OUTREACH_VARIABLES = {
  first_name: "Customer's first name",
  full_name: "Customer's full name",
  user_id: "Customer ID (cdq_…)",
  company_name: "Customer's company, if they gave one",
  plan_name: "Customer's plan (Free, Plus…)",
  sender_name: "Your full name",
  sender_first_name: "Your first name",
  app_url: "Link to Codaq",
} as const;
export type OutreachVariable = keyof typeof OUTREACH_VARIABLES;

/** {{name}} or {{name|fallback}} (fallback used when the value is empty). */
const PLACEHOLDER = /\{\{\s*([a-z_]+)\s*(?:\|\s*([^}]{0,60}?)\s*)?\}\}/g;

export const OUTREACH_LIMITS = { subject: 150, body: 8000, values: 120 } as const;

export function placeholders(text: string): { name: string; fallback?: string }[] {
  return [...text.matchAll(PLACEHOLDER)].map((m) => ({ name: m[1]!, ...(m[2] !== undefined ? { fallback: m[2] } : {}) }));
}

/** Problems with a subject/body pair, in plain words (empty when it's fine to save or send). */
export function templateProblems(subject: string, body: string): string[] {
  const out: string[] = [];
  if (!subject.trim()) out.push("Add a subject.");
  if (subject.length > OUTREACH_LIMITS.subject) out.push(`Keep the subject under ${OUTREACH_LIMITS.subject} characters.`);
  if (/[\r\n]/.test(subject)) out.push("The subject must be a single line.");
  if (!body.trim()) out.push("Write the message.");
  if (body.length > OUTREACH_LIMITS.body) out.push(`Keep the message under ${OUTREACH_LIMITS.body} characters.`);
  const unknown = [...new Set([...placeholders(subject), ...placeholders(body)].map((p) => p.name).filter((n) => !(n in OUTREACH_VARIABLES)))];
  if (unknown.length) out.push(`Unknown placeholder${unknown.length > 1 ? "s" : ""}: ${unknown.map((u) => `{{${u}}}`).join(", ")}. Use ${Object.keys(OUTREACH_VARIABLES).map((v) => `{{${v}}}`).join(", ")}.`);
  const stray = (subject + body).replace(PLACEHOLDER, "").match(/\{\{|\}\}/);
  if (stray) out.push("There's an unfinished {{placeholder}}.");
  if (/\bunsubscribe\b/i.test(body)) out.push("Leave out unsubscribe wording: Codaq adds the unsubscribe link and address to every email itself.");
  return out;
}

/**
 * A recipient value made safe for a plain-text email: no control characters or line breaks (no
 * header or layout injection), no template syntax (values can't add placeholders), bounded length.
 */
export function cleanValue(v: unknown): string {
  return String(v ?? "")
    .replace(/[\u0000-\u001f\u007f\u2028\u2029]/g, " ")
    .replace(/\{\{|\}\}/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, OUTREACH_LIMITS.values);
}

export const firstNameOf = (full: string) => cleanValue(full).split(" ")[0] ?? "";

/** Fills placeholders. Missing values use the placeholder's fallback, else become empty. */
export function interpolate(text: string, values: Partial<Record<OutreachVariable, string>>): string {
  return text.replace(PLACEHOLDER, (_m, name: string, fallback?: string) => {
    const v = cleanValue(values[name as OutreachVariable]);
    return v || cleanValue(fallback ?? "");
  });
}

export interface OutreachCompliance {
  /** Legal sender name, e.g. "ENICE Technology Limited". */
  companyName: string;
  /** Physical postal address (required by CAN-SPAM and similar laws). */
  postalAddress: string;
}

/** Added by the server to every outreach email; staff can't remove it. */
export function complianceFooter(c: OutreachCompliance, unsubscribeUrl: string): string {
  return [
    "",
    "--",
    `You're getting this because you have a Codaq account. Unsubscribe from these emails: ${unsubscribeUrl}`,
    `${cleanValue(c.companyName)}, ${c.postalAddress.replace(/\s*\n\s*/g, ", ").trim()}`,
  ].join("\n");
}

/** The final plain-text email for one recipient. */
export function renderOutreach(t: { subject: string; body: string }, values: Partial<Record<OutreachVariable, string>>, c: OutreachCompliance, unsubscribeUrl: string) {
  const subject = interpolate(t.subject, values).replace(/\s+/g, " ").trim().slice(0, OUTREACH_LIMITS.subject);
  const body = interpolate(t.body, values)
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return { subject, text: `${body}\n${complianceFooter(c, unsubscribeUrl)}\n` };
}

/** Who a campaign goes to. Every filter narrows; customers who opted out are always left out. */
export interface OutreachSegment {
  /** Plan ids (empty = every plan). */
  plans?: string[];
  /** Signed up at least / at most this many days ago. */
  signedUpMinDays?: number;
  signedUpMaxDays?: number;
  /** Specific customers (emails or customer IDs). When set, only these. */
  only?: string[];
}

export interface OutreachCandidate {
  sub: string;
  email: string;
  plan?: string;
  status?: string;
  createdAt?: string;
  customerId?: string;
  /** Opted out of product email (notification settings) or unsubscribed from outreach. */
  optedOut?: boolean;
}

const NEVER = new Set(["BANNED", "PENDING_DELETION", "SUSPENDED", "DELETED"]);

/** Why a customer is left out of a segment, or null if they're in it. */
export function excludedBecause(c: OutreachCandidate, s: OutreachSegment, now = Date.now()): string | null {
  if (!c.email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(c.email)) return "no email";
  if (NEVER.has(String(c.status ?? "").toUpperCase())) return "account not active";
  if (c.optedOut) return "opted out";
  if (s.only?.length) {
    const keys = new Set(s.only.map((x) => x.trim().toLowerCase()));
    if (!keys.has(c.email.toLowerCase()) && !(c.customerId && keys.has(c.customerId.toLowerCase()))) return "not in the list";
  }
  if (s.plans?.length && !s.plans.includes(String(c.plan ?? "FREE"))) return "other plan";
  const ageDays = c.createdAt ? (now - Date.parse(c.createdAt)) / 86_400_000 : Number.NaN;
  if (s.signedUpMinDays !== undefined && !(ageDays >= s.signedUpMinDays)) return "signed up too recently";
  if (s.signedUpMaxDays !== undefined && !(ageDays <= s.signedUpMaxDays)) return "signed up too long ago";
  return null;
}

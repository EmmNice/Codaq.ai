/**
 * Emails staff send to customers from the Console (Outreach), two styles:
 *  - personal: a plain note from a person ("Michael from Codaq"), replies to their inbox
 *  - announcement: a branded Codaq email (logo, heading, button) from the platform address
 * and two kinds:
 *  - promotional (a topic: product news, tips, offers, events): customers can unsubscribe from
 *    each topic or from all promotional email, and every one carries an Unsubscribe link
 *  - important (service, billing, security, policy notices): always delivered, no unsubscribe,
 *    only super admins may send it, and it may not be used for marketing
 * Pure logic shared by the admin API, the sending worker and the Console. Delivery is in
 * services/api/src/lib/outreach.ts.
 */
import { escapeHtml, renderLayout, button, paragraph, type EmailLinks } from "./email/brand.js";

/** Promotional topics customers can turn off one by one (Settings > Notifications). */
export const EMAIL_TOPICS = {
  updates: { label: "Product news", description: "New features and what changed in Codaq." },
  tips: { label: "Tips and check-ins", description: "Help getting more out of Codaq, and notes from the team." },
  offers: { label: "Offers and promotions", description: "Discounts, credit offers and plan deals." },
  events: { label: "Events and community", description: "Launches, live sessions and community news." },
} as const;
export type EmailTopic = keyof typeof EMAIL_TOPICS;
export const EMAIL_TOPIC_IDS = Object.keys(EMAIL_TOPICS) as EmailTopic[];
/** What a campaign is: one promotional topic, or an important notice nobody can opt out of. */
export type EmailCategory = EmailTopic | "important";
export const EMAIL_CATEGORIES = [...EMAIL_TOPIC_IDS, "important"] as const;
export type EmailStyle = "personal" | "announcement";
export const isPromotional = (c: EmailCategory | undefined): c is EmailTopic => c !== "important";
export const categoryLabel = (c: EmailCategory) => (c === "important" ? "Important account notice" : EMAIL_TOPICS[c].label);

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
 * Important notices skip everyone's email preferences, so the law (and the mail providers) only
 * allow them for service messages. Obvious marketing wording is refused: send it as a topic.
 */
export function importantProblems(subject: string, body: string): string[] {
  const promo = /\b(\d{1,2}\s?% off|discount|promo(tion)?|coupon|sale\b|deal\b|limited time|special offer|free trial|upgrade now|buy now|black friday|cyber monday)/i.exec(`${subject}\n${body}`);
  return promo ? [`"${promo[0]}" reads like marketing. Important notices are only for account, billing, security and policy news; send this as Offers or Product news instead.`] : [];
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

/** How an email ends: promotional ones can be unsubscribed from; important ones can't. */
export type OutreachFooter = { kind: "promotional"; topic: EmailTopic; unsubscribeUrl: string; preferencesUrl: string } | { kind: "important"; preferencesUrl: string };

const addressLine = (c: OutreachCompliance) => `${cleanValue(c.companyName)}, ${c.postalAddress.replace(/\s*\n\s*/g, ", ").trim()}`;

/** The footer lines in plain text (the text part of every email; the HTML part shows words, not addresses). */
export function complianceFooter(c: OutreachCompliance, f: OutreachFooter): string {
  return [
    "",
    "--",
    f.kind === "promotional"
      ? `You're getting this because you have a Codaq account and get ${EMAIL_TOPICS[f.topic].label.toLowerCase()} emails. Unsubscribe: ${f.unsubscribeUrl}`
      : "This is an important notice about your Codaq account, so it's sent whatever your email preferences.",
    addressLine(c),
  ].join("\n");
}

/** The same footer as HTML: short link words ("Unsubscribe", "Email preferences"), never raw addresses. */
export function complianceFooterHtml(c: OutreachCompliance, f: OutreachFooter): string {
  const a = (href: string, label: string) => `<a href="${escapeHtml(href)}" style="color:#6b7280;text-decoration:underline;">${escapeHtml(label)}</a>`;
  const why =
    f.kind === "promotional"
      ? `You're getting this because you have a Codaq account and get ${escapeHtml(EMAIL_TOPICS[f.topic].label.toLowerCase())} emails. ${a(f.unsubscribeUrl, "Unsubscribe")} · ${a(f.preferencesUrl, "Email preferences")}`
      : `This is an important notice about your Codaq account, so it's sent whatever your email preferences.`;
  return `${why}<br/>${escapeHtml(addressLine(c))}`;
}

const bodyText = (body: string, values: Partial<Record<OutreachVariable, string>>) =>
  interpolate(body, values)
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

/** Plain text → simple HTML paragraphs, with bare https links made clickable. */
function textToHtml(text: string, style: string): string {
  const link = (t: string) => t.replace(/https:\/\/[^\s<]+[^\s<.,;:!?)]/g, (u) => `<a href="${u}" style="color:#4f46e5;">${u}</a>`);
  return text
    .split(/\n{2,}/)
    .map((para) => `<p style="${style}">${link(escapeHtml(para)).replace(/\n/g, "<br/>")}</p>`)
    .join("\n");
}

/** A call to action under an announcement (https links only). */
export interface OutreachCta {
  label: string;
  url: string;
}

/**
 * The final email for one recipient: subject, plain text and HTML.
 *  - personal: looks like a normal email from a person (no logo, no colours), with a quiet footer
 *  - announcement: the branded Codaq layout with a heading and an optional button
 */
export function renderOutreach(
  t: { subject: string; body: string; style?: EmailStyle; heading?: string; cta?: OutreachCta | null },
  values: Partial<Record<OutreachVariable, string>>,
  c: OutreachCompliance,
  footer: OutreachFooter,
  links?: EmailLinks,
) {
  const subject = interpolate(t.subject, values).replace(/\s+/g, " ").trim().slice(0, OUTREACH_LIMITS.subject);
  const body = bodyText(t.body, values);
  const cta = t.cta && /^https:\/\//.test(t.cta.url) ? { label: cleanValue(t.cta.label).slice(0, 40), url: t.cta.url } : null;
  const text = `${body}${cta ? `\n\n${cta.label}: ${cta.url}` : ""}\n${complianceFooter(c, footer)}\n`;
  let html: string;
  if (t.style === "announcement") {
    const heading = interpolate(t.heading || t.subject, values).replace(/\s+/g, " ").trim().slice(0, 120);
    const content = body.split(/\n{2,}/).map((p) => paragraph(escapeHtml(p).replace(/\n/g, "<br/>"))).join("\n") + (cta ? `\n${button(cta.url, cta.label)}` : "");
    html = renderLayout({ preheader: body.slice(0, 120), heading, contentHtml: content, links, reason: "__FOOTER__" }).replace(escapeHtml("__FOOTER__"), complianceFooterHtml(c, footer));
  } else {
    const p = "margin:0 0 14px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:15px;line-height:22px;color:#111827;";
    html = `<!doctype html><html><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/></head><body style="margin:0;padding:16px;background:#ffffff;">
${textToHtml(body, p)}${cta ? `\n<p style="${p}"><a href="${escapeHtml(cta.url)}" style="color:#4f46e5;">${escapeHtml(cta.label)}</a></p>` : ""}
<p style="margin:28px 0 0;padding-top:12px;border-top:1px solid #e5e7eb;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:12px;line-height:18px;color:#6b7280;">${complianceFooterHtml(c, footer)}</p>
</body></html>`;
  }
  return { subject, text, html };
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
  /** Opted out of all promotional email (unsubscribed, or product emails turned off). */
  optedOut?: boolean;
  /** Promotional topics they turned off one by one. */
  topicsOff?: string[];
}

const NEVER = new Set(["BANNED", "PENDING_DELETION", "SUSPENDED", "DELETED"]);

/** Why a customer is left out of a segment, or null if they're in it. */
export function excludedBecause(c: OutreachCandidate, s: OutreachSegment, now = Date.now(), category: EmailCategory = "tips"): string | null {
  if (!c.email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(c.email)) return "no email";
  if (NEVER.has(String(c.status ?? "").toUpperCase())) return "account not active";
  // Important notices reach everyone with an active account; promotional email respects opt-outs.
  if (isPromotional(category) && c.optedOut) return "opted out";
  if (isPromotional(category) && c.topicsOff?.includes(category)) return "turned off this topic";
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

/**
 * Starter templates in the Console (Outreach → Template → Codaq starters). Short, personal,
 * plain text, one question each, so they read like a note from a person rather than a newsletter.
 */
export const OUTREACH_STARTERS: { id: string; name: string; subject: string; body: string }[] = [
  {
    id: "starter-welcome",
    name: "Welcome, from a person",
    subject: "Welcome to Codaq, {{first_name|there}}",
    body: "Hi {{first_name|there}},\n\nI'm {{sender_first_name}}, one of the people building Codaq. Thanks for signing up.\n\nI'm curious: what are you hoping to build? A sentence is plenty. I read every reply, and if something isn't clear I'll point you to the quickest way to get it done.\n\nThanks,\n{{sender_first_name}}",
  },
  {
    id: "starter-first-build",
    name: "Check-in after the first build",
    subject: "How did your first build go?",
    body: "Hi {{first_name|there}},\n\n{{sender_first_name}} here from Codaq. I saw you've started building and wanted to check in.\n\nDid it come out the way you pictured? If anything felt slow or confusing, tell me what it was. Just reply to this email and it comes straight to me.\n\nIf it helps, you can ask Codaq for changes in plain words, like \"make the header darker\" or \"add a contact form\", and it'll update the app for you.\n\n{{sender_first_name}}",
  },
  {
    id: "starter-stuck",
    name: "Stuck? Offer a hand",
    subject: "Can I help you finish it?",
    body: "Hi {{first_name|there}},\n\nIt's {{sender_first_name}} from Codaq. It looks like your project hasn't moved in a little while, which usually means something got in the way.\n\nWhat's the one thing you'd want fixed or added next? Reply with it and I'll send you the exact steps, or look at it with you.\n\n{{sender_first_name}}",
  },
  {
    id: "starter-upgrade",
    name: "Plan suggestion (no pressure)",
    subject: "A quick tip for your {{plan_name}} plan",
    body: "Hi {{first_name|there}},\n\n{{sender_first_name}} from Codaq. You've been building a lot lately, so I wanted to make sure you're on the plan that fits.\n\nPaid plans add more credit every month, stronger models for bigger apps, and the option to remove the Codaq badge from what you publish. You can compare them here: {{app_url}}/pricing\n\nIf you're not sure which one makes sense, reply with what you're building and I'll give you an honest answer, even if it's \"stay where you are\".\n\n{{sender_first_name}}",
  },
  {
    id: "starter-feedback",
    name: "Ask for feedback",
    subject: "One question about Codaq",
    body: "Hi {{first_name|there}},\n\nI'm {{sender_first_name}} on the Codaq team. If you could change one thing about Codaq, what would it be?\n\nNo survey, no form. Just hit reply. We decide a lot of what we build next from answers like yours.\n\nThank you,\n{{sender_first_name}}",
  },
  {
    id: "starter-come-back",
    name: "Come back (quiet accounts)",
    subject: "Still thinking about that app, {{first_name|there}}?",
    body: "Hi {{first_name|there}},\n\n{{sender_first_name}} from Codaq here. It's been a while, so I wanted to share what's new: Codaq now handles bigger builds in one go, fixes errors on its own, and checks your app in a real browser before it says it's done.\n\nIf you still have that idea, it's a good time to try it again: {{app_url}}\n\nAnd if Codaq wasn't right for you, I'd really like to know why. Reply anytime.\n\n{{sender_first_name}}",
  },
];

/** Example customer for previews when nobody matches yet. */
export const OUTREACH_EXAMPLE = { name: "Ada Okafor", customerId: "cdq_example1234", plan: "PRO", company: "Ada's Bakery" } as const;

/** Starter announcements (branded, from Codaq). */
export const ANNOUNCEMENT_STARTERS: { id: string; name: string; category: EmailCategory; subject: string; heading: string; body: string; cta?: OutreachCta }[] = [
  {
    id: "announce-feature",
    name: "New feature",
    category: "updates",
    subject: "New in Codaq: pitch decks and launch graphics",
    heading: "Your website, deck and launch posts, in one place",
    body: "Hi {{first_name|there}},\n\nCodaq can now turn the website you built into a pitch deck, and make launch graphics in the same style: Instagram posts, stories and banners, ready to download.\n\nOpen a project and ask: \"Turn this into a pitch deck.\"",
    cta: { label: "Open Codaq", url: "https://getcodaq.com" },
  },
  {
    id: "announce-offer",
    name: "Offer",
    category: "offers",
    subject: "Extra credit when you upgrade this week",
    heading: "A little extra to build with",
    body: "Hi {{first_name|there}},\n\nUpgrade to any paid plan this week and we'll add bonus AI credit to your account.\n\nThe offer ends on Sunday.",
    cta: { label: "See plans", url: "https://getcodaq.com/pricing" },
  },
  {
    id: "announce-policy",
    name: "Policy update (important)",
    category: "important",
    subject: "An update to Codaq's Terms of Service",
    heading: "We've updated our Terms of Service",
    body: "Hi {{first_name|there}},\n\nWe've updated Codaq's Terms of Service. The changes take effect in 30 days. Using Codaq after that date means you accept them.\n\nYou can read the full terms on our website. If you have questions, reply to this email.",
    cta: { label: "Read the terms", url: "https://getcodaq.com/legal/terms" },
  },
  {
    id: "announce-maintenance",
    name: "Planned maintenance (important)",
    category: "important",
    subject: "Planned maintenance on Saturday",
    heading: "Codaq will be briefly unavailable",
    body: "Hi {{first_name|there}},\n\nWe're upgrading our systems on Saturday between 02:00 and 03:00 UTC. Building may be unavailable for a few minutes during that time. Your projects and published apps are not affected.",
  },
];

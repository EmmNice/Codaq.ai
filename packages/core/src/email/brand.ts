/**
 * Codaq email design system: brand tokens and email-safe building blocks.
 *
 * Light layout (white card on a soft grey page) in the style of mainstream SaaS transactional
 * mail. It reads well in every client and survives Gmail/Outlook dark-mode inversion, which
 * dark-background emails don't. Table layout with inline styles only; the logo is a hosted PNG
 * with the name as live text beside it, so the brand still shows when images are blocked.
 * Everything is pure (returns strings) and unit-tested without sending.
 */

export const BRAND = {
  name: "Codaq",
  domain: "getcodaq.com",
  /** Brand pink (matches packages/ui/src/logo.tsx). Used for accents, never for body text. */
  pink: "#FF13F0",
  /** Darker pink for links on white (AA contrast). */
  link: "#C0089F",
  ink: "#0B0B0E", // headings, primary button
  text: "#2B2B33", // body copy
  muted: "#6B6B76",
  faint: "#9A9AA4",
  page: "#F4F4F6",
  card: "#FFFFFF",
  border: "#E6E6EB",
  soft: "#F8F8FA", // code / detail panels
  appUrl: "https://getcodaq.com",
  supportEmail: "support@getcodaq.com",
  /** Postal line required in commercial email (CAN-SPAM). Set when the company address is final. */
  address: "",
} as const;

export interface EmailLinks {
  appUrl?: string;
  supportEmail?: string;
  /** Where /email/codaq-mark.png is served (defaults to appUrl). */
  assetsUrl?: string;
}

const FONT = `-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif`;
const MONO = `'SFMono-Regular',Menlo,Consolas,'Courier New',monospace`;

export function escapeHtml(s: string): string {
  return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

/** Table-based call-to-action button (renders in Outlook too). */
export function button(href: string, label: string): string {
  const h = escapeHtml(href);
  const l = escapeHtml(label);
  return `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:8px 0 24px;"><tr><td align="center" bgcolor="${BRAND.ink}" style="border-radius:8px;">
<a href="${h}" target="_blank" style="display:inline-block;padding:12px 22px;font-family:${FONT};font-size:15px;font-weight:600;line-height:20px;color:#FFFFFF;text-decoration:none;border-radius:8px;">${l}</a>
</td></tr></table>`;
}

/** One-time code (verification / reset). */
export function codeBlock(code: string): string {
  return `<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="margin:4px 0 24px;"><tr><td align="center" style="background:${BRAND.soft};border:1px solid ${BRAND.border};border-radius:10px;padding:20px 12px;font-family:${MONO};font-size:32px;line-height:36px;font-weight:700;letter-spacing:10px;color:${BRAND.ink};">${escapeHtml(code)}</td></tr></table>`;
}

type NoticeTone = "info" | "success" | "warning" | "danger";
const NOTICE: Record<NoticeTone, { bar: string; bg: string; text: string }> = {
  info: { bar: "#3B82F6", bg: "#EFF5FF", text: "#1E3A8A" },
  success: { bar: "#10B981", bg: "#ECFDF5", text: "#065F46" },
  warning: { bar: "#F59E0B", bg: "#FFFBEB", text: "#78350F" },
  danger: { bar: "#E11D48", bg: "#FFF1F3", text: "#881337" },
};

export function notice(tone: NoticeTone, html: string): string {
  const c = NOTICE[tone];
  return `<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="margin:0 0 20px;"><tr>
<td style="border-left:3px solid ${c.bar};background:${c.bg};border-radius:0 8px 8px 0;padding:12px 16px;font-family:${FONT};font-size:14px;line-height:22px;color:${c.text};">${html}</td>
</tr></table>`;
}

export function paragraph(html: string): string {
  return `<p style="margin:0 0 16px;font-family:${FONT};font-size:15px;line-height:24px;color:${BRAND.text};">${html}</p>`;
}

export function muted(html: string): string {
  return `<p style="margin:0 0 12px;font-family:${FONT};font-size:13px;line-height:20px;color:${BRAND.muted};">${html}</p>`;
}

/** Numbered steps (e.g. getting started). */
export function steps(items: { title: string; text: string }[]): string {
  const rows = items
    .map(
      (s, i) => `<tr>
<td valign="top" width="36" style="padding:0 0 16px;"><div style="width:24px;height:24px;border-radius:12px;background:${BRAND.soft};border:1px solid ${BRAND.border};font-family:${FONT};font-size:12px;line-height:24px;font-weight:700;color:${BRAND.ink};text-align:center;">${i + 1}</div></td>
<td valign="top" style="padding:2px 0 16px;font-family:${FONT};font-size:15px;line-height:22px;color:${BRAND.text};"><strong style="color:${BRAND.ink};">${escapeHtml(s.title)}</strong><br/>${escapeHtml(s.text)}</td>
</tr>`,
    )
    .join("");
  return `<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="margin:4px 0 8px;">${rows}</table>`;
}

/** Key/value rows (invoice, build or request details). */
export function detailRows(rows: [string, string][]): string {
  const body = rows
    .map(
      ([k, v], i) =>
        `<tr><td style="padding:10px 16px;${i ? `border-top:1px solid ${BRAND.border};` : ""}font-family:${FONT};font-size:14px;color:${BRAND.muted};">${escapeHtml(k)}</td>
<td align="right" style="padding:10px 16px;${i ? `border-top:1px solid ${BRAND.border};` : ""}font-family:${FONT};font-size:14px;color:${BRAND.ink};font-weight:600;">${escapeHtml(v)}</td></tr>`,
    )
    .join("");
  return `<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="margin:0 0 24px;background:${BRAND.soft};border:1px solid ${BRAND.border};border-radius:10px;">${body}</table>`;
}

export function divider(): string {
  return `<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%"><tr><td style="border-top:1px solid ${BRAND.border};font-size:0;line-height:0;height:1px;">&nbsp;</td></tr></table>`;
}

function header(assetsUrl: string): string {
  return `<table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>
<td valign="middle" style="padding-right:10px;"><img src="${escapeHtml(assetsUrl)}/email/codaq-mark.png" width="28" height="28" alt="Codaq" style="display:block;border:0;outline:none;text-decoration:none;border-radius:6px;"/></td>
<td valign="middle" style="font-family:${FONT};font-size:19px;line-height:28px;font-weight:700;letter-spacing:-0.3px;color:${BRAND.ink};">Codaq</td>
</tr></table>`;
}

export interface LayoutInput {
  /** Hidden inbox-preview text. */
  preheader: string;
  heading: string;
  /** Inner HTML (built from the components above). */
  contentHtml: string;
  links?: EmailLinks;
  /** Why the recipient got this email, shown in the footer. */
  reason?: string;
  unsubscribeUrl?: string;
}

/** Wraps content in the responsive Codaq email shell. */
export function renderLayout(input: LayoutInput): string {
  const appUrl = input.links?.appUrl ?? BRAND.appUrl;
  const supportEmail = input.links?.supportEmail ?? BRAND.supportEmail;
  const assetsUrl = (input.links?.assetsUrl ?? appUrl).replace(/\/$/, "");
  const a = (href: string, label: string) => `<a href="${escapeHtml(href)}" style="color:${BRAND.muted};text-decoration:underline;">${escapeHtml(label)}</a>`;
  const year = new Date().getFullYear();
  return `<!doctype html>
<html lang="en" xmlns="http://www.w3.org/1999/xhtml"><head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width,initial-scale=1"/>
<meta name="x-apple-disable-message-reformatting"/>
<meta name="color-scheme" content="light"/>
<meta name="supported-color-schemes" content="light"/>
<title>${escapeHtml(input.heading)}</title>
<style>
  body{margin:0;padding:0;-webkit-text-size-adjust:100%;}
  a{color:${BRAND.link};}
  @media only screen and (max-width:620px){ .card{width:100% !important;border-radius:0 !important;border-left:0 !important;border-right:0 !important;} .pad{padding-left:24px !important;padding-right:24px !important;} .outer{padding:0 !important;} }
</style>
</head>
<body style="margin:0;padding:0;background:${BRAND.page};">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;mso-hide:all;">${escapeHtml(input.preheader)}&#8199;&#65279;&#847;&#8199;&#65279;&#847;&#8199;&#65279;&#847;</div>
<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="background:${BRAND.page};"><tr><td align="center" class="outer" style="padding:32px 12px;">
<table role="presentation" class="card" cellpadding="0" cellspacing="0" border="0" width="560" style="width:560px;max-width:560px;background:${BRAND.card};border:1px solid ${BRAND.border};border-radius:12px;">
<tr><td class="pad" style="padding:28px 40px 0;">${header(assetsUrl)}</td></tr>
<tr><td class="pad" style="padding:28px 40px 12px;">
<h1 style="margin:0 0 16px;font-family:${FONT};font-size:22px;line-height:30px;font-weight:700;letter-spacing:-0.3px;color:${BRAND.ink};">${escapeHtml(input.heading)}</h1>
${input.contentHtml}
</td></tr>
<tr><td class="pad" style="padding:0 40px;">${divider()}</td></tr>
<tr><td class="pad" style="padding:20px 40px 28px;font-family:${FONT};font-size:13px;line-height:20px;color:${BRAND.muted};">
Questions? Email ${a(`mailto:${supportEmail}`, supportEmail)}.
</td></tr>
</table>
<table role="presentation" class="card" cellpadding="0" cellspacing="0" border="0" width="560" style="width:560px;max-width:560px;"><tr><td align="center" style="padding:20px 24px 0;font-family:${FONT};font-size:12px;line-height:18px;color:${BRAND.faint};">
${input.reason ? `${escapeHtml(input.reason)}<br/>` : ""}© ${year} Codaq${BRAND.address ? ` · ${escapeHtml(BRAND.address)}` : ""} · ${a(appUrl, BRAND.domain)}${input.unsubscribeUrl ? ` · ${a(input.unsubscribeUrl, "Email preferences")}` : ""}
</td></tr></table>
</td></tr></table>
</body></html>`;
}

/**
 * Codaq email design system — brand tokens and bulletproof, email-safe building blocks.
 *
 * Everything here is pure (returns strings) so templates are unit-tested without sending. The
 * layout is table-based with inline styles (the only thing that works across Outlook, Gmail, Apple
 * Mail, etc.), uses a dark premium palette with restrained neon-pink accents, a text wordmark that
 * needs no images (graceful when images are blocked), a hidden preheader, a single bulletproof CTA
 * style, and AA-contrast colors. Senders and links are passed in so there are no hard-coded URLs.
 */

export const BRAND = {
  name: "Codaq",
  domain: "getcodaq.com",
  /** Neon-pink accent, matching packages/ui/src/logo.tsx. */
  pink: "#FF13F0",
  pinkText: "#FF5BE6", // slightly lighter for text/links on black (better contrast)
  bg: "#0A0A0B", // page background (near-black)
  panel: "#141416", // card surface
  panelAlt: "#1C1C20",
  text: "#F5F5F7",
  muted: "#A1A1AA",
  border: "#2A2A30",
  // Default public links (overridable per-send).
  appUrl: "https://getcodaq.com",
  supportEmail: "support@getcodaq.com",
} as const;

export interface EmailLinks {
  appUrl?: string;
  supportEmail?: string;
}

export function escapeHtml(s: string): string {
  return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

/** A bulletproof, table-based call-to-action button (renders in Outlook too). */
export function button(href: string, label: string): string {
  const h = escapeHtml(href);
  const l = escapeHtml(label);
  return `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:8px 0 4px;"><tr><td align="center" bgcolor="${BRAND.pink}" style="border-radius:10px;">
<a href="${h}" target="_blank" style="display:inline-block;padding:13px 26px;font-family:Helvetica,Arial,sans-serif;font-size:15px;font-weight:700;color:#0A0A0B;text-decoration:none;border-radius:10px;">${l}</a>
</td></tr></table>`;
}

/** A large, letter-spaced one-time code block (verification / reset codes). */
export function codeBlock(code: string): string {
  return `<table role="presentation" cellpadding="0" cellspacing="0" width="100%"><tr><td align="center" style="padding:8px 0;">
<div style="display:inline-block;background:${BRAND.panelAlt};border:1px solid ${BRAND.border};border-radius:12px;padding:16px 28px;font-family:'Courier New',Courier,monospace;font-size:30px;font-weight:700;letter-spacing:8px;color:${BRAND.text};">${escapeHtml(code)}</div>
</td></tr></table>`;
}

type NoticeTone = "info" | "success" | "warning" | "danger";
const NOTICE: Record<NoticeTone, { border: string; text: string }> = {
  info: { border: "#3B82F6", text: "#BFDBFE" },
  success: { border: "#10B981", text: "#A8F5D8" },
  warning: { border: "#F59E0B", text: "#FCD9A8" },
  danger: { border: "#EF4444", text: "#FFB3C1" },
};

/** A left-accent-bar notice box. */
export function notice(tone: NoticeTone, html: string): string {
  const c = NOTICE[tone];
  return `<table role="presentation" cellpadding="0" cellspacing="0" width="100%" style="margin:16px 0;"><tr>
<td style="border-left:3px solid ${c.border};background:${BRAND.panelAlt};border-radius:0 8px 8px 0;padding:12px 16px;font-family:Helvetica,Arial,sans-serif;font-size:14px;line-height:1.55;color:${c.text};">${html}</td>
</tr></table>`;
}

export function paragraph(html: string): string {
  return `<p style="margin:0 0 16px;font-family:Helvetica,Arial,sans-serif;font-size:15px;line-height:1.6;color:${BRAND.text};">${html}</p>`;
}

export function muted(html: string): string {
  return `<p style="margin:0 0 12px;font-family:Helvetica,Arial,sans-serif;font-size:13px;line-height:1.55;color:${BRAND.muted};">${html}</p>`;
}

/** key/value detail rows (e.g. invoice / build summaries). */
export function detailRows(rows: [string, string][]): string {
  const body = rows
    .map(
      ([k, v]) =>
        `<tr><td style="padding:7px 0;font-family:Helvetica,Arial,sans-serif;font-size:13px;color:${BRAND.muted};">${escapeHtml(k)}</td>
<td align="right" style="padding:7px 0;font-family:Helvetica,Arial,sans-serif;font-size:13px;color:${BRAND.text};font-weight:600;">${escapeHtml(v)}</td></tr>`,
    )
    .join("");
  return `<table role="presentation" cellpadding="0" cellspacing="0" width="100%" style="margin:4px 0 16px;border-top:1px solid ${BRAND.border};border-bottom:1px solid ${BRAND.border};">${body}</table>`;
}

export function divider(): string {
  return `<div style="height:1px;background:${BRAND.border};margin:20px 0;"></div>`;
}

/** The text wordmark header — no image dependency, so it always renders. */
function header(): string {
  return `<table role="presentation" cellpadding="0" cellspacing="0" width="100%"><tr><td style="padding:28px 32px 8px;">
<span style="font-family:Helvetica,Arial,sans-serif;font-size:24px;font-weight:800;letter-spacing:-0.5px;color:${BRAND.text};">Codaq<span style="color:${BRAND.pink};">.</span></span>
</td></tr></table>`;
}

function footer(links: Required<EmailLinks>, opts: { unsubscribeUrl?: string }): string {
  const unsub = opts.unsubscribeUrl
    ? `<br/><a href="${escapeHtml(opts.unsubscribeUrl)}" style="color:${BRAND.muted};text-decoration:underline;">Email preferences</a>`
    : "";
  return `${divider()}
<table role="presentation" cellpadding="0" cellspacing="0" width="100%"><tr><td style="padding:0 32px 28px;font-family:Helvetica,Arial,sans-serif;font-size:12px;line-height:1.6;color:${BRAND.muted};">
Need help? Contact <a href="mailto:${escapeHtml(links.supportEmail)}" style="color:${BRAND.pinkText};text-decoration:underline;">${escapeHtml(links.supportEmail)}</a> or visit the <a href="${escapeHtml(links.appUrl)}" style="color:${BRAND.pinkText};text-decoration:underline;">Codaq dashboard</a>.<br/>
<span style="color:${BRAND.muted};">© ${new Date().getFullYear()} Codaq · ${BRAND.domain}</span>${unsub}
</td></tr></table>`;
}

export interface LayoutInput {
  /** Hidden inbox-preview text. */
  preheader: string;
  heading: string;
  /** Inner HTML (built from the components above). */
  contentHtml: string;
  links?: EmailLinks;
  unsubscribeUrl?: string;
}

/** Wraps content in the full, responsive, dark-themed Codaq email shell. */
export function renderLayout(input: LayoutInput): string {
  const links = { appUrl: input.links?.appUrl ?? BRAND.appUrl, supportEmail: input.links?.supportEmail ?? BRAND.supportEmail };
  return `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width,initial-scale=1"/>
<meta name="color-scheme" content="dark light"/>
<meta name="supported-color-schemes" content="dark light"/>
<title>${escapeHtml(input.heading)}</title>
<style>
  @media only screen and (max-width:600px){ .card{width:100% !important;border-radius:0 !important;} .pad{padding-left:20px !important;padding-right:20px !important;} }
  a{color:${BRAND.pinkText};}
</style>
</head>
<body style="margin:0;padding:0;background:${BRAND.bg};">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;color:${BRAND.bg};">${escapeHtml(input.preheader)}</div>
<table role="presentation" cellpadding="0" cellspacing="0" width="100%" style="background:${BRAND.bg};padding:24px 12px;"><tr><td align="center">
<table role="presentation" class="card" cellpadding="0" cellspacing="0" width="600" style="width:600px;max-width:600px;background:${BRAND.panel};border:1px solid ${BRAND.border};border-radius:16px;overflow:hidden;">
<tr><td>${header()}</td></tr>
<tr><td class="pad" style="padding:8px 32px 4px;">
<h1 style="margin:0 0 16px;font-family:Helvetica,Arial,sans-serif;font-size:21px;line-height:1.3;font-weight:700;color:${BRAND.text};">${escapeHtml(input.heading)}</h1>
${input.contentHtml}
</td></tr>
<tr><td>${footer(links, { unsubscribeUrl: input.unsubscribeUrl })}</td></tr>
</table>
<table role="presentation" cellpadding="0" cellspacing="0" width="600" style="width:600px;max-width:600px;"><tr><td style="padding:14px 32px;font-family:Helvetica,Arial,sans-serif;font-size:11px;line-height:1.5;color:${BRAND.muted};" align="center">
This is an automated message from Codaq. Please do not reply directly to this email.
</td></tr></table>
</td></tr></table>
</body></html>`;
}

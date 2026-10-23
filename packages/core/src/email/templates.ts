/**
 * Codaq transactional email templates. Each returns { subject, html, text }: a responsive branded
 * HTML version and a plain-text alternative kept in sync via a shared block model. Links/senders
 * are injected (no hard-coded URLs), tokens are never logged here, and nothing sensitive (no
 * passwords) is ever included.
 */
import { BRAND, button, codeBlock, detailRows, type EmailLinks, escapeHtml, muted, notice, paragraph, renderLayout } from "./brand.js";

export interface EmailContent {
  subject: string;
  html: string;
  text: string;
}

type Block =
  | { p: string }
  | { muted: string }
  | { code: string }
  | { button: { href: string; label: string } }
  | { notice: { tone: "info" | "success" | "warning" | "danger"; text: string } }
  | { details: [string, string][] };

/** Converts the limited inline HTML used in blocks to readable plain text. */
function toText(html: string): string {
  return html
    .replace(/<a [^>]*href="([^"]*)"[^>]*>(.*?)<\/a>/gi, (_m, u, t) => (t === u ? u : `${t} (${u})`))
    .replace(/<\/?(strong|b)>/gi, "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .trim();
}

function render(input: { subject: string; preheader: string; heading: string; blocks: Block[]; links?: EmailLinks; unsubscribeUrl?: string }): EmailContent {
  const links = { appUrl: input.links?.appUrl ?? BRAND.appUrl, supportEmail: input.links?.supportEmail ?? BRAND.supportEmail };
  const html = input.blocks
    .map((b) =>
      "p" in b ? paragraph(b.p)
      : "muted" in b ? muted(b.muted)
      : "code" in b ? codeBlock(b.code)
      : "button" in b ? button(b.button.href, b.button.label)
      : "notice" in b ? notice(b.notice.tone, b.notice.text)
      : detailRows(b.details),
    )
    .join("\n");

  const textBody = input.blocks
    .map((b) =>
      "p" in b ? toText(b.p)
      : "muted" in b ? toText(b.muted)
      : "code" in b ? b.code
      : "button" in b ? `${b.button.label}: ${b.button.href}`
      : "notice" in b ? toText(b.notice.text)
      : b.details.map(([k, v]) => `${k}: ${v}`).join("\n"),
    )
    .join("\n\n");

  const text = `${input.heading}\n\n${textBody}\n\n—\nNeed help? Contact ${links.supportEmail} or visit ${links.appUrl}\n© ${new Date().getFullYear()} Codaq · ${BRAND.domain}\nThis is an automated message; please do not reply.`;
  return { subject: input.subject, html: renderLayout({ preheader: input.preheader, heading: input.heading, contentHtml: html, links: input.links, unsubscribeUrl: input.unsubscribeUrl }), text };
}

const link = (url: string, label: string) => `<a href="${escapeHtml(url)}">${escapeHtml(label)}</a>`;

// ───────────────────────── Authentication ─────────────────────────

export function verifyEmailCode(data: { code: string; minutes?: number }, links?: EmailLinks): EmailContent {
  return render({
    subject: "Verify your email for Codaq",
    preheader: "Your Codaq verification code.",
    heading: "Confirm your email address",
    links,
    blocks: [
      { p: "Welcome to Codaq. Enter this code to verify your email and activate your account:" },
      { code: data.code },
      { muted: `This code expires in ${data.minutes ?? 15} minutes. If you didn't create a Codaq account, you can safely ignore this email.` },
    ],
  });
}

export function loginCode(data: { code: string; minutes?: number }, links?: EmailLinks): EmailContent {
  return render({
    subject: "Your Codaq sign-in code",
    preheader: "Your one-time sign-in code.",
    heading: "Your sign-in code",
    links,
    blocks: [
      { p: "Use this one-time code to finish signing in to Codaq:" },
      { code: data.code },
      { notice: { tone: "warning", text: `If you didn't try to sign in, someone may have your password. Reset it and contact ${escapeHtml((links?.supportEmail ?? BRAND.supportEmail))}.` } },
    ],
  });
}

export function passwordReset(data: { resetUrl: string; minutes?: number }, links?: EmailLinks): EmailContent {
  return render({
    subject: "Reset your Codaq password",
    preheader: "A link to reset your password.",
    heading: "Reset your password",
    links,
    blocks: [
      { p: "We received a request to reset your Codaq password. Click below to choose a new one:" },
      { button: { href: data.resetUrl, label: "Reset password" } },
      { muted: `This link expires in ${data.minutes ?? 60} minutes and can be used once. If you didn't request a reset, ignore this email — your password is unchanged.` },
    ],
  });
}

export function securityChange(data: { change: string; whenIso: string; ip?: string }, links?: EmailLinks): EmailContent {
  const rows: [string, string][] = [["Change", data.change], ["When", data.whenIso]];
  if (data.ip) rows.push(["IP address", data.ip]);
  return render({
    subject: `Security update on your Codaq account: ${data.change}`,
    preheader: `${data.change} on your account.`,
    heading: "A security change was made",
    links,
    blocks: [
      { p: `The following change was made to your Codaq account:` },
      { details: rows },
      { notice: { tone: "danger", text: `If this wasn't you, contact ${escapeHtml(links?.supportEmail ?? "security@getcodaq.com")} immediately.` } },
    ],
  });
}

export function welcome(data: { name?: string }, links?: EmailLinks): EmailContent {
  const url = links?.appUrl ?? BRAND.appUrl;
  return render({
    subject: "Welcome to Codaq",
    preheader: "Your account is ready — start building.",
    heading: `Welcome to Codaq${data.name ? `, ${data.name}` : ""}`,
    links,
    blocks: [
      { p: "Your account is active. Describe what you want to build and Codaq's AI agent writes, runs and verifies it for you — then you can publish or deploy." },
      { button: { href: url, label: "Open your dashboard" } },
      { muted: "You received this because you created a Codaq account." },
    ],
  });
}

// ───────────────────────── Build / deploy ─────────────────────────

export function buildComplete(data: { projectName: string; projectUrl: string; previewUrl?: string; summary?: string }, links?: EmailLinks): EmailContent {
  return render({
    subject: `✓ Your build is ready: ${data.projectName}`,
    preheader: `${data.projectName} finished building.`,
    heading: "Your build is ready",
    links,
    blocks: [
      { p: `<strong>${escapeHtml(data.projectName)}</strong> finished building and passed Codaq's checks.` },
      ...(data.summary ? [{ p: escapeHtml(data.summary) } as Block] : []),
      { button: { href: data.previewUrl ?? data.projectUrl, label: data.previewUrl ? "Open preview" : "Open project" } },
      { muted: `View it any time at ${link(data.projectUrl, "your project")}.` },
    ],
  });
}

export function buildFailed(data: { projectName: string; reason: string; projectUrl: string }, links?: EmailLinks): EmailContent {
  return render({
    subject: `Build stopped: ${data.projectName}`,
    preheader: `${data.projectName} needs your attention.`,
    heading: "Your build ran into a problem",
    links,
    blocks: [
      { p: `Codaq stopped the build for <strong>${escapeHtml(data.projectName)}</strong> and refunded any credit it didn't use.` },
      { notice: { tone: "warning", text: escapeHtml(data.reason) } },
      { button: { href: data.projectUrl, label: "Review and retry" } },
    ],
  });
}

// ───────────────────────── Usage / billing ─────────────────────────

export function creditAlert(data: { kind: "low" | "exhausted"; balanceUsd: string; upgradeUrl: string }, links?: EmailLinks): EmailContent {
  const low = data.kind === "low";
  return render({
    subject: low ? "Your Codaq credit is running low" : "You're out of Codaq credit",
    preheader: low ? `Balance: ${data.balanceUsd}.` : "Top up to keep building.",
    heading: low ? "Your credit is running low" : "You're out of credit",
    links,
    blocks: [
      { p: low ? `Your Codaq balance is <strong>${escapeHtml(data.balanceUsd)}</strong>. Top up or upgrade to avoid interruptions.` : "Your Codaq balance is empty, so new builds and runs are paused until you add credit." },
      { button: { href: data.upgradeUrl, label: "Add credit" } },
      { muted: "Usage is billed only for completed work. You can review usage on your dashboard." },
    ],
  });
}

export function billingNotice(
  data: { kind: "payment_succeeded" | "payment_failed" | "subscription_updated"; plan?: string; amountUsd?: string; invoiceUrl?: string; nextAttempt?: string },
  links?: EmailLinks,
): EmailContent {
  const url = links?.appUrl ?? BRAND.appUrl;
  if (data.kind === "payment_failed") {
    return render({
      subject: "Action needed: your Codaq payment failed",
      preheader: "Update your payment method to keep your plan.",
      heading: "We couldn't process your payment",
      links,
      blocks: [
        { p: `Your payment${data.amountUsd ? ` of <strong>${escapeHtml(data.amountUsd)}</strong>` : ""} didn't go through.${data.nextAttempt ? ` We'll try again on ${escapeHtml(data.nextAttempt)}.` : ""}` },
        { button: { href: `${url}/settings`, label: "Update payment method" } },
        { muted: "If this isn't resolved, your plan may be paused." },
      ],
    });
  }
  if (data.kind === "subscription_updated") {
    return render({
      subject: `Your Codaq plan is now ${data.plan ?? "updated"}`,
      preheader: "Your subscription was updated.",
      heading: "Your plan was updated",
      links,
      blocks: [
        { p: `Your Codaq subscription is now <strong>${escapeHtml(data.plan ?? "updated")}</strong>.` },
        { button: { href: `${url}/settings`, label: "View plan & usage" } },
      ],
    });
  }
  const rows: [string, string][] = [];
  if (data.plan) rows.push(["Plan", data.plan]);
  if (data.amountUsd) rows.push(["Amount", data.amountUsd]);
  return render({
    subject: "Your Codaq payment receipt",
    preheader: "Thanks — your payment was successful.",
    heading: "Payment received",
    links,
    blocks: [
      { p: "Thank you. Your payment was successful and your credit has been applied." },
      ...(rows.length ? [{ details: rows } as Block] : []),
      ...(data.invoiceUrl ? [{ button: { href: data.invoiceUrl, label: "View invoice" } } as Block] : []),
    ],
  });
}

// ───────────────────────── Security / system ─────────────────────────

export function securityAlert(data: { title: string; detail: string; actionUrl?: string }, links?: EmailLinks): EmailContent {
  return render({
    subject: `Security alert: ${data.title}`,
    preheader: data.title,
    heading: data.title,
    links: { ...links, supportEmail: links?.supportEmail ?? "security@getcodaq.com" },
    blocks: [
      { notice: { tone: "danger", text: escapeHtml(data.detail) } },
      ...(data.actionUrl ? [{ button: { href: data.actionUrl, label: "Review account activity" } } as Block] : []),
      { muted: "If you don't recognise this activity, contact security@getcodaq.com right away." },
    ],
  });
}

export function supportConfirmation(data: { ticketId: string; subject: string }, links?: EmailLinks): EmailContent {
  return render({
    subject: `We received your request (#${data.ticketId})`,
    preheader: "Our team will get back to you.",
    heading: "We've got your message",
    links,
    blocks: [
      { p: `Thanks for reaching out. Your request has been logged and our team will respond by email.` },
      { details: [["Reference", `#${data.ticketId}`], ["Subject", data.subject]] },
      { muted: "You can reply to this thread with any extra detail." },
    ],
  });
}

export function maintenanceNotice(data: { title: string; detail: string; windowText?: string }, links?: EmailLinks): EmailContent {
  return render({
    subject: `Codaq service notice: ${data.title}`,
    preheader: data.title,
    heading: data.title,
    links,
    blocks: [
      { p: escapeHtml(data.detail) },
      ...(data.windowText ? [{ details: [["Window", data.windowText]] } as Block] : []),
      { muted: "We'll post updates on the dashboard. Thanks for your patience." },
    ],
  });
}

/**
 * Codaq transactional email templates. Each returns { subject, html, text }: the branded HTML and
 * a plain-text version built from the same blocks. Links are injected (no hard-coded URLs).
 * Never put passwords, keys or tokens in an email.
 *
 * Writing style: short, plain sentences. Say what happened and what to do next. No hype.
 */
import { FREE_SIGNUP_CREDIT } from "../plans.js";
import { formatUsd } from "../money.js";
import { BRAND, button, codeBlock, detailRows, type EmailLinks, escapeHtml, muted, notice, paragraph, renderLayout, steps } from "./brand.js";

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
  | { details: [string, string][] }
  | { steps: { title: string; text: string }[] };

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

function render(input: { subject: string; preheader: string; heading: string; blocks: Block[]; links?: EmailLinks; reason?: string; unsubscribeUrl?: string }): EmailContent {
  const appUrl = input.links?.appUrl ?? BRAND.appUrl;
  const supportEmail = input.links?.supportEmail ?? BRAND.supportEmail;
  const html = input.blocks
    .map((b) =>
      "p" in b ? paragraph(b.p)
      : "muted" in b ? muted(b.muted)
      : "code" in b ? codeBlock(b.code)
      : "button" in b ? button(b.button.href, b.button.label)
      : "notice" in b ? notice(b.notice.tone, b.notice.text)
      : "steps" in b ? steps(b.steps)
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
      : "steps" in b ? b.steps.map((s, i) => `${i + 1}. ${s.title}: ${s.text}`).join("\n")
      : b.details.map(([k, v]) => `${k}: ${v}`).join("\n"),
    )
    .join("\n\n");

  const text = `${input.heading}\n\n${textBody}\n\n--\nQuestions? Email ${supportEmail}.\n${input.reason ? `${input.reason}\n` : ""}© ${new Date().getFullYear()} Codaq · ${appUrl.replace(/^https?:\/\//, "") || BRAND.domain}`;
  return {
    subject: input.subject,
    html: renderLayout({ preheader: input.preheader, heading: input.heading, contentHtml: html, links: input.links, reason: input.reason, unsubscribeUrl: input.unsubscribeUrl }),
    text,
  };
}

const link = (url: string, label: string) => `<a href="${escapeHtml(url)}">${escapeHtml(label)}</a>`;
const expiry = (minutes: number) => (minutes >= 120 ? `${Math.round(minutes / 60)} hours` : `${minutes} minutes`);
const firstName = (name?: string) => (name ?? "").trim().split(/\s+/)[0]?.slice(0, 40) ?? "";

// ───────────────────────── Account ─────────────────────────

export function verifyEmailCode(data: { code: string; minutes?: number; name?: string }, links?: EmailLinks): EmailContent {
  const n = firstName(data.name);
  return render({
    subject: "Your Codaq verification code",
    preheader: "Enter this code to finish creating your account.",
    heading: "Verify your email",
    links,
    reason: "You received this because this email was used to create a Codaq account.",
    blocks: [
      { p: `${n ? `Hi ${escapeHtml(n)}, enter` : "Enter"} this code to finish creating your Codaq account:` },
      { code: data.code },
      { muted: `The code expires in ${expiry(data.minutes ?? 24 * 60)}. If you didn't sign up for Codaq, you can ignore this email. No account is created without the code.` },
    ],
  });
}

export function passwordResetCode(data: { code: string; minutes?: number }, links?: EmailLinks): EmailContent {
  return render({
    subject: "Your Codaq password reset code",
    preheader: "Use this code to choose a new password.",
    heading: "Reset your password",
    links,
    reason: "You received this because a password reset was requested for your Codaq account.",
    blocks: [
      { p: "Enter this code on the reset page to choose a new password:" },
      { code: data.code },
      { muted: `The code expires in ${data.minutes ?? 60} minutes. If you didn't ask to reset your password, ignore this email. Your password hasn't changed.` },
    ],
  });
}

export function loginCode(data: { code: string; minutes?: number }, links?: EmailLinks): EmailContent {
  return render({
    subject: "Your Codaq sign-in code",
    preheader: "Use this code to finish signing in.",
    heading: "Your sign-in code",
    links,
    reason: "You received this because someone is signing in to your Codaq account.",
    blocks: [
      { p: "Enter this code to finish signing in:" },
      { code: data.code },
      { notice: { tone: "warning", text: `If this wasn't you, someone may know your password. Change it in Settings and tell us at ${escapeHtml(links?.supportEmail ?? BRAND.supportEmail)}.` } },
    ],
  });
}

export function passwordReset(data: { resetUrl: string; minutes?: number }, links?: EmailLinks): EmailContent {
  return render({
    subject: "Reset your Codaq password",
    preheader: "A link to choose a new password.",
    heading: "Reset your password",
    links,
    reason: "You received this because a password reset was requested for your Codaq account.",
    blocks: [
      { p: "Use the button below to choose a new password." },
      { button: { href: data.resetUrl, label: "Reset password" } },
      { muted: `The link works once and expires in ${data.minutes ?? 60} minutes. If you didn't ask for this, ignore this email. Your password hasn't changed.` },
    ],
  });
}

export function securityChange(data: { change: string; whenIso: string; ip?: string }, links?: EmailLinks): EmailContent {
  const rows: [string, string][] = [["Change", data.change], ["When", data.whenIso]];
  if (data.ip) rows.push(["IP address", data.ip]);
  return render({
    subject: `Security change on your Codaq account: ${data.change}`,
    preheader: `${data.change} on your account.`,
    heading: "Your account security changed",
    links,
    reason: "Security notices are sent to every account and can't be turned off.",
    blocks: [
      { p: "This change was made to your Codaq account:" },
      { details: rows },
      { notice: { tone: "danger", text: `If you didn't make this change, email ${escapeHtml(links?.supportEmail ?? "security@getcodaq.com")} straight away.` } },
    ],
  });
}

export function welcome(data: { name?: string }, links?: EmailLinks): EmailContent {
  const url = (links?.appUrl ?? BRAND.appUrl).replace(/\/$/, "");
  const n = firstName(data.name);
  return render({
    subject: "Welcome to Codaq",
    preheader: "Your account is ready. Here's how to start your first project.",
    heading: n ? `Welcome to Codaq, ${n}` : "Welcome to Codaq",
    links,
    reason: "You received this because you created a Codaq account.",
    blocks: [
      { p: `Your account is ready, and ${formatUsd(FREE_SIGNUP_CREDIT).replace(/\.00$/, "")} of credit is on it for your first projects.` },
      {
        steps: [
          { title: "Describe what you want", text: "Write a few sentences about the app or site. Codaq plans it and starts building." },
          { title: "Watch it come together", text: "See the live preview as the code is written. Every change is saved as a version you can restore." },
          { title: "Publish or deploy", text: "Put it online with Codaq, or deploy to your own Vercel, Netlify or other cloud account." },
        ],
      },
      { button: { href: `${url}/home`, label: "Start a project" } },
      { muted: `Already have code? You can ${link(`${url}/import`, "import it from GitHub, GitLab or a zip file")}.` },
    ],
  });
}

// ───────────────────────── Build / deploy ─────────────────────────

export function buildComplete(data: { projectName: string; projectUrl: string; previewUrl?: string; summary?: string; preferencesUrl?: string }, links?: EmailLinks): EmailContent {
  return render({
    subject: `Your build is ready: ${data.projectName}`,
    preheader: `${data.projectName} finished building.`,
    heading: "Your build is ready",
    links,
    unsubscribeUrl: data.preferencesUrl,
    reason: "You received this because a build you started on Codaq finished. You can turn these emails off in your notification settings.",
    blocks: [
      { p: `<strong>${escapeHtml(data.projectName)}</strong> finished building and passed Codaq's checks.` },
      ...(data.summary ? [{ p: escapeHtml(data.summary) } as Block] : []),
      { button: { href: data.previewUrl ?? data.projectUrl, label: data.previewUrl ? "Open preview" : "Open project" } },
      { muted: `You can open it any time from ${link(data.projectUrl, "your project")}.` },
    ],
  });
}

export function buildFailed(data: { projectName: string; reason: string; projectUrl: string }, links?: EmailLinks): EmailContent {
  return render({
    subject: `Build stopped: ${data.projectName}`,
    preheader: `${data.projectName} needs your attention.`,
    heading: "Your build stopped",
    links,
    reason: "You received this because a build you started on Codaq stopped.",
    blocks: [
      { p: `The build for <strong>${escapeHtml(data.projectName)}</strong> stopped before it finished. Any credit it didn't use has been returned.` },
      { notice: { tone: "warning", text: escapeHtml(data.reason) } },
      { button: { href: data.projectUrl, label: "Open the project" } },
    ],
  });
}

// ───────────────────────── Usage / billing ─────────────────────────

export function creditAlert(data: { kind: "low" | "exhausted"; balanceUsd: string; upgradeUrl: string }, links?: EmailLinks): EmailContent {
  const low = data.kind === "low";
  return render({
    subject: low ? "Your Codaq credit is running low" : "Your Codaq credit has run out",
    preheader: low ? `Balance: ${data.balanceUsd}.` : "Add credit to keep building.",
    heading: low ? "Your credit is running low" : "Your credit has run out",
    links,
    reason: "You received this because of the credit balance on your Codaq account.",
    blocks: [
      { p: low ? `Your balance is <strong>${escapeHtml(data.balanceUsd)}</strong>. Add credit or change plan to avoid interruptions.` : "Your balance is empty, so new builds and runs are paused until you add credit." },
      { button: { href: data.upgradeUrl, label: "Add credit" } },
      { muted: "You can see what you've used under Settings, Usage & billing." },
    ],
  });
}

export function billingNotice(
  data: { kind: "payment_succeeded" | "payment_failed" | "subscription_updated" | "price_change"; credit?: string; from?: string; plan?: string; amountUsd?: string; invoiceUrl?: string; nextAttempt?: string },
  links?: EmailLinks,
): EmailContent {
  const url = (links?.appUrl ?? BRAND.appUrl).replace(/\/$/, "");
  const reason = "You received this because of your Codaq subscription.";
  if (data.kind === "payment_failed") {
    return render({
      subject: "Your Codaq payment didn't go through",
      preheader: "Update your payment method to keep your plan.",
      heading: "Your payment didn't go through",
      links,
      reason,
      blocks: [
        { p: `We couldn't take your payment${data.amountUsd ? ` of <strong>${escapeHtml(data.amountUsd)}</strong>` : ""}.${data.nextAttempt ? ` We'll try again on ${escapeHtml(data.nextAttempt)}.` : ""}` },
        { button: { href: `${url}/billing`, label: "Update payment method" } },
        { muted: "We try again up to three more times over about nine days. If every try fails, your plan ends and the account moves to Free (or Pay as you go if you have bought credit left)." },
      ],
    });
  }
  if (data.kind === "price_change") {
    return render({
      subject: `The price of your Codaq ${data.plan ?? ""} plan is changing`,
      preheader: `From ${data.from ?? "a coming renewal"}: ${data.amountUsd ?? ""}.`,
      heading: "Your plan's price is changing",
      links,
      reason,
      blocks: [
        { p: `From your renewal on <strong>${escapeHtml(data.from ?? "")}</strong>, your ${escapeHtml(data.plan ?? "")} plan costs <strong>${escapeHtml(data.amountUsd ?? "")}</strong> and includes ${escapeHtml(data.credit ?? "")} of AI credit a month.` },
        { p: "You don't need to do anything to continue. If you don't want the new price, cancel renewal before that date." },
        { button: { href: `${url}/billing`, label: "Open billing" } },
      ],
    });
  }
  if (data.kind === "subscription_updated") {
    return render({
      subject: `Your Codaq plan is now ${data.plan ?? "updated"}`,
      preheader: "Your subscription changed.",
      heading: "Your plan changed",
      links,
      reason,
      blocks: [
        { p: `Your Codaq plan is now <strong>${escapeHtml(data.plan ?? "updated")}</strong>.` },
        { button: { href: `${url}/billing`, label: "View plan and usage" } },
      ],
    });
  }
  const rows: [string, string][] = [];
  if (data.plan) rows.push(["Plan", data.plan]);
  if (data.amountUsd) rows.push(["Amount", data.amountUsd]);
  return render({
    subject: "Your Codaq receipt",
    preheader: "Your payment was received.",
    heading: "Payment received",
    links,
    reason,
    blocks: [
      { p: "Thanks. Your payment went through and the credit is on your account." },
      ...(rows.length ? [{ details: rows } as Block] : []),
      ...(data.invoiceUrl ? [{ button: { href: data.invoiceUrl, label: "View invoice" } } as Block] : []),
    ],
  });
}

// ───────────────────────── Monitoring Agent ─────────────────────────

/** What the Monitoring Agent did about an error in a published app. */
export function monitoringIncident(
  data: {
    projectName: string;
    headline: string;
    error: string;
    path: string;
    count: number;
    outcome: "published" | "fixed" | "held" | "no_change" | "failed";
    summary?: string;
    checks?: string[];
    costUsd: string;
    projectUrl: string;
    liveUrl?: string;
    preferencesUrl?: string;
  },
  links?: EmailLinks,
): EmailContent {
  const tone = data.outcome === "published" ? "success" : data.outcome === "held" || data.outcome === "failed" ? "warning" : "info";
  const next: Record<typeof data.outcome, string> = {
    published: "The fix is live. Nothing for you to do.",
    fixed: "The fix is saved in your project but not published yet. Publish it when you're ready.",
    held: "Your live app is unchanged. The attempted fix is kept as a draft you can review, keep fixing or discard.",
    no_change: "Codaq didn't change your app. The summary says why.",
    failed: "Your live app is unchanged. Open the project to look at the error, or ask Codaq to fix it.",
  };
  return render({
    subject: `${data.projectName}: ${data.headline}`,
    preheader: next[data.outcome],
    heading: data.headline,
    links,
    unsubscribeUrl: data.preferencesUrl,
    reason: "You received this because the Monitoring Agent is on for this app. You can turn it off in the app's Monitoring settings.",
    blocks: [
      { notice: { tone, text: escapeHtml(next[data.outcome]) } },
      {
        details: [
          ["App", escapeHtml(data.projectName)],
          ["Error", escapeHtml(data.error.slice(0, 300))],
          ["Page", escapeHtml(data.path)],
          ["Seen", `${data.count} time${data.count === 1 ? "" : "s"}`],
          ["Cost", escapeHtml(data.costUsd)],
        ],
      },
      ...(data.summary ? [{ p: escapeHtml(data.summary) } as Block] : []),
      ...(data.checks?.length ? [{ steps: data.checks.slice(0, 6).map((c) => ({ title: "Check", text: escapeHtml(c) })) } as Block] : []),
      { button: { href: data.outcome === "published" && data.liveUrl ? data.liveUrl : data.projectUrl, label: data.outcome === "published" && data.liveUrl ? "Open the live app" : data.outcome === "fixed" ? "Review and publish" : "Open project" } },
      { muted: `You can change what the Monitoring Agent does, or turn it off, in ${link(data.projectUrl, "your project")} under Monitoring.` },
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
    reason: "Security notices are sent to every account and can't be turned off.",
    blocks: [
      { notice: { tone: "danger", text: escapeHtml(data.detail) } },
      ...(data.actionUrl ? [{ button: { href: data.actionUrl, label: "Review your account" } } as Block] : []),
      { muted: "If you don't recognise this, email security@getcodaq.com straight away." },
    ],
  });
}

export function supportConfirmation(data: { ticketId: string; subject: string; summary?: string }, links?: EmailLinks): EmailContent {
  return render({
    subject: `We received your request (#${data.ticketId})`,
    preheader: "Our team will reply by email.",
    heading: "We received your request",
    links,
    reason: "You received this because you contacted Codaq support.",
    blocks: [
      { p: "Thanks for getting in touch. Our team will reply by email and in the request thread." },
      { details: [["Reference", `#${data.ticketId}`], ["Subject", data.subject]] },
      ...(data.summary ? [{ p: `What we passed to the team: ${escapeHtml(data.summary).replace(/\n/g, "<br/>")}` }] : []),
      { muted: "Reply to this email if you want to add anything." },
    ],
  });
}

export function maintenanceNotice(data: { title: string; detail: string; windowText?: string }, links?: EmailLinks): EmailContent {
  return render({
    subject: `Codaq service notice: ${data.title}`,
    preheader: data.title,
    heading: data.title,
    links,
    reason: "Service notices are sent to every account.",
    blocks: [
      { p: escapeHtml(data.detail) },
      ...(data.windowText ? [{ details: [["When", data.windowText]] } as Block] : []),
      { muted: "We'll post updates in the dashboard." },
    ],
  });
}

export function accountClosed(data: { purgeAfterIso: string }, links?: EmailLinks): EmailContent {
  const when = new Date(data.purgeAfterIso).toUTCString().replace(/ \d\d:\d\d:\d\d GMT$/, "");
  const support = links?.supportEmail ?? BRAND.supportEmail;
  return render({
    subject: "Your Codaq account has been closed",
    preheader: `It will be permanently deleted on ${when}.`,
    heading: "Your account has been closed",
    links,
    reason: "You received this because your Codaq account was closed.",
    blocks: [
      { p: "You've been signed out everywhere and your published apps are offline." },
      { details: [["Permanently deleted on", when]] },
      { p: `Changed your mind? Email ${link(`mailto:${support}`, support)} from this address before that date and we'll restore your account with all its projects.` },
      { notice: { tone: "warning", text: "If you create a new account with this email before then, the old account is permanently deleted as soon as the new one is verified." } },
      { muted: "If you didn't close your account, contact us straight away." },
    ],
  });
}

export function accountRestored(data: Record<string, never> = {}, links?: EmailLinks): EmailContent {
  void data;
  const url = (links?.appUrl ?? BRAND.appUrl).replace(/\/$/, "");
  return render({
    subject: "Your Codaq account has been restored",
    preheader: "You can sign in again.",
    heading: "Your account is back",
    links,
    reason: "You received this because support restored your Codaq account.",
    blocks: [
      { p: "Your account and its projects have been restored. Sign in with your usual email and password. Published apps stay offline until you publish them again." },
      { button: { href: `${url}/login`, label: "Sign in" } },
    ],
  });
}

const INVITE_ROLE_TEXT: Record<string, string> = {
  admin: "as an <strong>Admin</strong>: you'll manage the team, publishing, deploys, domains, secret keys and settings, and build with the agent.",
  developer: "as a <strong>Developer</strong>: you'll be able to open and edit its projects, build with the agent, run them and push to GitHub.",
  viewer: "as a <strong>Viewer</strong>: you'll be able to open its projects, the preview and the history.",
};

export function workspaceInvite(data: { ownerName: string; workspaceName: string; url: string; expiresIso: string; role?: string }, links?: EmailLinks): EmailContent {
  const days = Math.max(1, Math.round((Date.parse(data.expiresIso) - Date.now()) / 86_400_000));
  const what = INVITE_ROLE_TEXT[data.role ?? "developer"] ?? INVITE_ROLE_TEXT.developer!;
  return render({
    subject: `${data.ownerName} invited you to ${data.workspaceName} on Codaq`,
    preheader: `Join the ${data.workspaceName} workspace.`,
    heading: `Join ${data.workspaceName}`,
    links,
    reason: "You received this because someone invited this email to a Codaq workspace.",
    blocks: [
      { p: `<strong>${escapeHtml(data.ownerName)}</strong> invited you to the <strong>${escapeHtml(data.workspaceName)}</strong> workspace ${what}` },
      { button: { href: data.url, label: "Accept invitation" } },
      { muted: `The invitation works for ${days} days and only for an account with this email. If you don't know this person, ignore this email.` },
    ],
  });
}

// ───────────────────────── Announcements ─────────────────────────

export interface PlanModelChange {
  planName: string;
  added: string[];
  removed: string[];
}

/** Sent to every customer when staff change which AI models a plan includes. */
export function planModelsChanged(data: { changes: PlanModelChange[]; yourPlanName: string }, links?: EmailLinks): EmailContent {
  const url = (links?.appUrl ?? BRAND.appUrl).replace(/\/$/, "");
  const yours = data.changes.find((c) => c.planName === data.yourPlanName);
  const line = (c: PlanModelChange) =>
    [c.added.length ? `added ${c.added.join(", ")}` : "", c.removed.length ? `removed ${c.removed.join(", ")}` : ""].filter(Boolean).join("; ");
  return render({
    subject: yours ? `AI models on your ${data.yourPlanName} plan have changed` : "Changes to the AI models on Codaq plans",
    preheader: yours ? line(yours) : "See what each plan includes now.",
    heading: "AI model changes",
    links,
    reason: "Plan changes are sent to every Codaq account.",
    blocks: [
      {
        p: yours
          ? `We've updated the AI models included in your ${escapeHtml(data.yourPlanName)} plan.`
          : `We've updated the AI models included in some Codaq plans. Your ${escapeHtml(data.yourPlanName)} plan is unchanged.`,
      },
      { details: data.changes.map((c) => [c.planName, line(c)] as [string, string]) },
      { p: "Auto picks the best available model for each task, so nothing you need to change. If you pinned a model that is no longer on your plan, Codaq switches to Auto." },
      { button: { href: `${url}/billing`, label: "See plans" } },
    ],
  });
}

// ───────────────────────── Staff ─────────────────────────

/** A customer's bug report, sent to the bugs inbox (it also lands in the console). */
export function bugReport(
  data: { ref: string; subject: string; body: string; customerEmail: string; customerId?: string; plan: string; priority: string; page?: string; consoleUrl?: string },
  links?: EmailLinks,
): EmailContent {
  return render({
    subject: `Bug #${data.ref}: ${data.subject}`,
    preheader: `${data.customerEmail} (${data.plan}) reported a bug.`,
    heading: `Bug report #${data.ref}`,
    links,
    reason: "Sent to the Codaq bugs inbox for every bug report.",
    blocks: [
      {
        details: [
          ["Customer", data.customerEmail],
          ["Customer ID", data.customerId ?? "–"],
          ["Plan", data.plan],
          ["Priority", data.priority],
          ...(data.page ? ([["Page", data.page]] as [string, string][]) : []),
        ],
      },
      { p: `<strong>${escapeHtml(data.subject)}</strong>` },
      { p: escapeHtml(data.body).replace(/\n/g, "<br>") },
      ...(data.consoleUrl ? [{ button: { href: data.consoleUrl, label: "Open in the console" } } as Block] : []),
    ],
  });
}

/** A message sent from the website's contact form, to the team inbox. Reply goes to the sender. */
export function contactMessage(data: { ref: string; name: string; email: string; company?: string; topic: string; subject: string; message: string; signedIn: boolean }, links?: EmailLinks): EmailContent {
  return render({
    subject: `Contact #${data.ref}: ${data.subject}`.slice(0, 160),
    preheader: `${data.name} (${data.topic})`,
    heading: data.subject,
    links,
    reason: "Sent from the contact form on the Codaq website.",
    blocks: [
      { details: [["From", `${data.name} <${data.email}>`], ...(data.company ? ([["Company", data.company]] as [string, string][]) : []), ["Topic", data.topic], ["Account", data.signedIn ? "Signed in" : "Not signed in"], ["Reference", `#${data.ref}`]] },
      { p: escapeHtml(data.message).replace(/\n/g, "<br>") },
      { muted: `Answer the sender at ${escapeHtml(data.email)}. The message is also in the console's support inbox.` },
    ],
  });
}

/** Weekly recap: what the customer built and what to try next (written by a small AI model). */
export function weeklyRecap(
  data: { name?: string; weekLabel: string; highlights: string[]; nextSteps: string[]; stats: [string, string][]; appUrl: string; preferencesUrl: string },
  links?: EmailLinks,
): EmailContent {
  const list = (items: string[]) => `<ul style="margin:0;padding-left:20px">${items.map((i) => `<li style="margin:0 0 6px">${escapeHtml(i)}</li>`).join("")}</ul>`;
  return render({
    subject: `Your week on Codaq: ${data.weekLabel}`,
    preheader: data.highlights[0] ?? "What you built this week.",
    heading: data.name ? `Your week, ${data.name}` : "Your week on Codaq",
    links,
    unsubscribeUrl: data.preferencesUrl,
    reason: "You received this weekly recap because you used Codaq this week. You can turn it off in your notification settings.",
    blocks: [
      { p: "<strong>What you built</strong>" },
      { p: list(data.highlights) },
      { p: "<strong>Ideas for next week</strong>" },
      { p: list(data.nextSteps) },
      ...(data.stats.length ? [{ details: data.stats } as Block] : []),
      { button: { href: data.appUrl, label: "Keep building" } },
    ],
  });
}

/** A bulk export of the customer's apps is ready to download. */
export function exportReady(data: { count: number; url: string; expiresOn: string }, links?: EmailLinks): EmailContent {
  return render({
    subject: "Your Codaq apps are ready to download",
    preheader: `${data.count} app${data.count === 1 ? "" : "s"}, available until ${data.expiresOn}.`,
    heading: "Your export is ready",
    links,
    reason: "You received this because you asked Codaq to export your apps.",
    blocks: [
      { p: `We put ${data.count} app${data.count === 1 ? "" : "s"} in one folder for you.` },
      { button: { href: data.url, label: "Download your apps" } },
      { muted: `The link works until ${escapeHtml(data.expiresOn)}. You'll need to be signed in to Codaq.` },
    ],
  });
}

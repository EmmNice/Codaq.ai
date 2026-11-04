/**
 * Transactional email delivery via Amazon SES (SESv2), integrated with the Codaq email templates
 * in @codaq/core/email.
 *
 * Addresses (all @getcodaq.com):
 *   - noreply@: the From address for all automated mail (verification, resets, notifications).
 *   - support@ / security@ / billing@ / privacy@: set as Reply-To by category, so a customer's
 *     reply reaches the right forwarding alias. These are forwarding aliases configured at the
 *     DNS/mail provider (no incoming SES infrastructure needed, which keeps cost down).
 *
 * Safety: sending is OFF unless EMAIL_ENABLED=true and EMAIL_FROM is set, so development and any
 * stage whose domain isn't verified yet simply log the intent instead of sending. Delivery is
 * best-effort: an email failure never breaks the action that triggered it. Optional idempotency
 * keys prevent duplicate sends from retried events. Logs record status only: never the body,
 * tokens, or links, and the recipient is masked.
 */
import { SendEmailCommand, SESv2Client } from "@aws-sdk/client-sesv2";
import { LOGO_CONTENT_ID, LOGO_PNG_BASE64 } from "@codaq/core";
import { PutCommand } from "@aws-sdk/lib-dynamodb";
import { BRAND, type EmailContent, type EmailLinks } from "@codaq/core";
import { ddb, nowIso, ttlIn } from "./db.js";
import { env } from "./env.js";

const ses = new SESv2Client({});

export type EmailCategory = "support" | "security" | "billing" | "privacy" | "noreply";

interface EmailConfig {
  enabled: boolean;
  from: string;
  domain: string;
  configSet?: string;
}

function config(): EmailConfig {
  return {
    enabled: process.env.EMAIL_ENABLED === "true" && Boolean(process.env.EMAIL_FROM),
    from: process.env.EMAIL_FROM ?? `Codaq <noreply@${BRAND.domain}>`,
    domain: process.env.EMAIL_DOMAIN ?? BRAND.domain,
    configSet: process.env.EMAIL_CONFIG_SET,
  };
}

/** Public links the templates should use on this stage (dashboard + support address). */
export function emailLinks(): EmailLinks {
  const domain = config().domain;
  return { appUrl: env.publicSiteUrl, supportEmail: `support@${domain}`, assetsUrl: process.env.EMAIL_ASSETS_URL || env.publicSiteUrl };
}

/** The Reply-To alias a given category should route customer replies to. */
function replyTo(category: EmailCategory, domain: string): string | undefined {
  if (category === "noreply") return undefined;
  return `${category}@${domain}`;
}

function maskEmail(to: string): string {
  const [local, dom] = to.split("@");
  return `${(local ?? "").slice(0, 1)}***@${dom ?? ""}`;
}

/** Marks an idempotency key as sent; returns false if it was already sent. */
async function claimIdempotency(key: string): Promise<boolean> {
  try {
    await ddb.send(
      new PutCommand({
        TableName: env.tableName,
        Item: { PK: `EMAILSENT#${key}`, SK: "EMAIL", sentAt: nowIso(), ttl: ttlIn(7 * 86_400) },
        ConditionExpression: "attribute_not_exists(PK)",
      }),
    );
    return true;
  } catch {
    return false; // already sent (conditional failure) or a transient error; don't double-send
  }
}

export interface SendResult {
  sent: boolean;
  skipped?: "disabled" | "duplicate";
  messageId?: string;
}

/**
 * Sends a branded Codaq email. `category` sets the Reply-To alias. Pass `idempotencyKey` for events
 * that may be retried (e.g. a payment webhook) so the same notice isn't sent twice.
 */
export async function sendEmail(input: { to: string; content: EmailContent; category: EmailCategory; idempotencyKey?: string }): Promise<SendResult> {
  const cfg = config();
  const log = (status: string, extra: Record<string, unknown> = {}) =>
    console.log(JSON.stringify({ email: true, status, category: input.category, to: maskEmail(input.to), subject: input.content.subject, ...extra }));

  if (!cfg.enabled) {
    log("skipped_disabled");
    return { sent: false, skipped: "disabled" };
  }
  if (input.idempotencyKey && !(await claimIdempotency(input.idempotencyKey))) {
    log("skipped_duplicate");
    return { sent: false, skipped: "duplicate" };
  }
  try {
    const reply = replyTo(input.category, cfg.domain);
    // The logo travels inside the message (cid:) instead of being fetched from our site, so it
    // shows even where remote images are blocked or the site's domain isn't live yet.
    const html = input.content.html.replace(/src="[^"]*\/email\/codaq-mark\.png"/g, `src="cid:${LOGO_CONTENT_ID}"`);
    const inlineLogo = html.includes(`cid:${LOGO_CONTENT_ID}`);
    const res = await ses.send(
      new SendEmailCommand({
        FromEmailAddress: cfg.from,
        Destination: { ToAddresses: [input.to] },
        ReplyToAddresses: reply ? [reply] : undefined,
        ConfigurationSetName: cfg.configSet,
        Content: {
          Simple: {
            Subject: { Data: input.content.subject, Charset: "UTF-8" },
            Body: { Html: { Data: html, Charset: "UTF-8" }, Text: { Data: input.content.text, Charset: "UTF-8" } },
            Attachments: inlineLogo
              ? [{ FileName: "codaq.png", ContentType: "image/png", ContentDisposition: "INLINE", ContentId: LOGO_CONTENT_ID, ContentTransferEncoding: "BASE64", RawContent: Buffer.from(LOGO_PNG_BASE64, "base64") }]
              : undefined,
          },
        },
      }),
    );
    log("sent", { messageId: res.MessageId });
    return { sent: true, messageId: res.MessageId };
  } catch (e) {
    log("failed", { error: (e as Error).message });
    return { sent: false };
  }
}

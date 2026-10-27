/**
 * Console → Outreach: compose, preview, test and send personal plain-text emails to customers.
 * Every route needs `outreach:send` (Growth admins, super admins, or a per-person grant set by a
 * super admin), except managing who may send and as whom, which needs `staff:manage`.
 * Sending is refused until the sender's address is verified and the legal footer has an address.
 */
import { SendEmailCommand, SESv2Client } from "@aws-sdk/client-sesv2";
import { GetCommand, PutCommand, QueryCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { OUTREACH_EXAMPLE, OUTREACH_LIMITS, OUTREACH_STARTERS, OUTREACH_VARIABLES, renderOutreach, templateProblems, type OutreachSegment } from "@codaq/core";
import { z } from "zod";
import { ddb, newId, nowIso } from "../lib/db.js";
import { env } from "../lib/env.js";
import { HttpError } from "../lib/http.js";
import {
  campaignRecipients,
  createCampaign,
  enqueue,
  getCampaign,
  listCampaigns,
  previewAudience,
  renderFor,
  retryFailed,
  outreachSiteUrl,
  senderVerified,
  setCampaign,
  valuesFor,
  type OutreachSender,
  type RecipientStatus,
} from "../lib/outreach.js";
import { platformConfig } from "../lib/platform-config.js";
import { DAY, hit } from "../lib/rate.js";
import { Reason, staffAudit } from "./common.js";
import type { Staff } from "./rbac.js";
import { getStaffProfile } from "./staff-profile.js";

const ses = new SESv2Client({});

const Segment = z
  .object({
    plans: z.array(z.enum(["FREE", "PAYG", "PRO", "SCALE", "TEAM"])).max(5).optional(),
    signedUpMinDays: z.number().int().min(0).max(36_500).optional(),
    signedUpMaxDays: z.number().int().min(0).max(36_500).optional(),
    only: z.array(z.string().trim().min(3).max(254)).max(500).optional(),
  })
  .strict();
const Content = { subject: z.string().max(OUTREACH_LIMITS.subject), body: z.string().max(OUTREACH_LIMITS.body) };

export const TemplateBody = z.object({ id: z.string().max(40).optional(), name: z.string().trim().min(2).max(80), ...Content }).strict();
export const TemplateDeleteBody = z.object({ id: z.string().min(1).max(40) }).strict();
export const PreviewBody = z.object({ ...Content, segment: Segment }).strict();
export const TestBody = z.object(Content).strict();
export const CampaignBody = z.object({ ...Content, templateId: z.string().max(40).optional(), segment: Segment, reason: Reason, expectedRecipients: z.number().int().min(1) }).strict();
export const StaffOutreachBody = z
  .object({
    grant: z.boolean().optional(),
    sender: z.object({ name: z.string().trim().min(2).max(80), email: z.email().max(254), replyTo: z.email().max(254) }).strict().nullable().optional(),
    reason: Reason,
  })
  .strict();

const tplKey = (id: string) => ({ PK: `OUTREACH_TPL#${id}`, SK: "META" });

function contentOrThrow(subject: string, body: string) {
  const p = templateProblems(subject, body);
  if (p.length) throw new HttpError(400, "INVALID_TEMPLATE", p.join(" "));
}

/** The caller's sender identity, re-checked with the mail service. Throws a plain reason if they can't send. */
async function senderFor(staff: Staff): Promise<OutreachSender> {
  const s = (await getStaffProfile(staff.sub))?.outreachSender;
  if (!s) throw new HttpError(409, "NO_SENDER", "You don't have a sender identity yet. A super admin sets it in Outreach → Senders.");
  if (!(await senderVerified(s.email))) throw new HttpError(409, "SENDER_NOT_VERIFIED", `${s.email} isn't verified for sending yet. Verify the address or its domain in the mail service first.`);
  return { name: s.name, email: s.email, replyTo: s.replyTo, verified: true };
}

async function footerReady() {
  const policy = (await platformConfig()).outreach;
  if (!policy.postalAddress) throw new HttpError(409, "NO_POSTAL_ADDRESS", "Add the company's postal address in Platform settings → Outreach first. It goes in every email's footer, as the law requires.");
  return policy;
}

export async function outreachHome(staff: Staff) {
  const [profile, config, campaigns, tpls] = await Promise.all([
    getStaffProfile(staff.sub),
    platformConfig(),
    listCampaigns(30),
    ddb.send(new QueryCommand({ TableName: env.tableName, IndexName: "GSI2", KeyConditionExpression: "GSI2PK = :p", ExpressionAttributeValues: { ":p": "OUTREACH_TPLS" }, ScanIndexForward: false, Limit: 100 })),
  ]);
  const s = profile?.outreachSender;
  return {
    sender: s ? { ...s, verified: await senderVerified(s.email).catch(() => false) } : null,
    canSend: staff.perms.has("outreach:send"),
    canManage: staff.perms.has("staff:manage"),
    policy: config.outreach,
    variables: OUTREACH_VARIABLES,
    starters: OUTREACH_STARTERS,
    templates: (tpls.Items ?? []).map(({ PK: _p, SK: _s, GSI2PK: _g, GSI2SK: _k, ...t }) => t),
    campaigns: campaigns.map(({ body: _b, ...c }) => c),
  };
}

export async function saveTemplate(staff: Staff, b: z.infer<typeof TemplateBody>) {
  contentOrThrow(b.subject, b.body);
  const id = b.id ?? newId();
  const iso = nowIso();
  await ddb.send(new PutCommand({ TableName: env.tableName, Item: { ...tplKey(id), type: "OUTREACH_TEMPLATE", id, name: b.name, subject: b.subject, body: b.body, updatedBy: staff.email, updatedAt: iso, GSI2PK: "OUTREACH_TPLS", GSI2SK: `${iso}#${id}` } }));
  await staffAudit(staff, "OUTREACH_TEMPLATE_SAVED", id, { name: b.name });
  return { id };
}

export async function deleteTemplate(staff: Staff, b: z.infer<typeof TemplateDeleteBody>) {
  await ddb.send(new UpdateCommand({ TableName: env.tableName, Key: tplKey(b.id), UpdateExpression: "REMOVE GSI2PK, GSI2SK SET deletedAt = :t, deletedBy = :b", ConditionExpression: "attribute_exists(PK)", ExpressionAttributeValues: { ":t": nowIso(), ":b": staff.email } })).catch(() => {
    throw new HttpError(404, "NOT_FOUND", "That template doesn't exist.");
  });
  await staffAudit(staff, "OUTREACH_TEMPLATE_DELETED", b.id, {});
  return { deleted: true };
}

/** Audience size, a few customers in it, and their emails exactly as they'd be sent. */
export async function previewOutreach(staff: Staff, b: z.infer<typeof PreviewBody>) {
  const problems = templateProblems(b.subject, b.body);
  const profile = await getStaffProfile(staff.sub);
  const sender = profile?.outreachSender ?? { name: staff.name ?? "Codaq team", email: "", replyTo: staff.email };
  const audience = await previewAudience(b.segment as OutreachSegment);
  const policy = (await platformConfig()).outreach;
  // Nobody matches (or a brand-new stage): still show the email, filled in for an example customer.
  const people = audience.sample.length ? audience.sample : [{ sub: "example", email: "ada@example.com", name: OUTREACH_EXAMPLE.name, customerId: OUTREACH_EXAMPLE.customerId, plan: OUTREACH_EXAMPLE.plan, company: OUTREACH_EXAMPLE.company }];
  const samples = problems.length ? [] : await Promise.all(people.map(async (p) => ({ to: p.email, example: !audience.sample.length, ...(await renderFor({ id: "preview", subject: b.subject, body: b.body, sender }, p)) })));
  return {
    problems,
    blockers: await sendBlockers(profile?.outreachSender, policy.postalAddress),
    audience: { count: Math.min(audience.count, policy.maxRecipientsPerCampaign), matched: audience.count, complete: audience.complete, excluded: audience.excluded, cappedAt: audience.count > policy.maxRecipientsPerCampaign ? policy.maxRecipientsPerCampaign : null, customers: audience.scanned },
    samples: samples.map(({ unsubscribeUrl: _u, ...s }) => s),
  };
}

/** What still stops this person from sending, in plain words (empty when they can send). */
async function sendBlockers(sender: { email: string } | undefined, postalAddress: string): Promise<string[]> {
  const out: string[] = [];
  if (!sender) out.push("You don't have a sender identity yet: a super admin sets it in Outreach → Senders & access.");
  else if (!(await senderVerified(sender.email).catch(() => false))) out.push(`${sender.email} isn't verified for sending yet: its domain needs its email DNS records (DKIM) set up.`);
  if (!postalAddress) out.push("The company's postal address is missing: add it in Platform settings → Outreach.");
  return out;
}

/** Sends the email to the caller's own reply-to inbox, rendered with their own details. */
export async function testOutreach(staff: Staff, b: z.infer<typeof TestBody>) {
  contentOrThrow(b.subject, b.body);
  const sender = await senderFor(staff);
  const policy = await footerReady();
  if ((await hit("OUTREACH_TEST", staff.sub, DAY)) > 30) throw new HttpError(429, "RATE_LIMITED", "That's a lot of test emails today. Try again tomorrow.");
  const me = { sub: staff.sub, email: sender.replyTo, name: staff.name ?? sender.name, customerId: "cdq_example123", plan: "PRO" };
  const site = await outreachSiteUrl();
  const mail = renderOutreach(b, valuesFor(me, sender, site), policy, `${site}/unsubscribe?t=test`);
  const r = await ses.send(
    new SendEmailCommand({
      FromEmailAddress: `"${sender.name.replace(/["\\\r\n]/g, "")}" <${sender.email}>`,
      Destination: { ToAddresses: [sender.replyTo] },
      ReplyToAddresses: [sender.replyTo],
      Content: { Simple: { Subject: { Data: `[Test] ${mail.subject}`, Charset: "UTF-8" }, Body: { Text: { Data: mail.text, Charset: "UTF-8" } } } },
    }),
  );
  await staffAudit(staff, "OUTREACH_TEST_SENT", sender.replyTo, { subject: b.subject });
  return { sentTo: sender.replyTo, messageId: r.MessageId };
}

export async function startCampaign(staff: Staff, b: z.infer<typeof CampaignBody>) {
  contentOrThrow(b.subject, b.body);
  const sender = await senderFor(staff);
  const policy = await footerReady();
  const audience = await previewAudience(b.segment as OutreachSegment);
  const count = Math.min(audience.count, policy.maxRecipientsPerCampaign);
  if (!count) throw new HttpError(400, "EMPTY_AUDIENCE", "No customers match this audience (people who opted out are always left out).");
  // The sender confirmed a number in the composer: if the audience grew a lot since, ask again.
  if (count > Math.ceil(b.expectedRecipients * 1.1) + 5) throw new HttpError(409, "AUDIENCE_CHANGED", `This audience is now ${count} customers, not ${b.expectedRecipients}. Preview again and confirm.`);
  const campaign = await createCampaign({ createdBy: { sub: staff.sub, email: staff.email, name: staff.name ?? staff.email }, sender, subject: b.subject, body: b.body, templateId: b.templateId, segment: b.segment as OutreachSegment });
  try {
    await enqueue([{ t: "expand", c: campaign.id }]);
  } catch (e) {
    await setCampaign(campaign.id, { status: "failed", note: "Couldn't queue the campaign. Nothing was sent." });
    throw e;
  }
  await staffAudit(staff, "OUTREACH_CAMPAIGN_STARTED", campaign.id, { reason: b.reason, recipients: count, subject: b.subject, segment: b.segment, from: sender.email });
  return { campaign: { id: campaign.id, status: campaign.status, recipients: count } };
}

export async function campaignDetail(id: string, status?: string) {
  const c = await getCampaign(id);
  if (!c) throw new HttpError(404, "NOT_FOUND", "That campaign doesn't exist.");
  const s = (["queued", "sending", "sent", "failed", "skipped", "retry"] as const).includes(status as never) ? (status as RecipientStatus) : undefined;
  const { recipients } = await campaignRecipients(id, s);
  return { campaign: c, recipients: (recipients as unknown as Record<string, unknown>[]).map(({ PK: _p, SK: _s, ttl: _t, ...r }) => r) };
}

export async function retryCampaign(staff: Staff, id: string, reason: string) {
  const c = await getCampaign(id);
  if (!c) throw new HttpError(404, "NOT_FOUND", "That campaign doesn't exist.");
  if (c.status === "cancelled") throw new HttpError(409, "CANCELLED", "This campaign was cancelled.");
  const n = await retryFailed(id);
  await staffAudit(staff, "OUTREACH_CAMPAIGN_RETRIED", id, { reason, recipients: n });
  return { requeued: n };
}

export async function cancelCampaign(staff: Staff, id: string, reason: string) {
  const c = await getCampaign(id);
  if (!c) throw new HttpError(404, "NOT_FOUND", "That campaign doesn't exist.");
  if (c.status === "done" || c.status === "cancelled") throw new HttpError(409, "FINISHED", "This campaign has already finished.");
  await setCampaign(id, { status: "cancelled", note: `Cancelled by ${staff.email}: ${reason}` });
  await staffAudit(staff, "OUTREACH_CAMPAIGN_CANCELLED", id, { reason });
  return { cancelled: true };
}

/** Staff list for Senders & access (super admins). */
export async function outreachStaff() {
  const r = await ddb.send(new QueryCommand({ TableName: env.tableName, IndexName: "GSI2", KeyConditionExpression: "GSI2PK = :p", ExpressionAttributeValues: { ":p": "STAFFPROFILES" }, Limit: 200 }));
  return {
    staff: (r.Items ?? []).map((i) => ({ sub: String(i.sub), email: String(i.email ?? ""), fullName: String(i.fullName ?? ""), outreachGrant: i.outreachGrant === true, outreachSender: i.outreachSender ?? null })),
  };
}

export async function setStaffOutreach(staff: Staff, sub: string, b: z.infer<typeof StaffOutreachBody>) {
  const existing = (await ddb.send(new GetCommand({ TableName: env.tableName, Key: { PK: `STAFF#${sub}`, SK: "PROFILE" } }))).Item;
  if (!existing) throw new HttpError(404, "NOT_FOUND", "No staff member with that ID.");
  const sets: string[] = ["updatedAt = :u"];
  const values: Record<string, unknown> = { ":u": nowIso() };
  const removes: string[] = [];
  let verified: boolean | undefined;
  if (b.grant !== undefined) {
    sets.push("outreachGrant = :g");
    values[":g"] = b.grant;
  }
  if (b.sender === null) removes.push("outreachSender");
  else if (b.sender) {
    verified = await senderVerified(b.sender.email);
    sets.push("outreachSender = :s");
    values[":s"] = { ...b.sender, email: b.sender.email.toLowerCase(), replyTo: b.sender.replyTo.toLowerCase(), verified, checkedAt: nowIso() };
  }
  await ddb.send(new UpdateCommand({ TableName: env.tableName, Key: { PK: `STAFF#${sub}`, SK: "PROFILE" }, UpdateExpression: `SET ${sets.join(", ")}${removes.length ? ` REMOVE ${removes.join(", ")}` : ""}`, ExpressionAttributeValues: values }));
  await staffAudit(staff, "OUTREACH_ACCESS_CHANGED", sub, { reason: b.reason, grant: b.grant, sender: b.sender === null ? "removed" : b.sender ? { ...b.sender, verified } : undefined });
  return { updated: true, ...(verified !== undefined ? { senderVerified: verified } : {}) };
}

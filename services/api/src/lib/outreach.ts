/**
 * Outreach: personal plain-text emails staff send to customers from the Console.
 *
 * Data (single table, see docs/outreach.md):
 *   STAFF#<sub> / PROFILE           + outreachSender { name, email, replyTo, verified }, outreachGrant
 *   OUTREACH_TPL#<id> / META        template { name, subject, body }            GSI2 OUTREACH_TPLS
 *   OUTREACH#<id> / META            campaign { sender, segment, subject, body, status, counts } GSI2 OUTREACH_CAMPAIGNS
 *   OUTREACH#<id> / R#<sub>         one recipient's log { email, status, messageId, error, attempts }
 *   OUTREACH_UNSUB#<emailHash> / UNSUB   the customer unsubscribed from outreach
 *
 * Flow: the admin API saves the campaign and queues one "expand" message; the worker
 * (jobs/outreach.ts) pages through customers, writes a recipient row for each one in the audience
 * and queues a "send" per recipient; each send claims its row (so it's sent at most once),
 * renders the email for that customer, checks opt-outs and limits again, and sends with SES.
 */
import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { SendMessageBatchCommand, SQSClient } from "@aws-sdk/client-sqs";
import { GetEmailIdentityCommand, SendEmailCommand, SESv2Client } from "@aws-sdk/client-sesv2";
import { GetCommand, PutCommand, QueryCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { EMAIL_TOPICS, excludedBecause, firstNameOf, isPromotional, notificationPrefs, PLANS, renderOutreach, topicsOff, type EmailCategory, type EmailStyle, type OutreachCandidate, type OutreachCta, type OutreachFooter, type OutreachSegment, type OutreachVariable, type PlanId } from "@codaq/core";
import { ddb, newId, nowIso, ttlIn } from "./db.js";
import { env } from "./env.js";
import { platformConfig } from "./platform-config.js";
import { DAY, hit } from "./rate.js";
import { appSecret } from "./secrets.js";

const ses = new SESv2Client({});
const sqs = new SQSClient({});

export interface OutreachSender {
  /** Shown as the From name, e.g. "Michael Okafor". */
  name: string;
  /** From address on a domain or address verified for sending. */
  email: string;
  /** Where customer replies go: the staff member's real inbox. */
  replyTo: string;
  verified?: boolean;
  checkedAt?: string;
}

export interface Campaign {
  id: string;
  createdBy: { sub: string; email: string; name: string };
  sender: OutreachSender;
  subject: string;
  body: string;
  /** A promotional topic (customers can opt out) or "important" (always delivered). Older campaigns: "tips". */
  category?: EmailCategory;
  /** "personal" plain note from a person (default), or a branded "announcement" from Codaq. */
  style?: EmailStyle;
  heading?: string;
  cta?: OutreachCta | null;
  templateId?: string;
  segment: OutreachSegment;
  status: "queued" | "expanding" | "sending" | "done" | "cancelled" | "failed";
  counts: { audience: number; sent: number; failed: number; skipped: number };
  createdAt: string;
  updatedAt: string;
  note?: string;
}

export type RecipientStatus = "queued" | "sending" | "sent" | "failed" | "skipped";
export interface RecipientLog {
  sub: string;
  email: string;
  status: RecipientStatus;
  messageId?: string;
  error?: string;
  reason?: string;
  attempts: number;
  updatedAt: string;
}

const campaignKey = (id: string) => ({ PK: `OUTREACH#${id}`, SK: "META" });
const recipientKey = (id: string, sub: string) => ({ PK: `OUTREACH#${id}`, SK: `R#${sub}` });
const emailHash = (email: string) => createHash("sha256").update(email.trim().toLowerCase()).digest("hex").slice(0, 32);
const unsubKey = (email: string) => ({ PK: `OUTREACH_UNSUB#${emailHash(email)}`, SK: "UNSUB" });
/**
 * Where outreach links point. getcodaq.com (the stage's public address) whenever it actually serves
 * the Codaq site, checked every 10 minutes, so links switch over by themselves the day the domain
 * goes live; until then, the address the site is served on now (OUTREACH_SITE_URL).
 */
let siteCache: { at: number; url: string } | null = null;
export async function outreachSiteUrl(): Promise<string> {
  const primary = env.publicSiteUrl.replace(/\/$/, "");
  const fallback = (process.env.OUTREACH_SITE_URL || primary).replace(/\/$/, "");
  if (primary === fallback) return primary;
  if (siteCache && Date.now() - siteCache.at < 600_000) return siteCache.url;
  let live = false;
  try {
    const r = await fetch(`${primary}/config.json`, { signal: AbortSignal.timeout(3000), cache: "no-store" });
    live = r.ok && typeof ((await r.json()) as { httpApiUrl?: unknown }).httpApiUrl === "string";
  } catch {
    live = false;
  }
  siteCache = { at: Date.now(), url: live ? primary : fallback };
  return siteCache.url;
}
/** For tests. */
export const resetSiteCache = () => void (siteCache = null);
export const outreachQueueUrl = () => `https://sqs.${process.env.AWS_REGION ?? "us-east-1"}.amazonaws.com/${env.required("OUTREACH_ACCOUNT_ID")}/${env.required("OUTREACH_QUEUE_NAME")}`;

// ── Sender identity ───────────────────────────────────────────────────────────────

/** Whether SES may send as this address: the address itself or its domain is verified. */
export async function senderVerified(email: string): Promise<boolean> {
  const domain = email.split("@")[1] ?? "";
  for (const id of [email.toLowerCase(), domain.toLowerCase()]) {
    try {
      const r = await ses.send(new GetEmailIdentityCommand({ EmailIdentity: id }));
      if (r.VerifiedForSendingStatus) return true;
    } catch (e) {
      if ((e as { name?: string }).name !== "NotFoundException") throw e;
    }
  }
  return false;
}

// ── Unsubscribe links ──────────────────────────────────────────────────────────────

async function unsubKeyBytes(): Promise<Buffer> {
  return createHmac("sha256", (await appSecret()).signupHmacKey).update("codaq-outreach-unsubscribe-v1").digest();
}

/** A link token naming the customer and campaign, signed so it can't be forged or edited. */
export async function unsubscribeToken(sub: string, campaignId: string): Promise<string> {
  const payload = Buffer.from(JSON.stringify({ s: sub, c: campaignId })).toString("base64url");
  const sig = createHmac("sha256", await unsubKeyBytes()).update(payload).digest("base64url").slice(0, 32);
  return `${payload}.${sig}`;
}

export async function readUnsubscribeToken(token: string): Promise<{ sub: string; campaignId: string } | null> {
  const [payload, sig] = token.split(".");
  if (!payload || !sig || token.length > 400) return null;
  const want = createHmac("sha256", await unsubKeyBytes()).update(payload).digest("base64url").slice(0, 32);
  if (want.length !== sig.length || !timingSafeEqual(Buffer.from(want), Buffer.from(sig))) return null;
  try {
    const v = JSON.parse(Buffer.from(payload, "base64url").toString()) as { s?: string; c?: string };
    return v.s && v.c ? { sub: v.s, campaignId: v.c } : null;
  } catch {
    return null;
  }
}

/**
 * Records an unsubscribe. "topic": only this campaign's topic (what a mail app's one-click
 * unsubscribe means); "all": every promotional email (the unsubscribe record is kept by email,
 * so it holds even if the account is recreated). Important notices are never affected.
 */
export async function unsubscribe(sub: string, campaignId: string, scope: "topic" | "all" = "all"): Promise<{ ok: boolean; topic?: string; scope: "topic" | "all" }> {
  const p = (await ddb.send(new GetCommand({ TableName: env.tableName, Key: { PK: `USER#${sub}`, SK: "PROFILE" }, ProjectionExpression: "email, notificationPrefs" }))).Item;
  if (!p?.email) return { ok: false, scope };
  const c = await getCampaign(campaignId);
  const topic = c && isPromotional(c.category ?? "tips") ? (c.category ?? "tips") : undefined;
  const prefs = notificationPrefs(p.notificationPrefs as never);
  if (scope === "topic" && topic) prefs.topics[topic as keyof typeof prefs.topics] = false;
  else {
    prefs.promoEmails = false;
    await ddb.send(new PutCommand({ TableName: env.tableName, Item: { ...unsubKey(String(p.email)), type: "OUTREACH_UNSUB", sub, campaignId, at: nowIso() } }));
  }
  await ddb.send(new UpdateCommand({ TableName: env.tableName, Key: { PK: `USER#${sub}`, SK: "PROFILE" }, UpdateExpression: "SET notificationPrefs = :n, updatedAt = :u", ConditionExpression: "attribute_exists(PK)", ExpressionAttributeValues: { ":n": prefs, ":u": nowIso() } })).catch(() => undefined);
  await ddb.send(new UpdateCommand({ TableName: env.tableName, Key: campaignKey(campaignId), UpdateExpression: "ADD unsubscribed :one", ConditionExpression: "attribute_exists(PK)", ExpressionAttributeValues: { ":one": 1 } })).catch(() => undefined);
  return { ok: true, topic: scope === "topic" ? topic : undefined, scope: scope === "topic" && topic ? "topic" : "all" };
}

/** What the unsubscribe page shows: the topic of the email the link came from. */
export async function unsubscribeContext(campaignId: string): Promise<{ topic: string | null; topicLabel: string | null }> {
  const c = await getCampaign(campaignId);
  const t = c && isPromotional(c.category ?? "tips") ? (c.category ?? "tips") : null;
  return { topic: t, topicLabel: t ? EMAIL_TOPICS[t as keyof typeof EMAIL_TOPICS].label : null };
}

export async function isUnsubscribed(email: string): Promise<boolean> {
  return Boolean((await ddb.send(new GetCommand({ TableName: env.tableName, Key: unsubKey(email) }))).Item);
}

// ── Audience ───────────────────────────────────────────────────────────────────────

type ProfileRow = { sub: string; email?: string; plan?: string; status?: string; createdAt?: string; customerId?: string; name?: string; company?: string; notificationPrefs?: Record<string, unknown> };

export function candidateOf(p: ProfileRow, unsubscribed = false): OutreachCandidate {
  const prefs = notificationPrefs(p.notificationPrefs as never);
  return { sub: p.sub, email: String(p.email ?? ""), plan: p.plan, status: p.status, createdAt: p.createdAt, customerId: p.customerId, optedOut: unsubscribed || !prefs.promoEmails, topicsOff: topicsOff(p.notificationPrefs as never) };
}

/** One page of customer profiles (newest first), as stored for the console's customer list. */
export async function customerPage(cursor?: Record<string, unknown>, limit = 100) {
  const r = await ddb.send(
    new QueryCommand({
      TableName: env.tableName,
      IndexName: "GSI2",
      KeyConditionExpression: "GSI2PK = :p",
      ExpressionAttributeValues: { ":p": "USERS" },
      ExclusiveStartKey: cursor,
      Limit: limit,
    }),
  );
  return { rows: (r.Items ?? []) as ProfileRow[], next: r.LastEvaluatedKey ?? null };
}

/** Counts the audience and returns a few customers in it (the composer's preview). */
export async function previewAudience(segment: OutreachSegment, maxScan = 5000, category: EmailCategory = "tips") {
  let cursor: Record<string, unknown> | undefined;
  let scanned = 0;
  let count = 0;
  const sample: ProfileRow[] = [];
  const excluded: Record<string, number> = {};
  do {
    const page = await customerPage(cursor, 200);
    for (const p of page.rows) {
      const why = excludedBecause(candidateOf(p, p.email ? await isUnsubscribed(String(p.email)) : false), segment, Date.now(), category);
      if (why) excluded[why] = (excluded[why] ?? 0) + 1;
      else {
        count++;
        if (sample.length < 3) sample.push(p);
      }
    }
    scanned += page.rows.length;
    cursor = page.next ?? undefined;
  } while (cursor && scanned < maxScan);
  return { count, sample, excluded, complete: !cursor, scanned };
}

// ── Rendering ──────────────────────────────────────────────────────────────────────

export function valuesFor(p: ProfileRow, sender: OutreachSender, siteUrl: string): Partial<Record<OutreachVariable, string>> {
  return {
    first_name: firstNameOf(p.name ?? ""),
    full_name: p.name ?? "",
    user_id: p.customerId ?? "",
    company_name: p.company ?? "",
    plan_name: PLANS[(p.plan as PlanId) ?? "FREE"]?.name ?? "",
    sender_name: sender.name,
    sender_first_name: firstNameOf(sender.name),
    app_url: siteUrl,
  };
}

/** The address announcements come from: news@ on the platform's own email domain, unless staff set one. */
export function announcementSender(policy: { announcementFrom?: string }): OutreachSender {
  const domain = process.env.EMAIL_DOMAIN || "getcodaq.com";
  const email = policy.announcementFrom || `news@${domain}`;
  return { name: "Codaq", email, replyTo: `support@${domain}` };
}

export async function renderFor(c: Pick<Campaign, "id" | "subject" | "body" | "sender" | "category" | "style" | "heading" | "cta">, p: ProfileRow) {
  const [policy, site] = await Promise.all([platformConfig().then((x) => x.outreach), outreachSiteUrl()]);
  const category = c.category ?? "tips";
  const preferencesUrl = `${site}/settings?tab=notifications`;
  const url = `${site}/unsubscribe?t=${encodeURIComponent(await unsubscribeToken(p.sub, c.id))}`;
  const footer: OutreachFooter = isPromotional(category) ? { kind: "promotional", topic: category, unsubscribeUrl: url, preferencesUrl } : { kind: "important", preferencesUrl };
  const links = { appUrl: site, supportEmail: `support@${process.env.EMAIL_DOMAIN || "getcodaq.com"}`, assetsUrl: process.env.EMAIL_ASSETS_URL || site };
  return { ...renderOutreach({ subject: c.subject, body: c.body, style: c.style, heading: c.heading, cta: c.cta }, valuesFor(p, c.sender, site), policy, footer, links), unsubscribeUrl: isPromotional(category) ? url : null };
}

// ── Campaign records ───────────────────────────────────────────────────────────────

export async function createCampaign(c: Omit<Campaign, "id" | "status" | "counts" | "createdAt" | "updatedAt">): Promise<Campaign> {
  const iso = nowIso();
  const campaign: Campaign = { ...c, id: newId(), status: "queued", counts: { audience: 0, sent: 0, failed: 0, skipped: 0 }, createdAt: iso, updatedAt: iso };
  await ddb.send(new PutCommand({ TableName: env.tableName, Item: { ...campaignKey(campaign.id), type: "OUTREACH_CAMPAIGN", ...campaign, GSI2PK: "OUTREACH_CAMPAIGNS", GSI2SK: `${iso}#${campaign.id}` } }));
  return campaign;
}

export async function getCampaign(id: string): Promise<Campaign | null> {
  return ((await ddb.send(new GetCommand({ TableName: env.tableName, Key: campaignKey(id), ConsistentRead: true }))).Item as Campaign | undefined) ?? null;
}

export async function listCampaigns(limit = 30): Promise<Campaign[]> {
  const r = await ddb.send(new QueryCommand({ TableName: env.tableName, IndexName: "GSI2", KeyConditionExpression: "GSI2PK = :p", ExpressionAttributeValues: { ":p": "OUTREACH_CAMPAIGNS" }, ScanIndexForward: false, Limit: limit }));
  return (r.Items ?? []) as Campaign[];
}

export async function campaignRecipients(id: string, status?: RecipientStatus, cursor?: Record<string, unknown>) {
  const r = await ddb.send(
    new QueryCommand({
      TableName: env.tableName,
      KeyConditionExpression: "PK = :p AND begins_with(SK, :r)",
      ...(status ? { FilterExpression: "#s = :s" } : {}),
      ExpressionAttributeNames: status ? { "#s": "status" } : undefined,
      ExpressionAttributeValues: { ":p": `OUTREACH#${id}`, ":r": "R#", ...(status ? { ":s": status } : {}) },
      ExclusiveStartKey: cursor,
      Limit: 200,
    }),
  );
  return { recipients: (r.Items ?? []) as RecipientLog[], next: r.LastEvaluatedKey ?? null };
}

export async function setCampaign(id: string, fields: Partial<Pick<Campaign, "status" | "note">>, add?: Partial<Campaign["counts"]>) {
  const names: Record<string, string> = { "#u": "updatedAt" };
  const values: Record<string, unknown> = { ":u": nowIso() };
  const sets = ["#u = :u"];
  for (const [k, v] of Object.entries(fields)) {
    names[`#${k}`] = k;
    values[`:${k}`] = v;
    sets.push(`#${k} = :${k}`);
  }
  const adds = Object.entries(add ?? {}).filter(([, v]) => v);
  for (const [k, v] of adds) values[`:c_${k}`] = v;
  if (adds.length) names["#c"] = "counts";
  await ddb.send(
    new UpdateCommand({
      TableName: env.tableName,
      Key: campaignKey(id),
      UpdateExpression: `SET ${sets.join(", ")}${adds.length ? `, ${adds.map(([k]) => `#c.${k} = #c.${k} + :c_${k}`).join(", ")}` : ""}`,
      ExpressionAttributeNames: names,
      ExpressionAttributeValues: values,
    }),
  );
}

// ── Queue ──────────────────────────────────────────────────────────────────────────

export type OutreachMessage = { t: "expand"; c: string; cursor?: Record<string, unknown>; seen?: number } | { t: "send"; c: string; sub: string };

export async function enqueue(messages: OutreachMessage[]) {
  for (let i = 0; i < messages.length; i += 10) {
    const batch = messages.slice(i, i + 10);
    const r = await sqs.send(new SendMessageBatchCommand({ QueueUrl: outreachQueueUrl(), Entries: batch.map((m, j) => ({ Id: String(j), MessageBody: JSON.stringify(m) })) }));
    if (r.Failed?.length) throw new Error(`queueing failed for ${r.Failed.length} message(s): ${r.Failed[0]?.Message ?? ""}`);
  }
}

// ── Expand and send (worker) ───────────────────────────────────────────────────────

/** Writes the recipient rows for one page of customers and queues their sends. */
export async function expandPage(id: string, cursor: Record<string, unknown> | undefined, seen: number) {
  const c = await getCampaign(id);
  if (!c || c.status === "cancelled" || c.status === "done") return { next: null };
  const policy = (await platformConfig()).outreach;
  if (c.status === "queued") await setCampaign(id, { status: "expanding" });
  const page = await customerPage(cursor, 100);
  const sends: OutreachMessage[] = [];
  let added = 0;
  for (const p of page.rows) {
    if (seen + added >= policy.maxRecipientsPerCampaign) break;
    if (excludedBecause(candidateOf(p, p.email ? await isUnsubscribed(String(p.email)) : false), c.segment, Date.now(), c.category ?? "tips")) continue;
    try {
      await ddb.send(
        new PutCommand({
          TableName: env.tableName,
          Item: { ...recipientKey(id, p.sub), type: "OUTREACH_RECIPIENT", sub: p.sub, email: p.email, status: "queued", attempts: 0, updatedAt: nowIso(), ttl: ttlIn(400 * 86400) },
          ConditionExpression: "attribute_not_exists(PK)",
        }),
      );
    } catch (e) {
      if ((e as { name?: string }).name === "ConditionalCheckFailedException") continue; // a retried page
      throw e;
    }
    sends.push({ t: "send", c: id, sub: p.sub });
    added++;
  }
  await enqueue(sends);
  await setCampaign(id, {}, { audience: added });
  const capped = seen + added >= policy.maxRecipientsPerCampaign;
  if (page.next && !capped) return { next: { t: "expand", c: id, cursor: page.next, seen: seen + added } as OutreachMessage };
  await setCampaign(id, { status: "sending", ...(capped ? { note: `Stopped at the limit of ${policy.maxRecipientsPerCampaign} recipients per campaign.` } : {}) });
  await finishIfComplete(id);
  return { next: null };
}

/** Errors a later attempt won't fix: the recipient is marked failed straight away. */
const PERMANENT = new Set(["MessageRejected", "MailFromDomainNotVerifiedException", "AccountSuspendedException", "SendingPausedException", "BadRequestException", "NotFoundException"]);

export class RetryableSendError extends Error {}

/** Sends one recipient's email. Safe to retry: a row that's already sent is never sent again. */
export async function sendOne(id: string, sub: string, attemptMax = 3): Promise<RecipientStatus> {
  const key = recipientKey(id, sub);
  // Claim the row: only queued (or a failed attempt still under the limit) moves to sending.
  let row: RecipientLog;
  try {
    row = (
      await ddb.send(
        new UpdateCommand({
          TableName: env.tableName,
          Key: key,
          UpdateExpression: "SET #s = :sending, updatedAt = :u ADD attempts :one",
          ConditionExpression: "#s = :queued OR (#s = :retry AND attempts < :max)",
          ExpressionAttributeNames: { "#s": "status" },
          ExpressionAttributeValues: { ":sending": "sending", ":queued": "queued", ":retry": "retry", ":max": attemptMax, ":one": 1, ":u": nowIso() },
          ReturnValues: "ALL_NEW",
        }),
      )
    ).Attributes as RecipientLog;
  } catch (e) {
    if ((e as { name?: string }).name === "ConditionalCheckFailedException") return "skipped"; // already handled
    throw e;
  }
  const finish = async (status: RecipientStatus, fields: Partial<RecipientLog>, count: keyof Campaign["counts"]) => {
    await ddb.send(
      new UpdateCommand({
        TableName: env.tableName,
        Key: key,
        UpdateExpression: `SET #s = :s, updatedAt = :u${Object.keys(fields).map((k) => `, ${k} = :${k}`).join("")}`,
        ExpressionAttributeNames: { "#s": "status" },
        ExpressionAttributeValues: { ":s": status, ":u": nowIso(), ...Object.fromEntries(Object.entries(fields).map(([k, v]) => [`:${k}`, v])) },
      }),
    );
    await setCampaign(id, {}, { [count]: 1 });
    await finishIfComplete(id);
    return status;
  };
  const c = await getCampaign(id);
  if (!c || c.status === "cancelled") return finish("skipped", { reason: "campaign cancelled" }, "skipped");
  const p = (await ddb.send(new GetCommand({ TableName: env.tableName, Key: { PK: `USER#${sub}`, SK: "PROFILE" } }))).Item as ProfileRow | undefined;
  // Checked again at send time: an opt-out, ban or deletion after the campaign was queued wins.
  const category = c.category ?? "tips";
  const why = p ? excludedBecause(candidateOf(p, await isUnsubscribed(String(p.email ?? row.email))), { ...c.segment, only: undefined, plans: undefined, signedUpMaxDays: undefined, signedUpMinDays: undefined }, Date.now(), category) : "account deleted";
  if (why) return finish("skipped", { reason: why }, "skipped");
  // Promotional email per customer is capped per week (customers stay happy, providers keep trusting us).
  if (isPromotional(category)) {
    const cap = (await platformConfig()).outreach.maxPromoPerCustomerPerWeek;
    if ((await hit("OUTREACH_PROMO", sub, 7 * DAY)) > cap) return finish("skipped", { reason: `already got ${cap} promotional emails this week` }, "skipped");
  }
  if (!(await senderVerified(c.sender.email))) return finish("failed", { error: `The sender address ${c.sender.email} isn't verified for sending.` }, "failed");
  const policy = (await platformConfig()).outreach;
  if ((await hit("OUTREACH_SENDER", c.createdBy.sub, DAY)) > policy.maxPerSenderPerDay) {
    return finish("failed", { error: `Daily limit of ${policy.maxPerSenderPerDay} outreach emails per sender reached.` }, "failed");
  }
  const mail = await renderFor(c, p!);
  const oneClick = mail.unsubscribeUrl && process.env.OUTREACH_UNSUBSCRIBE_URL ? `${process.env.OUTREACH_UNSUBSCRIBE_URL}?t=${encodeURIComponent(await unsubscribeToken(sub, id))}&scope=topic` : mail.unsubscribeUrl;
  try {
    const r = await ses.send(
      new SendEmailCommand({
        FromEmailAddress: `"${c.sender.name.replace(/["\\\r\n]/g, "")}" <${c.sender.email}>`,
        Destination: { ToAddresses: [String(p!.email)] },
        ReplyToAddresses: [c.sender.replyTo],
        ConfigurationSetName: process.env.EMAIL_CONFIG_SET && c.sender.email.endsWith(`@${process.env.EMAIL_DOMAIN}`) ? process.env.EMAIL_CONFIG_SET : undefined,
        Content: {
          Simple: {
            Subject: { Data: mail.subject, Charset: "UTF-8" },
            Body: { Text: { Data: mail.text, Charset: "UTF-8" }, Html: { Data: mail.html, Charset: "UTF-8" } },
            // One-click unsubscribe (Gmail, Apple Mail, Outlook) on promotional email only.
            Headers: oneClick
              ? [
                  { Name: "List-Unsubscribe", Value: `<${oneClick}>` },
                  { Name: "List-Unsubscribe-Post", Value: "List-Unsubscribe=One-Click" },
                ]
              : undefined,
          },
        },
        EmailTags: [{ Name: "kind", Value: "outreach" }, { Name: "category", Value: category }, { Name: "campaign", Value: id.replace(/[^\w-]/g, "") }],
      }),
    );
    return finish("sent", { messageId: r.MessageId ?? "" }, "sent");
  } catch (e) {
    const name = (e as { name?: string }).name ?? "Error";
    const msg = `${name}: ${String((e as Error).message ?? "").slice(0, 300)}`;
    if (!PERMANENT.has(name) && (row.attempts ?? 1) < attemptMax) {
      await ddb.send(new UpdateCommand({ TableName: env.tableName, Key: key, UpdateExpression: "SET #s = :r, #e = :e, updatedAt = :u", ExpressionAttributeNames: { "#s": "status", "#e": "error" }, ExpressionAttributeValues: { ":r": "retry", ":e": msg, ":u": nowIso() } }));
      throw new RetryableSendError(msg); // the queue redelivers it
    }
    return finish("failed", { error: msg }, "failed");
  }
}

/** Marks the campaign done once every recipient has been sent, skipped or failed. */
export async function finishIfComplete(id: string) {
  const c = await getCampaign(id);
  if (!c || c.status !== "sending") return;
  const handled = c.counts.sent + c.counts.failed + c.counts.skipped;
  if (handled < c.counts.audience) return;
  await ddb
    .send(new UpdateCommand({ TableName: env.tableName, Key: campaignKey(id), UpdateExpression: "SET #s = :d, finishedAt = :t", ConditionExpression: "#s = :sending", ExpressionAttributeNames: { "#s": "status" }, ExpressionAttributeValues: { ":d": "done", ":t": nowIso(), ":sending": "sending" } }))
    .catch(() => undefined);
}

/** Puts failed recipients back on the queue (Console "Retry failed"). */
export async function retryFailed(id: string): Promise<number> {
  let cursor: Record<string, unknown> | undefined;
  let n = 0;
  do {
    const page = await campaignRecipients(id, "failed", cursor);
    const sends: OutreachMessage[] = [];
    for (const r of page.recipients) {
      await ddb.send(new UpdateCommand({ TableName: env.tableName, Key: recipientKey(id, r.sub), UpdateExpression: "SET #s = :q, attempts = :z", ConditionExpression: "#s = :f", ExpressionAttributeNames: { "#s": "status" }, ExpressionAttributeValues: { ":q": "queued", ":z": 0, ":f": "failed" } }));
      sends.push({ t: "send", c: id, sub: r.sub });
    }
    await enqueue(sends);
    n += sends.length;
    cursor = page.next ?? undefined;
  } while (cursor);
  if (n) await setCampaign(id, { status: "sending" }, { failed: -n });
  return n;
}

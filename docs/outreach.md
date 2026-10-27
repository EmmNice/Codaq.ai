# Outreach (Console → Outreach)

Personal, plain-text emails staff send to customers ("Michael from Codaq"): one message per customer, from the staff member's own name, replies to their own inbox.

## Who can use it

| Who | How |
|---|---|
| Super admins | All permissions (`outreach:send`, `staff:manage`). |
| Growth admins | Role `GROWTH_ADMIN`: `outreach:send`, `users:read`, `analytics:read`, `support:read`. |
| Anyone else | A super admin ticks "Can send" for them (`outreachGrant` on their staff profile). |

Every request goes through the admin API's existing checks: JWT from the staff pool (API Gateway), the session isn't revoked, a full name is on the staff profile, then the route's permission (`services/api/src/admin/handler.ts`). Choosing who may send, and as whom, needs `staff:manage`.

## Data (DynamoDB single table)

| Item | Key | Fields |
|---|---|---|
| Staff permission and sender | `STAFF#<sub>` / `PROFILE` | `outreachGrant`, `outreachSender { name, email, replyTo, verified, checkedAt }` |
| Template | `OUTREACH_TPL#<id>` / `META` (GSI2 `OUTREACH_TPLS`) | `name, subject, body, updatedBy, updatedAt` (soft delete) |
| Campaign | `OUTREACH#<id>` / `META` (GSI2 `OUTREACH_CAMPAIGNS`) | `createdBy, sender, subject, body, templateId, segment, status, counts{audience,sent,failed,skipped}, unsubscribed, note, createdAt, finishedAt` |
| Recipient log | `OUTREACH#<id>` / `R#<customerSub>` | `email, status (queued, sending, retry, sent, failed, skipped), attempts, messageId, error, reason, updatedAt` |
| Unsubscribe | `OUTREACH_UNSUB#<sha256(email)>` / `UNSUB` | `sub, campaignId, at` |
| Footer and limits | `CONFIG` / `PLATFORM` → `outreach` | `companyName, postalAddress, maxRecipientsPerCampaign, maxPerSenderPerDay` |

Every send, test, template change, retry, cancel and access change is also written to the audit log (`staffAudit`).

Relational equivalent, for reference only (Codaq doesn't run PostgreSQL):

```sql
create table staff_permissions (staff_id text primary key, can_send_outreach boolean not null default false,
  sender_name text, sender_email text, reply_to text, sender_verified boolean, updated_at timestamptz);
create table email_templates (id text primary key, name text not null, subject text not null, body text not null,
  updated_by text not null, updated_at timestamptz not null, deleted_at timestamptz);
create table outreach_campaigns (id text primary key, created_by text not null, sender jsonb not null,
  subject text not null, body text not null, template_id text references email_templates(id), segment jsonb not null,
  status text not null, audience int default 0, sent int default 0, failed int default 0, skipped int default 0,
  unsubscribed int default 0, note text, created_at timestamptz not null, finished_at timestamptz);
create table outreach_logs (campaign_id text references outreach_campaigns(id), customer_id text, email text not null,
  status text not null, attempts int not null default 0, provider_message_id text, error text, reason text,
  updated_at timestamptz not null, primary key (campaign_id, customer_id));
create table outreach_unsubscribes (email_hash text primary key, customer_id text, campaign_id text, at timestamptz);
```

## Sending flow

1. **Compose** (Console): subject and body with placeholders `{{first_name}}`, `{{full_name}}`, `{{user_id}}`, `{{company_name}}`, `{{plan_name}}`, `{{sender_name}}`, `{{sender_first_name}}`, `{{app_url}}`. `{{first_name|there}}` uses a fallback. Unknown placeholders, multi-line subjects and DIY unsubscribe text are rejected (`packages/core/src/outreach.ts`).
2. **Preview** (`POST /v1/outreach/preview`): audience count, why others were left out, and the first emails exactly as they'd be sent.
3. **Test** (`POST /v1/outreach/test`): sends to the sender's own reply-to inbox.
4. **Send** (`POST /v1/outreach/campaigns`, with a reason and the count the sender confirmed): refused unless the sender's address is verified with the mail service, the footer address is set, and the audience hasn't grown since the preview. Saves the campaign, queues one `expand` message and answers at once.
5. **Worker** (`services/api/src/jobs/outreach.ts`, SQS, 10 messages a batch, 2 at a time):
   - `expand` pages through customers, writes a recipient row for each one in the audience (at most once each) and queues a `send` for each.
   - `send` claims the row (`queued → sending`, so a redelivered message never sends twice). It then checks again for opt-outs, a banned or deleted account, sender verification and the per-sender daily limit, renders the email for that customer, and sends it with SES:
     - plain text only,
     - `From: "Name" <address>` and `Reply-To` set to the staff member's own inbox,
     - `List-Unsubscribe` and `List-Unsubscribe-Post` (one-click) headers.
   - Temporary provider errors are retried by the queue (up to 3 attempts, then the dead-letter queue). Permanent ones are recorded as failed straight away.
6. **Track** (Console → Campaigns): counts, each recipient's status and error, "Retry failed" (never resends to anyone already sent) and "Cancel the rest".

Values are cleaned before they go in: no line breaks or control characters (no header injection), no `{{` (values can't add placeholders), and a bounded length.

## Compliance

- Every email ends with an unsubscribe link and the company name and postal address. The server adds them; staff can't remove them. Sending is refused until the address is set in Platform settings → Outreach.
- Customers who unsubscribed, or who turned off product emails in their settings, are never included, and this is checked again at send time.
- **Unsubscribe flow:**
  - The link opens `/unsubscribe` on the Codaq site, and the visitor confirms with a button. Opening the page changes nothing, since mail scanners open links.
  - Mail apps' one-click button POSTs straight to the unsubscribe endpoint.
  - The token is HMAC-signed, so it can't be forged or pointed at someone else.

## Before the first real send

- Verify the sending domain in SES (DKIM records): `getcodaq.com` isn't verified yet, so senders on it are refused.
- Set the postal address in Platform settings → Outreach.
- Give each sender an identity in Outreach → Senders & access, and make Growth admins in Staff & access.

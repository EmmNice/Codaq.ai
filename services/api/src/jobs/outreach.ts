/**
 * Outreach worker, two entry points in one function (keeps the stack small):
 *  - SQS: "expand" (one page of customers → recipient rows + sends) and "send" (one email).
 *    Failures are reported per message (partial batch response), so one bad recipient never
 *    holds up the rest; the queue retries a few times, then moves the message to a dead-letter
 *    queue, and the recipient's row records why.
 *  - Function URL: the one-click unsubscribe (RFC 8058 POST from mail apps, and the /unsubscribe
 *    page on the Codaq site). No sign-in: the signed token is the proof.
 */
import type { SQSBatchResponse, SQSEvent } from "aws-lambda";
import { enqueue, expandPage, readUnsubscribeToken, RetryableSendError, sendOne, setCampaign, unsubscribe, type OutreachMessage } from "../lib/outreach.js";

type UrlEvent = { requestContext?: { http?: { method?: string } }; queryStringParameters?: Record<string, string>; body?: string; isBase64Encoded?: boolean; headers?: Record<string, string> };

export async function main(event: SQSEvent | UrlEvent): Promise<SQSBatchResponse | { statusCode: number; headers?: Record<string, string>; body: string }> {
  if ("Records" in event) return onQueue(event);
  return onUnsubscribe(event);
}

async function onQueue(event: SQSEvent): Promise<SQSBatchResponse> {
  const failures: { itemIdentifier: string }[] = [];
  for (const r of event.Records) {
    const m = JSON.parse(r.body) as OutreachMessage;
    try {
      if (m.t === "expand") {
        const { next } = await expandPage(m.c, m.cursor, m.seen ?? 0);
        if (next) await enqueue([next]);
      } else {
        const status = await sendOne(m.c, m.sub);
        console.log(JSON.stringify({ outreach: true, campaign: m.c, status }));
      }
    } catch (e) {
      if (!(e instanceof RetryableSendError)) console.error(JSON.stringify({ outreach: true, campaign: m.c, kind: m.t, error: (e as Error).message }));
      if (m.t === "expand" && Number(r.attributes.ApproximateReceiveCount) >= 3) {
        await setCampaign(m.c, { status: "failed", note: `Building the recipient list failed: ${(e as Error).message.slice(0, 200)}` }).catch(() => undefined);
        continue;
      }
      failures.push({ itemIdentifier: r.messageId });
    }
  }
  return { batchItemFailures: failures };
}

async function onUnsubscribe(event: UrlEvent) {
  const method = event.requestContext?.http?.method ?? "GET";
  const headers = { "content-type": "application/json", "cache-control": "no-store" };
  if (method === "OPTIONS") return { statusCode: 204, headers, body: "" };
  let token = event.queryStringParameters?.t ?? "";
  if (!token && event.body) {
    const raw = event.isBase64Encoded ? Buffer.from(event.body, "base64").toString() : event.body;
    try {
      token = (JSON.parse(raw) as { t?: string }).t ?? "";
    } catch {
      token = new URLSearchParams(raw).get("t") ?? "";
    }
  }
  // GET never changes anything (link scanners prefetch links); only POST unsubscribes.
  const who = token ? await readUnsubscribeToken(token) : null;
  if (!who) return { statusCode: 400, headers, body: JSON.stringify({ ok: false, error: "This unsubscribe link isn't valid." }) };
  if (method !== "POST") return { statusCode: 200, headers, body: JSON.stringify({ ok: true, valid: true }) };
  const done = await unsubscribe(who.sub, who.campaignId);
  return { statusCode: done ? 200 : 404, headers, body: JSON.stringify({ ok: done }) };
}

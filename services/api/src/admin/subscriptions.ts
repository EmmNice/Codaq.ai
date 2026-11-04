/**
 * Subscriptions in the console: every paid plan with its card, next charge and anything staff
 * should act on (a closed account that would still renew, failed payments, expiring cards).
 * Staff with billing:write can stop renewal, end a plan at once and refund the last payment.
 */
import { BatchGetCommand } from "@aws-sdk/lib-dynamodb";
import { keys, PLANS } from "@codaq/core";
import { z } from "zod";
import { ddb } from "../lib/db.js";
import { env } from "../lib/env.js";
import { HttpError } from "../lib/http.js";
import { endSubscription, getSubscription, listSubscriptions, refundLastPayment, setCancelAtPeriodEnd, subscriptionFlags, type Subscription } from "../lib/subscriptions.js";
import { decodeCursor, encodeCursor, Reason, staffAudit } from "./common.js";
import type { Staff } from "./rbac.js";

export const SubscriptionActionBody = z.discriminatedUnion("action", [
  z.object({ action: z.literal("CANCEL_AT_PERIOD_END"), reason: Reason }),
  z.object({ action: z.literal("RESUME"), reason: Reason }),
  z.object({ action: z.literal("END_NOW"), reason: Reason, refundLastPayment: z.boolean().default(false) }),
  z.object({ action: z.literal("REFUND"), reason: Reason, amountMinor: z.number().int().positive().optional() }),
]);

async function accounts(subs: string[]): Promise<Map<string, { status: string; customerId?: string; email: string }>> {
  const out = new Map<string, { status: string; customerId?: string; email: string }>();
  for (let i = 0; i < subs.length; i += 100) {
    const r = await ddb.send(
      new BatchGetCommand({ RequestItems: { [env.tableName]: { Keys: subs.slice(i, i + 100).map((s) => keys.user(s)), ProjectionExpression: "#s, #st, customerId, email", ExpressionAttributeNames: { "#s": "sub", "#st": "status" } } } }),
    );
    for (const u of r.Responses?.[env.tableName] ?? []) out.set(String(u.sub), { status: String(u.status), customerId: u.customerId as string | undefined, email: String(u.email) });
  }
  return out;
}

function view(s: Subscription, account?: { status: string; customerId?: string }) {
  return {
    sub: s.sub,
    customerId: account?.customerId ?? null,
    email: s.email,
    accountStatus: account?.status ?? "DELETED",
    plan: s.plan,
    planName: PLANS[s.plan]?.name ?? s.plan,
    interval: s.interval,
    status: s.status,
    amountMinor: s.amountMinor,
    currency: s.currency,
    currentPeriodEnd: s.currentPeriodEnd,
    cancelAtPeriodEnd: s.cancelAtPeriodEnd,
    nextAttemptAt: s.nextAttemptAt,
    failedAttempts: s.failedAttempts,
    lastError: s.lastError ?? null,
    lastPaidAt: s.lastPaidAt ?? null,
    card: s.card && { brand: s.card.brand, last4: s.card.last4, expMonth: s.card.expMonth, expYear: s.card.expYear },
    flags: subscriptionFlags(s, account?.status),
  };
}

export async function subscriptionsList(filter: string | undefined, cursor?: string) {
  const page = await listSubscriptions(decodeCursor(cursor), 100);
  const acc = await accounts(page.items.map((s) => s.sub));
  let rows = page.items.map((s) => view(s, acc.get(s.sub)));
  if (filter === "attention") rows = rows.filter((r) => r.flags.length);
  else if (filter && filter !== "all") rows = rows.filter((r) => r.status === filter);
  return { subscriptions: rows, cursor: encodeCursor(page.next) };
}

export async function subscriptionAction(staff: Staff, sub: string, body: z.infer<typeof SubscriptionActionBody>) {
  const s = await getSubscription(sub);
  if (!s) throw new HttpError(404, "NO_SUBSCRIPTION", "This customer has no subscription.");
  let refunded: Awaited<ReturnType<typeof refundLastPayment>> | null = null;
  switch (body.action) {
    case "CANCEL_AT_PERIOD_END":
      await setCancelAtPeriodEnd(sub, true, `staff:${staff.sub}`);
      break;
    case "RESUME":
      await setCancelAtPeriodEnd(sub, false, `staff:${staff.sub}`);
      break;
    case "END_NOW":
      if (body.refundLastPayment) refunded = await refundLastPayment(sub, undefined, body.reason);
      await endSubscription(sub, "staff", `staff:${staff.sub}`);
      break;
    case "REFUND":
      refunded = await refundLastPayment(sub, body.amountMinor, body.reason);
      break;
  }
  await staffAudit(staff, `SUBSCRIPTION_${body.action}`, sub, { reason: body.reason, plan: s.plan, refunded });
  const after = await getSubscription(sub);
  const acc = await accounts([sub]);
  return { subscription: after && view(after, acc.get(sub)), refunded };
}

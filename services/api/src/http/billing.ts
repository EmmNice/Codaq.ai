import { GetCommand, PutCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { keys, PAID_PLANS, PLANS, yearlyPriceMicro, type PaidPlanId } from "@codaq/core";
import type { APIGatewayProxyEventV2 } from "aws-lambda";
import { z } from "zod";
import { audit } from "../lib/audit.js";
import { ddb, isConditionalFailure, nowIso, ttlIn } from "../lib/db.js";
import { env } from "../lib/env.js";
import { caller, liveCaller, handler, HttpError, json, parseBody, type AuthedEvent } from "../lib/http.js";
import { addStats, getProfile, grantPlanCredits } from "../lib/ledger.js";
import { appSecret } from "../lib/secrets.js";
import { Stripe, verifyStripeSignature } from "../lib/stripe.js";

const Checkout = z.object({ plan: z.enum(PAID_PLANS as [PaidPlanId, ...PaidPlanId[]]), interval: z.enum(["month", "year"]).optional() });

async function stripe(): Promise<{ client: Stripe; webhookSecret?: string }> {
  const s = await appSecret();
  if (!s.stripeSecretKey) throw new HttpError(503, "PAYMENTS_NOT_CONFIGURED", "Payments aren't available yet. Please check back soon.");
  return { client: new Stripe(s.stripeSecretKey), webhookSecret: s.stripeWebhookSecret };
}

/** Authenticated billing routes: status, checkout, portal. */
export const main = handler(async (event: AuthedEvent) => {
  const me = await liveCaller(event);
  const origin = env.allowedOrigins.find((o) => o === event.headers.origin) ?? env.allowedOrigins[0]!;

  switch (event.routeKey) {
    case "GET /billing": {
      const s = await appSecret();
      return json(200, { paymentsEnabled: Boolean(s.stripeSecretKey) });
    }
    case "POST /billing/checkout": {
      const body = parseBody(event, Checkout);
      const plan = PLANS[body.plan];
      const profile = await getProfile(me.sub);
      if (!profile) throw new HttpError(404, "PROFILE_NOT_FOUND");
      if (profile.status !== "ACTIVE") throw new HttpError(403, "ACCOUNT_BLOCKED");
      const { client } = await stripe();
      const interval = body.interval ?? "month";
      const yearly = interval === "year";
      const priceMicro = yearly ? yearlyPriceMicro(plan.priceMicro) : plan.priceMicro;
      const metadata = { sub: me.sub, plan: plan.id, priceMicro: String(priceMicro), interval };
      const params: Record<string, string> = {
        mode: "subscription",
        success_url: `${origin}/billing?status=success`,
        cancel_url: `${origin}/billing?status=cancelled`,
        client_reference_id: me.sub,
        "line_items[0][quantity]": "1",
        "line_items[0][price_data][currency]": "usd",
        "line_items[0][price_data][unit_amount]": String(Math.round(priceMicro / 10_000)),
        "line_items[0][price_data][recurring][interval]": interval,
        "line_items[0][price_data][product_data][name]": `Codaq ${plan.name}${yearly ? " (yearly)" : ""}`,
        allow_promotion_codes: "true",
        ...Object.fromEntries(Object.entries(metadata).flatMap(([k, v]) => [[`metadata[${k}]`, v], [`subscription_data[metadata][${k}]`, v]])),
      };
      if (profile.stripeCustomerId) params.customer = profile.stripeCustomerId;
      else params.customer_email = profile.email;
      const session = await client.request<{ url: string }>("POST", "/checkout/sessions", params);
      return json(200, { url: session.url });
    }
    case "POST /billing/portal": {
      const profile = await getProfile(me.sub);
      if (!profile?.stripeCustomerId) throw new HttpError(400, "NO_SUBSCRIPTION", "You don't have a paid subscription yet.");
      const { client } = await stripe();
      const session = await client.request<{ url: string }>("POST", "/billing_portal/sessions", {
        customer: profile.stripeCustomerId,
        return_url: `${origin}/billing`,
      });
      return json(200, { url: session.url });
    }
    default:
      throw new HttpError(404, "NOT_FOUND");
  }
});

/**
 * POST /billing/webhook (public, signature-verified). Credits are granted ONLY here, after
 * Stripe confirms payment, and every event is processed at most once.
 */
export const webhook = handler(async (event: APIGatewayProxyEventV2) => {
  const { client, webhookSecret } = await stripe();
  if (!webhookSecret) throw new HttpError(503, "WEBHOOK_NOT_CONFIGURED");
  const payload = event.isBase64Encoded ? Buffer.from(event.body ?? "", "base64").toString() : (event.body ?? "");
  if (!verifyStripeSignature(payload, event.headers["stripe-signature"], webhookSecret)) {
    throw new HttpError(400, "INVALID_SIGNATURE");
  }
  const evt = JSON.parse(payload) as { id: string; type: string; data: { object: Record<string, any> } };

  // Idempotency: record the event id first; duplicates are acknowledged and ignored.
  try {
    await ddb.send(
      new PutCommand({
        TableName: env.tableName,
        Item: { ...keys.stripeEvent(evt.id), type: evt.type, receivedAt: nowIso(), ttl: ttlIn(30 * 86400) },
        ConditionExpression: "attribute_not_exists(PK)",
      }),
    );
  } catch (e) {
    if (isConditionalFailure(e)) return json(200, { received: true, duplicate: true });
    throw e;
  }

  try {
    await processEvent(client, evt);
  } catch (e) {
    // Let Stripe retry: remove the idempotency marker so the retry is processed.
    const { DeleteCommand } = await import("@aws-sdk/lib-dynamodb");
    await ddb.send(new DeleteCommand({ TableName: env.tableName, Key: keys.stripeEvent(evt.id) }));
    throw e;
  }
  return json(200, { received: true });
});

async function processEvent(client: Stripe, evt: { id: string; type: string; data: { object: Record<string, any> } }) {
  const obj = evt.data.object;
  if (evt.type === "invoice.paid") {
    const subscriptionId = (obj.subscription ?? obj.parent?.subscription_details?.subscription) as string | undefined;
    if (!subscriptionId) return;
    const subscription = await client.request("GET", `/subscriptions/${subscriptionId}`);
    const md = subscription.metadata as { sub?: string; plan?: string; priceMicro?: string; interval?: string };
    if (!md?.sub || !md.plan) throw new Error(`Subscription ${subscriptionId} missing metadata`);
    const plan = (PAID_PLANS as string[]).includes(md.plan) ? PLANS[md.plan as PaidPlanId] : null;
    if (!plan) throw new Error(`Unknown plan ${md.plan}`);
    // Never grant more credit than was actually paid (protects against coupons/tampering).
    const paidMicro = Number(obj.amount_paid ?? 0) * 10_000;
    // A yearly plan is paid once a year and gets the year's 12 months of credit at once.
    const fullCredits = md.interval === "year" ? plan.creditsMicro * 12 : plan.creditsMicro;
    const creditsMicro = Math.min(fullCredits, Math.max(paidMicro, 0) * (md.interval === "year" ? 12 / 10.8 : 1));
    if (creditsMicro <= 0) return;
    const periodEnd = obj.lines?.data?.[0]?.period?.end ? new Date(obj.lines.data[0].period.end * 1000).toISOString() : undefined;
    await grantPlanCredits({
      sub: md.sub,
      plan: plan.id,
      creditsMicro,
      periodEnd,
      source: `stripe:${obj.id}`,
      idempotencyKey: `invoice:${obj.id}`,
      paidMicro,
    });
    await ddb.send(
      new UpdateCommand({
        TableName: env.tableName,
        Key: keys.user(md.sub),
        UpdateExpression: "SET stripeCustomerId = :c, stripeSubscriptionId = :s",
        ExpressionAttributeValues: { ":c": obj.customer, ":s": subscriptionId },
      }),
    );
    await ddb.send(new PutCommand({ TableName: env.tableName, Item: { ...keys.stripeCustomer(String(obj.customer)), sub: md.sub } }));
    await addStats({ revenueMicro: paidMicro, [`revenue_${plan.id}`]: paidMicro, invoices_paid: 1 });
    await audit({ actor: "stripe", action: "PLAN_CREDIT", target: md.sub, details: { plan: plan.id, creditsMicro, paidMicro, invoice: obj.id } });
    return;
  }
  if (evt.type === "customer.subscription.deleted") {
    const md = obj.metadata as { sub?: string };
    let sub = md?.sub;
    if (!sub) {
      const c = await ddb.send(new GetCommand({ TableName: env.tableName, Key: keys.stripeCustomer(String(obj.customer)) }));
      sub = c.Item?.sub as string | undefined;
    }
    if (!sub) return;
    // Monthly credits don't outlive the subscription.
    await ddb.send(
      new UpdateCommand({
        TableName: env.tableName,
        Key: keys.user(sub),
        UpdateExpression: "SET #p = :free, balanceMicro = :zero, periodCreditsMicro = :zero, updatedAt = :now REMOVE stripeSubscriptionId",
        ConditionExpression: "stripeSubscriptionId = :sid",
        ExpressionAttributeNames: { "#p": "plan" },
        ExpressionAttributeValues: { ":free": "FREE", ":zero": 0, ":now": nowIso(), ":sid": obj.id },
      }),
    ).catch((e) => {
      if (!isConditionalFailure(e)) throw e;
    });
    await audit({ actor: "stripe", action: "SUBSCRIPTION_ENDED", target: sub, details: { subscription: obj.id } });
  }
}

/**
 * Connect Bachs from the staff console ("payments:keys": super admins and technical admins). The secret key is
 * write-only: it is checked with Bachs, stored in this stage's app secret, and never returned or
 * logged (the audit log gets the mode and the last 4 characters). The same save registers Codaq's
 * webhook endpoint (or rotates its secret if it already exists) and stores the signing secret, so
 * one paste turns payments on. Whoever holds the key decides where payments go, so every change
 * also alerts on-call staff (the ops alert topic) with who made it.
 */
import { GetSecretValueCommand, PutSecretValueCommand, SecretsManagerClient } from "@aws-sdk/client-secrets-manager";
import { z } from "zod";
import { Bachs, BACHS_EVENTS, BachsError } from "../lib/bachs.js";
import { env } from "../lib/env.js";
import { HttpError } from "../lib/http.js";
import { notifyStaff } from "../lib/notify.js";
import { Reason, staffAudit } from "./common.js";
import type { Staff } from "./rbac.js";

const sm = new SecretsManagerClient({});

export const PaymentKeysBody = z.object({
  secretKey: z
    .string()
    .trim()
    .regex(/^sk_(live|sandbox)_[A-Za-z0-9_-]{8,200}$/, "Paste the Bachs secret key (it starts with sk_live_ or sk_sandbox_)"),
  reason: Reason,
});

export function webhookUrl(): string {
  const base = process.env.PUBLIC_API_URL;
  if (!base) throw new HttpError(500, "NOT_CONFIGURED", "PUBLIC_API_URL is not set on this stage");
  return `${base.replace(/\/$/, "")}/billing/webhook`;
}

function bachsProblem(e: unknown): never {
  if (e instanceof BachsError) {
    if (e.status === 401) throw new HttpError(400, "BACHS_KEY_REJECTED", "Bachs didn't accept that key. Copy the secret key again from Developer Portal → API keys.");
    if (e.status === 403)
      throw new HttpError(400, "BACHS_KEY_PERMISSION", "That key can't manage webhooks. Use a full-access secret key, or a restricted key that includes webhooks:write.");
    throw new HttpError(502, "BACHS_UNAVAILABLE", `Bachs answered: ${e.message}`);
  }
  throw e;
}

export async function connectBachs(staff: Staff, body: z.infer<typeof PaymentKeysBody>) {
  const bachs = new Bachs(body.secretKey);
  if (env.stage === "prod" && bachs.mode !== "live") {
    throw new HttpError(400, "LIVE_KEY_REQUIRED", "Production takes real payments: use the live secret key (sk_live_…), not the sandbox one.");
  }
  const url = webhookUrl();
  const endpoints = await bachs.listWebhookEndpoints().catch(bachsProblem);
  const existing = endpoints.items.find((e) => e.url === url);
  const result = await (existing
    ? bachs.rotateWebhookSecret(existing.endpoint_id)
    : bachs.createWebhookEndpoint({ name: `Codaq ${env.stage}`, url, eventTypes: [...BACHS_EVENTS] })
  ).catch(bachsProblem);
  if (!result.signing_secret) throw new HttpError(502, "BACHS_NO_SECRET", "Bachs didn't return a webhook signing secret. Try again.");

  const current = JSON.parse((await sm.send(new GetSecretValueCommand({ SecretId: env.appSecretArn }))).SecretString ?? "{}") as Record<string, unknown>;
  await sm.send(
    new PutSecretValueCommand({
      SecretId: env.appSecretArn,
      SecretString: JSON.stringify({ ...current, bachsSecretKey: body.secretKey, bachsWebhookSecret: result.signing_secret }),
    }),
  );

  const missingEvents = existing ? BACHS_EVENTS.filter((t) => !existing.event_types.includes(t)) : [];
  await staffAudit(staff, "CONNECT_BACHS", "payments", {
    reason: body.reason,
    mode: bachs.mode,
    keyEnding: body.secretKey.slice(-4),
    webhook: existing ? "rotated" : "created",
    endpointId: result.endpoint_id,
    replacedKey: Boolean(current.bachsSecretKey),
  });
  await notifyStaff(
    `Codaq ${env.stage}: Bachs payment key ${current.bachsSecretKey ? "replaced" : "connected"}`,
    `${staff.email} (${staff.role}) ${current.bachsSecretKey ? "replaced" : "connected"} the Bachs ${bachs.mode} secret key (ending ${body.secretKey.slice(-4)}) on ${env.stage}.\nReason: ${body.reason}\nWebhook ${existing ? "rotated" : "created"}: ${result.endpoint_id}\n\nIf this wasn't expected, revoke that staff account in the console and connect the right key again.`,
  );
  return {
    mode: bachs.mode,
    keyEnding: body.secretKey.slice(-4),
    webhook: { url, endpointId: result.endpoint_id, action: existing ? "rotated" : "created", missingEvents },
    // Lambdas cache the app secret for up to 5 minutes.
    activeWithinMinutes: 5,
  };
}

/**
 * Registers Codaq's Bachs webhook endpoint for a stage and stores its signing secret in the stage's
 * app secret (bachsWebhookSecret). Safe to run again: an existing endpoint for the same URL is kept
 * and only its secret is rotated (Bachs keeps the old one valid for 24 hours, so nothing is lost).
 *
 *   STACK=CodaqDev npx tsx scripts/bachs-webhook.ts
 *
 * Needs bachsSecretKey in the app secret (sandbox key for dev, live key for prod) with
 * webhooks:write. The signing secret is never printed.
 */
import { CloudFormationClient, DescribeStacksCommand } from "@aws-sdk/client-cloudformation";
import { GetSecretValueCommand, PutSecretValueCommand, SecretsManagerClient } from "@aws-sdk/client-secrets-manager";
import { Bachs, BACHS_EVENTS } from "../src/lib/bachs.js";

const STACK = process.env.STACK ?? "CodaqDev";
const sm = new SecretsManagerClient({});
const outputs = Object.fromEntries(((await new CloudFormationClient({}).send(new DescribeStacksCommand({ StackName: STACK }))).Stacks?.[0]?.Outputs ?? []).map((o) => [o.OutputKey!, o.OutputValue!]));
const secretArn = outputs.AppSecretArn;
const apiUrl = outputs.HttpApiUrl;
if (!secretArn || !apiUrl) throw new Error(`${STACK}: AppSecretArn / HttpApiUrl outputs not found`);
const url = `${apiUrl.replace(/\/$/, "")}/billing/webhook`;

const current = JSON.parse((await sm.send(new GetSecretValueCommand({ SecretId: secretArn }))).SecretString ?? "{}") as Record<string, string>;
if (!current.bachsSecretKey) throw new Error("bachsSecretKey is not in the app secret yet");
const bachs = new Bachs(current.bachsSecretKey);

const existing = (await bachs.listWebhookEndpoints()).items.find((e) => e.url === url);
const missing = existing ? BACHS_EVENTS.filter((t) => !existing.event_types.includes(t)) : [];
if (existing && missing.length) console.warn(`endpoint ${existing.endpoint_id} is missing events ${missing.join(", ")}: add them in the Bachs dashboard (Developer Portal → Webhooks)`);
const result = existing ? await bachs.rotateWebhookSecret(existing.endpoint_id) : await bachs.createWebhookEndpoint({ name: `Codaq ${STACK}`, url, eventTypes: [...BACHS_EVENTS] });
if (!result.signing_secret) throw new Error("Bachs returned no signing secret");

await sm.send(new PutSecretValueCommand({ SecretId: secretArn, SecretString: JSON.stringify({ ...current, bachsWebhookSecret: result.signing_secret }) }));
console.log(`${existing ? "rotated" : "created"} ${result.endpoint_id} → ${url} (${bachs.mode}); signing secret stored as bachsWebhookSecret`);

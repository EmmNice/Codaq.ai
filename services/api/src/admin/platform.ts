/** Projects & deployments, billing, security, audit and platform settings for the staff console. */
import { BedrockClient, GetFoundationModelAvailabilityCommand } from "@aws-sdk/client-bedrock";
import { CloudWatchClient, DescribeAlarmsCommand } from "@aws-sdk/client-cloudwatch";
import { CognitoIdentityProviderClient, ListUsersInGroupCommand } from "@aws-sdk/client-cognito-identity-provider";
import { DeleteObjectsCommand, ListObjectsV2Command, S3Client } from "@aws-sdk/client-s3";
import { CloudFrontClient, CreateInvalidationCommand } from "@aws-sdk/client-cloudfront";
import { ListSubscriptionsByTopicCommand, SNSClient } from "@aws-sdk/client-sns";
import { DeleteCommand, GetCommand, QueryCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { ADMIN_ROLE_DESCRIPTIONS, BILLING_CURRENCIES, FEATURES, MAX_PLAN_USD, MIN_PLAN_USD, PAID_PLANS, plansWith, type PaidPlanId, MAX_MARKUP_X, MIN_MARKUP_X, MODELS, PLANS, ROLE_PERMISSIONS, SELECTABLE_MODELS, keys, minPlanForModel, normalizeConfig, type AdminRole, type PlatformConfig } from "@codaq/core";
import { discoveredModels, modelAccess as recordedModelAccess } from "../lib/model-access.js";
import { z } from "zod";
import { ddb, nowIso } from "../lib/db.js";
import { env } from "../lib/env.js";
import { HttpError } from "../lib/http.js";
import { getDayStats, getProfile } from "../lib/ledger.js";
import { notifyStaff } from "../lib/notify.js";
import { capsFor, platformConfig, savePlatformConfig, spendCaps } from "../lib/platform-config.js";
import { appSecret } from "../lib/secrets.js";
import { blockIp, unblockIp } from "../lib/waf.js";
import { dailyCounters, globalCounters, gsi2Page, isDay, page, Reason, staffAudit } from "./common.js";
import { queryShards } from "../lib/shards.js";
import { ASSIGNABLE_ROLES, REGRESSION_SUITES } from "@codaq/core";
import type { Staff } from "./rbac.js";

const STAFF_GROUPS = ["SUPER_ADMIN", ...ASSIGNABLE_ROLES, "VIEWER", "SUPPORT", "ADMIN"];

const s3 = new S3Client({});
const cloudwatch = new CloudWatchClient({});
const cognito = new CognitoIdentityProviderClient({});
const sns = new SNSClient({});
const bedrock = new BedrockClient({});

// ───────────────────────── Projects & deployments ─────────────────────────

export async function listProjects(cursor?: string) {
  const res = await gsi2Page("PROJECTS", cursor, 50);
  return {
    projects: res.items.map((p) => ({
      projectId: p.projectId,
      sub: p.sub,
      name: p.name,
      version: p.version,
      fileCount: p.fileCount,
      publishedUrl: p.publishedUrl ?? null,
      deployments: Object.keys(p.deployments ?? {}),
      deleted: Boolean(p.deleted),
      createdAt: p.createdAt,
      updatedAt: p.updatedAt,
    })),
    cursor: res.cursor,
  };
}

export async function projectDetail(sub: string, projectId: string) {
  const [project, owner, gens, deploys, runs] = await Promise.all([
    ddb.send(new GetCommand({ TableName: env.tableName, Key: keys.project(sub, projectId) })),
    getProfile(sub),
    page({ KeyConditionExpression: "PK = :pk AND begins_with(SK, :g)", ExpressionAttributeValues: { ":pk": `PROJECT#${projectId}`, ":g": "GEN#" }, ScanIndexForward: false, Limit: 25 }),
    page({ KeyConditionExpression: "PK = :pk AND begins_with(SK, :d)", ExpressionAttributeValues: { ":pk": `PROJECT#${projectId}`, ":d": "DEPLOY#" }, ScanIndexForward: false, Limit: 25 }),
    page({ KeyConditionExpression: "PK = :pk AND begins_with(SK, :r)", FilterExpression: "projectId = :p", ExpressionAttributeValues: { ":pk": `USER#${sub}`, ":r": "RUN#", ":p": projectId }, ScanIndexForward: false, Limit: 100 }),
  ]);
  const p = project.Item;
  if (!p) throw new HttpError(404, "PROJECT_NOT_FOUND");
  return {
    project: {
      projectId,
      sub,
      ownerEmail: owner?.email ?? null,
      name: p.name,
      version: p.version,
      fileCount: p.fileCount,
      publishedUrl: p.publishedUrl ?? null,
      publishedAt: p.publishedAt ?? null,
      deployments: p.deployments ?? {},
      createdAt: p.createdAt,
      updatedAt: p.updatedAt,
    },
    generations: gens.items.map((g) => ({ key: `${g.PK}|${g.SK}`, prompt: String(g.prompt ?? "").slice(0, 160), mode: g.mode, model: g.model, build: g.checks?.build?.status ?? null, files: (g.files ?? []).length, createdAt: g.createdAt })),
    deploys: deploys.items.map(deploySummary),
    runs: runs.items.map((r) => ({ runId: r.runId, language: r.language, status: r.status, minutes: r.minutes, stopReason: r.stopReason, startedAt: r.startedAt })),
  };
}

const deploySummary = (d: Record<string, any>) => ({
  projectId: d.projectId,
  projectName: d.projectName,
  sub: d.sub,
  provider: d.provider,
  status: d.status,
  url: d.url ?? null,
  mode: d.mode ?? null,
  error: d.error ?? null,
  createdAt: d.createdAt,
});

export async function listDeployments(cursor?: string) {
  const [res, { total }] = await Promise.all([gsi2Page("DEPLOYS", cursor, 50), dailyCounters(30)]);
  return { deployments: res.items.map(deploySummary), cursor: res.cursor, last30d: { total: total.deploys ?? 0, succeeded: total.deploys_succeeded ?? 0, failed: total.deploys_failed ?? 0 } };
}

export async function listPublished(cursor?: string) {
  const res = await page({ KeyConditionExpression: "PK = :pk", ExpressionAttributeValues: { ":pk": "PUBLISHED" }, Limit: 100 }, cursor);
  return { apps: res.items.map(({ PK, SK, type, ...a }) => a).sort((a, b) => String(b.publishedAt).localeCompare(String(a.publishedAt))), cursor: res.cursor };
}

/** Takes a published app offline (abuse, phishing, copyright). The project itself is kept. */
export async function unpublish(staff: Staff, sub: string, projectId: string, reason: string) {
  const res = await ddb.send(new GetCommand({ TableName: env.tableName, Key: keys.project(sub, projectId) }));
  const slug = res.Item?.publishedSlug as string | undefined;
  if (!slug) throw new HttpError(404, "NOT_PUBLISHED", "This project isn't published.");
  const listed = await s3.send(new ListObjectsV2Command({ Bucket: env.appsBucketName, Prefix: `${slug}/` }));
  const objects = (listed.Contents ?? []).map((o) => ({ Key: o.Key! }));
  if (objects.length) await s3.send(new DeleteObjectsCommand({ Bucket: env.appsBucketName, Delete: { Objects: objects } }));
  // Clear the CDN so the app stops serving promptly (objects are cached up to 60s otherwise).
  if (env.appsDistributionIdOrNull) {
    await new CloudFrontClient({})
      .send(new CreateInvalidationCommand({ DistributionId: env.appsDistributionIdOrNull, InvalidationBatch: { CallerReference: `unpublish-${projectId}-${Date.now()}`, Paths: { Quantity: 1, Items: [`/${slug}/*`] } } }))
      .catch((e) => console.warn("CDN invalidation failed (objects already deleted)", e));
  }
  await ddb.send(
    new UpdateCommand({
      TableName: env.tableName,
      Key: keys.project(sub, projectId),
      UpdateExpression: "REMOVE publishedSlug, publishedUrl, publishedAt, publishedVersion SET takenDownAt = :now, takenDownReason = :r",
      ExpressionAttributeValues: { ":now": nowIso(), ":r": reason },
    }),
  );
  await ddb.send(new DeleteCommand({ TableName: env.tableName, Key: { PK: "PUBLISHED", SK: projectId } }));
  await staffAudit(staff, "UNPUBLISH", `${sub}/${projectId}`, { reason, slug, objects: objects.length });
  return { ok: true, removedObjects: objects.length };
}

// ───────────────────────── Billing & credits ─────────────────────────

/** Pages through every customer profile (bounded) to total balances and subscribers. */
export async function customerTotals() {
  let cursor: Record<string, unknown> | undefined;
  const byPlan: Record<string, number> = {};
  const byStatus: Record<string, number> = {};
  let balance = 0;
  let reserved = 0;
  let counted = 0;
  let pages = 0;
  do {
    const res = await ddb.send(
      new QueryCommand({
        TableName: env.tableName,
        IndexName: "GSI2",
        KeyConditionExpression: "GSI2PK = :pk",
        ExpressionAttributeValues: { ":pk": "USERS" },
        ProjectionExpression: "#p, #s, balanceMicro, reservedMicro",
        ExpressionAttributeNames: { "#p": "plan", "#s": "status" },
        ExclusiveStartKey: cursor,
      }),
    );
    for (const u of res.Items ?? []) {
      counted++;
      byPlan[u.plan] = (byPlan[u.plan] ?? 0) + 1;
      byStatus[u.status] = (byStatus[u.status] ?? 0) + 1;
      balance += Number(u.balanceMicro ?? 0);
      reserved += Number(u.reservedMicro ?? 0);
    }
    cursor = res.LastEvaluatedKey;
  } while (cursor && ++pages < 50);
  return { counted, complete: !cursor, byPlan, byStatus, outstandingCreditMicro: balance, reservedMicro: reserved };
}

export async function billing(kind: string | undefined, cursor?: string) {
  const [g, { daily, total }, customers, tx, s] = await Promise.all([
    globalCounters(),
    dailyCounters(30),
    customerTotals(),
    queryShards({ index: "GSI1", base: "LEDGER", limit: 100, cursor, ...(kind ? { filter: "kind = :k", values: { ":k": kind } } : {}) }),
    appSecret().catch(() => ({}) as { bachsSecretKey?: string }),
  ]);
  return {
    paymentsEnabled: Boolean((s as { bachsSecretKey?: string }).bachsSecretKey),
    plans: Object.values(plansWith((await platformConfig()).planPrices)).map((p) => ({ id: p.id, name: p.name, priceMicro: p.priceMicro, creditsMicro: p.creditsMicro, subscribers: customers.byPlan[p.id] ?? 0 })),
    revenue: { totalMicro: g.revenueMicro ?? 0, last30dMicro: total.revenueMicro ?? 0, invoices30d: total.invoices_paid ?? 0, daily: daily.map((d) => ({ day: d.day, revenueMicro: d.revenueMicro ?? 0, chargedMicro: d.chargedMicro ?? 0 })) },
    credits: { grantedFreeMicro: g.creditsGrantedMicro ?? 0, chargedMicro: g.chargedMicro ?? 0, ...customers },
    transactions: tx.items.map((e) => ({
      sub: e.sub,
      kind: e.kind,
      amountMicro: e.amountMicro,
      paidMicro: e.paidMicro ?? null,
      plan: e.plan ?? null,
      modelId: e.modelId ?? null,
      reason: e.reason ?? e.note ?? e.source ?? null,
      createdAt: e.createdAt,
    })),
    cursor: tx.cursor,
  };
}

// ───────────────────────── FraudShield & security ─────────────────────────

export async function listFraud(status: string, cursor?: string) {
  const all = status === "ALL";
  const res = await page(
    {
      KeyConditionExpression: "PK = :pk",
      FilterExpression: all ? undefined : "#s = :s",
      ExpressionAttributeNames: all ? undefined : { "#s": "status" },
      ExpressionAttributeValues: { ":pk": "FRAUD", ...(all ? {} : { ":s": status }) },
      ScanIndexForward: false,
      Limit: 100,
    },
    cursor,
  );
  return { alerts: res.items.map((a) => ({ id: a.SK, ...a })), cursor: res.cursor };
}

export async function resolveFraud(staff: Staff, alertId: string, reason: string) {
  try {
    await ddb.send(
      new UpdateCommand({
        TableName: env.tableName,
        Key: { PK: "FRAUD", SK: alertId },
        UpdateExpression: "SET #s = :r, resolvedBy = :by, resolvedAt = :now, resolution = :reason",
        ConditionExpression: "attribute_exists(PK)",
        ExpressionAttributeNames: { "#s": "status" },
        ExpressionAttributeValues: { ":r": "RESOLVED", ":by": staff.email, ":now": nowIso(), ":reason": reason },
      }),
    );
  } catch (e) {
    if ((e as { name?: string }).name === "ConditionalCheckFailedException") throw new HttpError(404, "ALERT_NOT_FOUND");
    throw e;
  }
  await staffAudit(staff, "RESOLVE_FRAUD", alertId, { reason });
}

export async function security() {
  const [blocked, { total }] = await Promise.all([
    page({ IndexName: "GSI1", KeyConditionExpression: "GSI1PK = :pk", ExpressionAttributeValues: { ":pk": "BLOCKIP" }, ScanIndexForward: false, Limit: 200 }),
    dailyCounters(30),
  ]);
  const now = Date.now() / 1000;
  return {
    wafEnabled: Boolean(env.wafIpSet),
    blockedIps: blocked.items.filter((b) => Number(b.ttl) > now).map((b) => ({ ip: b.ip, reason: b.reason, blockedAt: b.GSI1SK, expiresAt: new Date(Number(b.ttl) * 1000).toISOString(), blockedBy: b.blockedBy ?? "FraudShield" })),
    last30d: { highSeverityFindings: total.security_high ?? 0, unverifiedClaims: total.unverified_claims ?? 0 },
    protections: [
      "Central risk engine: signals from sign-up, sign-in, usage, payments and generated code feed a decaying score per account / network; responses are proportionate (monitor → challenge → throttle → temporary restriction + human review). Policy: Console → Security → Policy",
      "Sign-up: disposable emails refused, one free credit per inbox, proof-of-work challenge when automation or many sign-ups from one network are detected (no automatic IP bans)",
      "Sign-in: per-account attempt limit, password-reset email limit, platform-wide credential-stuffing alert",
      "Usage: prompt-rate throttle (temporary, not a suspension), fix-loop breaker, per-account daily spend ceiling, atomic platform daily caps, emergency stop",
      "Acceptable use: clear requests to build phishing, malware, credential stealers, miners, DDoS or carding tools are refused; publishing/deploying malicious code is blocked",
      "Payments: checkout amount/currency checks, renewals bound to Codaq-issued references, dispute/chargeback alerts, checkout velocity limit",
      "Cross-tenant probing detection; static security scan and dependency vetting on every AI-written file",
      "Code runs in isolated containers with no access to Codaq systems",
      "Optional AI-assisted analysis of ambiguous cases (budgeted, advisory only: can never restrict an account or change limits)",
    ],
  };
}

const IpBody = z.object({ ip: z.union([z.ipv4(), z.ipv6()]), reason: Reason });
export const BlockIpBody = IpBody;

export async function blockIpByStaff(staff: Staff, ip: string, reason: string) {
  await blockIp(ip, `staff: ${reason}`, staff.email);
  await staffAudit(staff, "BLOCK_IP", ip, { reason });
}

export async function unblockIpByStaff(staff: Staff, ip: string, reason: string) {
  await unblockIp(ip);
  await staffAudit(staff, "UNBLOCK_IP", ip, { reason });
}

// ───────────────────────── Audit ─────────────────────────

export async function auditLog(day: string | undefined, actor: string | undefined, cursor?: string) {
  if (actor) {
    const res = await page({ IndexName: "GSI1", KeyConditionExpression: "GSI1PK = :pk", ExpressionAttributeValues: { ":pk": `ACTOR#${actor}` }, ScanIndexForward: false, Limit: 200 }, cursor);
    return { day: null, actor, entries: res.items, cursor: res.cursor };
  }
  const d = isDay(day) ? day! : new Date().toISOString().slice(0, 10);
  const res = await page({ KeyConditionExpression: "PK = :pk", ExpressionAttributeValues: { ":pk": `AUDIT#${d}` }, ScanIndexForward: false, Limit: 200 }, cursor);
  return { day: d, actor: null, entries: res.items, cursor: res.cursor };
}

// ───────────────────────── Platform settings ─────────────────────────

export const SettingsBody = z.object({
  features: z.object(Object.fromEntries(Object.keys(FEATURES).map((f) => [f, z.boolean()])) as Record<keyof typeof FEATURES, z.ZodBoolean>),
  disabledModels: z.array(z.enum(SELECTABLE_MODELS.map((m) => m.id) as [string, ...string[]])).max(10),
  // Spend caps are changed only through PUT /v1/settings/caps (its own permissions); values sent
  // here are ignored so a general settings save can never raise them.
  globalDailyRawCapUsd: z.number().min(0).max(100_000).nullable().optional(),
  freeDailyRawCapUsd: z.number().min(0).max(100_000).nullable().optional(),
  // Optional: when omitted, updateSettings merges over the existing config, so the current markup
  // is preserved rather than reset. Supplying it changes the rate for tasks that START afterward.
  markupX: z.number().min(MIN_MARKUP_X).max(MAX_MARKUP_X).optional(),
  /** Minimum margin floor (multiplier). markupX below this is rejected, not silently clamped. */
  minMarkupX: z.number().min(MIN_MARKUP_X).max(MAX_MARKUP_X).optional(),
  /** Markup for Pay as you go accounts. Must be at least the plan markup. */
  paygMarkupX: z.number().min(MIN_MARKUP_X).max(MAX_MARKUP_X).optional(),
  /** Markup per Codaq mode (Fast / Pro / Max). Each must be at least the margin floor. */
  modeMarkupX: z.object({ fast: z.number().min(MIN_MARKUP_X).max(MAX_MARKUP_X), pro: z.number().min(MIN_MARKUP_X).max(MAX_MARKUP_X), max: z.number().min(MIN_MARKUP_X).max(MAX_MARKUP_X) }).optional(),
  /** Plan prices and monthly AI credit in USD; null = the built-in ones. Applies to new purchases only. */
  planPrices: z
    .object(Object.fromEntries(PAID_PLANS.map((p) => [p, z.object({ priceUsd: z.number().min(MIN_PLAN_USD).max(MAX_PLAN_USD), creditUsd: z.number().min(MIN_PLAN_USD).max(MAX_PLAN_USD) })])) as Record<PaidPlanId, z.ZodObject<{ priceUsd: z.ZodNumber; creditUsd: z.ZodNumber }>>)
    .nullable()
    .optional(),
  priceNoticeDays: z.number().int().min(1).max(90).optional(),
  maintenanceMessage: z.string().trim().min(5).max(300),
  bugReportEmail: z.string().trim().email().max(200).optional(),
  contactEmail: z.string().trim().email().max(200).optional(),
  billingCurrency: z.enum(BILLING_CURRENCIES).optional(),
  usdExchangeRate: z.number().positive().max(1_000_000).optional(),
  supportModel: z.enum(SELECTABLE_MODELS.map((m) => m.id) as [string, ...string[]]).optional(),
  supportDailyCapUsd: z.number().min(0).max(1000).optional(),
  diagnosticsMarkupX: z.number().min(1).max(10).optional(),
  /** Monitoring Agent: on/off for everyone, its price (× the plan's normal rate) and per-app defaults. */
  monitoringAgent: z.object({ enabled: z.boolean(), priceMultiplier: z.number().min(1).max(10), defaultDailyBudgetUsd: z.number().min(1).max(100), defaultMaxFixesPerDay: z.number().int().min(1).max(20) }).optional(),
  videoClips: z.object({ enabled: z.boolean(), maxPerTask: z.number().int().min(0).max(6), allowHd: z.boolean(), paidPlansOnly: z.boolean(), markupX: z.number().min(1).max(10) }).optional(),
  longTaskParts: z.number().int().min(1).max(6).optional(),
  /** MCP servers the agent may query for component docs (capability componentDocs). Normalized again on save. */
  docsServers: z
    .array(z.object({ id: z.string().regex(/^[a-z0-9-]{2,40}$/), label: z.string().trim().max(60), url: z.string().url().max(300), tool: z.string().regex(/^[\w.-]{1,64}$/), args: z.record(z.string(), z.string().max(200)) }))
    .max(5)
    .optional(),
  outreach: z.object({ companyName: z.string().trim().min(2).max(120), postalAddress: z.string().trim().max(300), maxRecipientsPerCampaign: z.number().int().min(1).max(50_000), maxPerSenderPerDay: z.number().int().min(1).max(50_000), maxPromoPerCustomerPerWeek: z.number().int().min(1).max(20).optional(), announcementFrom: z.union([z.literal(""), z.email().max(254)]).optional() }).optional(),
  longTaskMaxUsd: z.number().min(1).max(500).optional(),
  regression: z.object({ afterDeploy: z.enum(REGRESSION_SUITES), scheduled: z.enum(REGRESSION_SUITES), everyHours: z.number().int().min(6).max(720), maxUsdPerRun: z.number().min(1).max(200), retryFailures: z.boolean() }).optional(),
  /** Options customers choose their own monthly spending limit from. */
  spendingCaps: z
    .object({
      enabled: z.boolean(),
      presetsUsd: z.array(z.number().positive().max(100_000)).max(8),
      minUsd: z.number().min(1).max(100_000),
      maxUsd: z.number().min(1).max(100_000),
      allowCustom: z.boolean(),
      defaultWarnPct: z.array(z.number().int().min(1).max(100)).max(10),
      maxWarnings: z.number().int().min(1).max(10),
    })
    .refine((c) => c.maxUsd >= c.minUsd, { message: "The maximum must be at least the minimum." })
    .refine((c) => c.presetsUsd.every((p) => p >= c.minUsd && p <= c.maxUsd), { message: "Every preset must be between the minimum and maximum." })
    .optional(),
  reason: Reason,
});

export async function alarmStates(): Promise<{ name?: string; state?: string; description: string | null; updatedAt: string | null }[] & { unavailable?: boolean }> {
  const out: { name?: string; state?: string; description: string | null; updatedAt: string | null }[] & { unavailable?: boolean } = [];
  let token: string | undefined;
  try {
    do {
      const res = await cloudwatch.send(new DescribeAlarmsCommand({ AlarmNamePrefix: `codaq-${env.stage}-`, MaxRecords: 100, NextToken: token }));
      for (const a of res.MetricAlarms ?? []) out.push({ name: a.AlarmName, state: a.StateValue, description: a.AlarmDescription ?? null, updatedAt: a.StateUpdatedTimestamp?.toISOString() ?? null });
      token = res.NextToken;
    } while (token);
  } catch (e) {
    console.warn("describe alarms failed", e);
    out.unavailable = true;
  }
  return out;
}

async function modelAccess() {
  const checked = await recordedModelAccess().catch(() => ({}) as Awaited<ReturnType<typeof recordedModelAccess>>);
  return Promise.all(
    SELECTABLE_MODELS.map(async (m) => {
      // Newer models: Bedrock's availability API says AVAILABLE even while calls are refused, so
      // the hourly access check (a real call) is the only trustworthy answer.
      if (m.access === "pending") {
        const a = checked[m.id];
        return { id: m.id, label: m.label, pending: true, access: a?.ok ? "available" : a ? "waiting for AWS" : "not checked yet", checkedAt: a?.checkedAt ?? null };
      }
      const id = m.bedrockModelId.replace(/^(us|global)\./, "");
      try {
        const r = await bedrock.send(new GetFoundationModelAvailabilityCommand({ modelId: id }));
        return { id: m.id, label: m.label, access: r.authorizationStatus === "AUTHORIZED" && r.entitlementAvailability === "AVAILABLE" ? "available" : "not authorized" };
      } catch (e) {
        return { id: m.id, label: m.label, access: `unknown (${(e as { name?: string }).name ?? "error"})` };
      }
    }),
  );
}

async function staffMembers() {
  if (!process.env.STAFF_POOL_ID) return [];
  const groups = await Promise.all(
    STAFF_GROUPS.map(async (role) => {
      const r = await cognito.send(new ListUsersInGroupCommand({ UserPoolId: process.env.STAFF_POOL_ID, GroupName: role, Limit: 60 }));
      return (r.Users ?? []).map((u) => ({
        email: u.Attributes?.find((a) => a.Name === "email")?.Value ?? u.Username,
        role,
        enabled: u.Enabled ?? true,
        status: u.UserStatus,
        createdAt: u.UserCreateDate?.toISOString() ?? null,
      }));
    }),
  );
  // Highest role wins if someone is in several groups.
  const byEmail = new Map<string, (typeof groups)[number][number]>();
  for (const u of groups.flat()) byEmail.set(String(u.email), u);
  return [...byEmail.values()];
}

async function alertSubscriptions() {
  const topic = process.env.ALERT_TOPIC_ARN;
  if (!topic) return { configured: false, confirmed: 0 };
  const r = await sns.send(new ListSubscriptionsByTopicCommand({ TopicArn: topic })).catch(() => ({ Subscriptions: [] }));
  const subs = r.Subscriptions ?? [];
  return { configured: subs.length > 0, confirmed: subs.filter((s) => s.SubscriptionArn && s.SubscriptionArn !== "PendingConfirmation").length };
}

export async function settings() {
  const [config, caps, alarms, models, staff, alerts, s, found] = await Promise.all([
    platformConfig(),
    spendCaps(),
    alarmStates(),
    modelAccess(),
    staffMembers(),
    alertSubscriptions(),
    appSecret().catch(() => ({}) as Record<string, string | undefined>),
    discoveredModels(),
  ]);
  const newModels = Object.entries(found)
    .map(([id, d]) => ({ id, name: d.name, provider: d.provider, ok: d.ok, checkedAt: d.checkedAt, since: d.since }))
    .sort((a, b) => Number(b.ok) - Number(a.ok) || a.name.localeCompare(b.name));
  const secrets = s as { bachsSecretKey?: string; bachsWebhookSecret?: string };
  return {
    config,
    features: FEATURES,
    selectableModels: SELECTABLE_MODELS.map((m) => {
      const a = models.find((x) => x.id === m.id);
      return { id: m.id, label: m.label, provider: m.provider, minPlan: minPlanForModel(m.id, config.planModels ?? undefined), awaitingAccess: m.access === "pending" && a?.access !== "available" };
    }),
    capDefaults: { globalDailyRawCapMicro: env.globalDailyRawCapMicro, freeDailyRawCapMicro: env.freeDailyRawCapMicro },
    capCeilings: { globalDailyRawCapMicro: env.globalDailyRawCapCeilingMicro, freeDailyRawCapMicro: env.freeDailyRawCapCeilingMicro },
    effectiveCaps: { globalDailyRawCapMicro: caps.globalMicro, freeDailyRawCapMicro: caps.freeMicro },
    capsToday: await getDayStats().then((d) => ({ rawCostMicro: d.rawCostMicro ?? 0, freeRawCostMicro: d.freeRawCostMicro ?? 0 })).catch(() => null),
    markupBounds: { min: MIN_MARKUP_X, max: MAX_MARKUP_X },
    newModels,
    integrations: [
      { name: "Amazon Bedrock (AI models)", status: models.every((m) => m.access === "available" || ("pending" in m && m.pending)) ? "ok" : "attention", detail: models },
      {
        name: "Bachs payments",
        status: secrets.bachsSecretKey && secrets.bachsWebhookSecret ? "ok" : secrets.bachsSecretKey ? "attention" : "not configured",
        detail: { secretKey: Boolean(secrets.bachsSecretKey), webhook: Boolean(secrets.bachsWebhookSecret), mode: secrets.bachsSecretKey?.startsWith("sk_live_") ? "live" : secrets.bachsSecretKey ? "test" : null },
      },
      { name: "Alert email (CloudWatch alarms)", status: alerts.confirmed > 0 ? "ok" : alerts.configured ? "pending confirmation" : "not configured", detail: alerts },
      { name: "AWS WAF (edge IP blocking)", status: env.wafIpSet ? "ok" : "off on this stage", detail: null },
    ],
    alarms,
    staff,
    // What each role may do, straight from the permission table the server enforces.
    permissions: (["SUPER_ADMIN", ...ASSIGNABLE_ROLES] as AdminRole[]).map((role) => ({ action: `${role.replace(/_/g, " ")}: ${ADMIN_ROLE_DESCRIPTIONS[role]}`, roles: ROLE_PERMISSIONS[role] })),
    models: Object.keys(MODELS).length,
  };
}

export async function updateSettings(staff: Staff, body: z.infer<typeof SettingsBody>) {
  const before = await platformConfig();
  const { reason, ...rest } = body;
  // The effective floor for this save: the new one if supplied, else the existing one.
  const floor = rest.minMarkupX ?? before.minMarkupX;
  const nextMarkup = rest.markupX ?? before.markupX;
  // Explicit, auditable rejection: a markup below the margin floor is never silently applied.
  if (nextMarkup < floor) {
    throw new HttpError(
      400,
      "MARKUP_BELOW_FLOOR",
      `Markup ${nextMarkup}× is below the minimum margin floor of ${floor}×. Lower the floor first, or choose a higher markup.`,
    );
  }
  const nextPayg = rest.paygMarkupX ?? before.paygMarkupX;
  const modes = rest.modeMarkupX ?? before.modeMarkupX;
  const low = (["fast", "pro", "max"] as const).find((m) => modes[m] < floor);
  if (low) throw new HttpError(400, "MARKUP_BELOW_FLOOR", `The ${low} mode markup ${modes[low]}× is below the minimum margin floor of ${floor}×.`);
  if (nextPayg < nextMarkup) throw new HttpError(400, "PAYG_BELOW_PLAN", `Pay-as-you-go markup ${nextPayg}× can't be below the plan markup of ${nextMarkup}×.`);
  // Credit is spent at the markup, so more than price × the lowest markup would cost more AI than the plan earns.
  const lowest = Math.min(nextMarkup, modes.fast, modes.pro, modes.max);
  const prices = rest.planPrices === undefined ? before.planPrices : rest.planPrices;
  const losing = prices && PAID_PLANS.find((p) => prices[p].creditUsd > prices[p].priceUsd * lowest);
  if (losing) throw new HttpError(400, "CREDIT_ABOVE_COST", `${PLANS[losing].name}: $${prices[losing].creditUsd} of credit for $${prices[losing].priceUsd} would lose money at ${lowest}×. Lower the credit or raise the price.`);
  const { globalDailyRawCapUsd: _g, freeDailyRawCapUsd: _f, ...settingsOnly } = rest;
  void _g;
  void _f;
  const next = normalizeConfig({ ...before, ...settingsOnly } as Partial<PlatformConfig>);
  // Prices and money limits decide what customers pay and what Codaq spends: changing them needs
  // a billing permission, not only technical settings access.
  const MONEY: (keyof PlatformConfig)[] = ["planPrices", "priceNoticeDays", "markupX", "minMarkupX", "paygMarkupX", "modeMarkupX", "usdExchangeRate", "billingCurrency", "spendingCaps", "supportDailyCapUsd", "diagnosticsMarkupX", "monitoringAgent", "videoClips", "longTaskParts", "longTaskMaxUsd", "regression", "outreach"];
  const was = normalizeConfig(before as Partial<PlatformConfig>);
  const touched = MONEY.filter((k) => JSON.stringify(was[k]) !== JSON.stringify(next[k]));
  if (touched.length && !staff.perms.has("billing:write")) {
    throw new HttpError(403, "NEEDS_BILLING", `Changing ${touched.join(", ")} needs a billing admin or super admin. Your other changes weren't saved either; undo these and save again.`);
  }
  const saved = await savePlatformConfig(next, staff.email);
  await staffAudit(staff, "UPDATE_SETTINGS", "platform", { reason, before, after: saved });
  return { config: saved };
}

export const CapsBody = z.object({
  /** USD of raw AI cost per UTC day; null = back to the deployed default. */
  globalDailyRawCapUsd: z.number().min(0).max(1_000_000).nullable(),
  freeDailyRawCapUsd: z.number().min(0).max(1_000_000).nullable(),
  reason: Reason,
});

/**
 * Changes the daily AI spend caps. Lowering is an emergency brake (caps:lower); raising needs
 * caps:raise (owners and admins) and is held to the deployed ceiling. Compared on the caps actually
 * in force, so clearing a setting counts as a raise when the default is higher.
 */
export async function updateCaps(staff: Staff, body: z.infer<typeof CapsBody>) {
  const before = await platformConfig();
  const was = capsFor(before);
  const ceilings = { global: env.globalDailyRawCapCeilingMicro, free: env.freeDailyRawCapCeilingMicro };
  const usd = (m: number) => `$${(m / 1e6).toLocaleString("en-US", { maximumFractionDigits: 0 })}`;
  if (body.globalDailyRawCapUsd != null && body.globalDailyRawCapUsd * 1e6 > ceilings.global)
    throw new HttpError(400, "CAP_ABOVE_CEILING", `The all-customers cap can't go above ${usd(ceilings.global)} a day from the console.`);
  if (body.freeDailyRawCapUsd != null && body.freeDailyRawCapUsd * 1e6 > ceilings.free)
    throw new HttpError(400, "CAP_ABOVE_CEILING", `The Free cap can't go above ${usd(ceilings.free)} a day from the console.`);
  const will = capsFor({ globalDailyRawCapUsd: body.globalDailyRawCapUsd, freeDailyRawCapUsd: body.freeDailyRawCapUsd });
  const raising = will.globalMicro > was.globalMicro || will.freeMicro > was.freeMicro;
  if (raising && !staff.perms.has("caps:raise")) throw new HttpError(403, "FORBIDDEN", "Only an owner or admin can raise the spend caps. You can lower them.");
  if (!raising && !staff.perms.has("caps:lower") && !staff.perms.has("caps:raise")) throw new HttpError(403, "FORBIDDEN", "Your role can't change the spend caps.");
  const saved = await savePlatformConfig(normalizeConfig({ ...before, globalDailyRawCapUsd: body.globalDailyRawCapUsd, freeDailyRawCapUsd: body.freeDailyRawCapUsd }), staff.email);
  const now = capsFor(saved);
  await staffAudit(staff, raising ? "RAISE_SPEND_CAPS" : "LOWER_SPEND_CAPS", "platform", {
    reason: body.reason,
    before: { globalMicro: was.globalMicro, freeMicro: was.freeMicro, globalDailyRawCapUsd: before.globalDailyRawCapUsd, freeDailyRawCapUsd: before.freeDailyRawCapUsd },
    after: { globalMicro: now.globalMicro, freeMicro: now.freeMicro, globalDailyRawCapUsd: saved.globalDailyRawCapUsd, freeDailyRawCapUsd: saved.freeDailyRawCapUsd },
  });
  if (raising) await notifyStaff(`Codaq ${env.stage}: spend caps raised`, `${staff.email} raised the daily AI spend caps. All customers: ${usd(was.globalMicro)} → ${usd(now.globalMicro)}. Free: ${usd(was.freeMicro)} → ${usd(now.freeMicro)}. Reason: ${body.reason}`);
  return { config: saved, effectiveCaps: { globalDailyRawCapMicro: now.globalMicro, freeDailyRawCapMicro: now.freeMicro } };
}

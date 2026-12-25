"use client";

import { creditLimitUsdForRoles, hasPermission, isSuperAdmin, permissionsForRoles, type AdminRole, type BillingCurrency, type Permission, type PlanPrices } from "@codaq/core";
import { idToken } from "./auth";
import { getConfig } from "./config";

/** Typed client for the Codaq Admin API (services/api/src/admin/handler.ts). */

/** Any assigned role name (seven enterprise roles + three legacy roles). */
import type { Department } from "@codaq/core";
export type { Department };
export type Role = AdminRole | string;
export type AccountStatus = "ACTIVE" | "PAUSED" | "FLAGGED_FOR_FRAUD" | "SUSPENDED" | "BANNED" | "PENDING_DELETION";
export type Plan = "FREE" | "PAYG" | "PRO" | "SCALE" | "TEAM";
type Cursor = string | null;

export interface Staff {
  sub: string;
  email: string;
  role: Role;
  roles?: string[];
  permissions?: string[];
  /** From the staff profile. A staff member must add their full name before using the console. */
  name?: string;
  title?: string;
  departments?: Department[];
  profileComplete?: boolean;
}

export interface Overview {
  users: { total: number; complete: boolean; closing: number; everSignedUp: number; signups30d: number | null; byPlan: Record<string, number> };
  revenue: { totalMicro: number; last30dMicro: number; invoices30d: number };
  ai: {
    rawCostMicro: number;
    chargedMicro: number;
    last30dRawMicro: number;
    last30dChargedMicro: number;
    grossMarginPct: number | null;
    shortfallMicro: number;
    freeTierRawMicro: number;
    last30dFreeRawMicro: number;
    outstandingCreditMicro: number;
    creditsGrantedMicro: number;
  };
  agent: {
    requests30d: number;
    builds30d: number;
    buildSuccessPct: number | null;
    modelErrors30d: number;
    errors30d: { model: number; agent: number; worker: number };
    agentRefusedFree30d: number;
  };
  health: {
    stage: string;
    generationPaused: boolean;
    featuresOff: string[];
    todayRawMicro: number;
    globalCapMicro: number;
    todayFreeRawMicro: number;
    freeCapMicro: number;
    activeRuns: number;
    openFraudAlerts: number;
    alarms: Alarm[];
    alarmsUnavailable: boolean;
  };
  daily: { day: string; rawCostMicro: number; chargedMicro: number; revenueMicro: number; generations: number; buildPassed: number; buildFailed: number }[];
}

export interface Alarm {
  name: string;
  state: "OK" | "ALARM" | "INSUFFICIENT_DATA";
  description: string | null;
  updatedAt: string | null;
}

export interface UserSummary {
  sub: string;
  customerId?: string;
  username?: string;
  purchasedMicro?: number;
  email: string;
  name?: string;
  plan: Plan;
  status: AccountStatus;
  balanceMicro: number;
  reservedMicro?: number;
  periodCreditsMicro: number;
  lifetimeSpendMicro: number;
  lifetimeRawCostMicro: number;
  promptCount: number;
  signupIp?: string;
  flaggedReason?: string;
  currentPeriodEnd?: string;
  deletionRequestedAt?: string;
  purgeAfter?: string;
  supersededBy?: string;
  createdAt: string;
  updatedAt: string;
}

export interface LedgerEntry {
  kind: string;
  amountMicro: number;
  modelId?: string;
  inputTokens?: number;
  outputTokens?: number;
  rawCostMicro?: number;
  note?: string;
  reason?: string;
  adminSub?: string;
  createdAt: string;
}

export interface FraudAlert {
  id: string;
  kind: string;
  status: "OPEN" | "RESOLVED";
  sub?: string;
  ip?: string;
  details?: Record<string, unknown>;
  createdAt: string;
  resolvedBy?: string;
  resolution?: string;
}

export interface RunSummary {
  runId: string;
  sub?: string;
  projectId: string;
  language: "python" | "node" | "go";
  status: string;
  startedAt: string;
  lastActivityAt?: string;
  maxEndsAt?: string;
  stoppedAt?: string;
  stopReason?: string;
  minutes?: number;
  chargedMicro?: number;
}

export interface UserDetail {
  user: UserSummary;
  usage: { recentGenerations: number; recentRuns: number; recentChargedMicro: number };
  ledger: LedgerEntry[];
  projects: { projectId: string; name: string; version: number; fileCount?: number; publishedUrl?: string; deployments: string[]; updatedAt: string }[];
  runs: RunSummary[];
  integrations: { provider: string; account?: string; tokenHint?: string; connectedAt: string }[];
  fraudAlerts: FraudAlert[];
}

export interface ModelOps {
  id: string;
  label: string;
  provider: string;
  tier: string;
  bedrockModelId: string;
  selectable: boolean;
  enabled: boolean;
  inputUsdPerM: number;
  outputUsdPerM: number;
  maxOutputTokens: number;
  requests30d: number;
  avgLatencyMs: number | null;
  chargedMicro30d: number;
  outputTokens30d: number;
  errors30d: number;
}

export interface AiOps {
  models: ModelOps[];
  routing: { intents: { intent: string; count: number }[]; chat: number; agent: number; fallbacks: number; routerModel: string; autoTable: string };
  quality: { buildPassed: number; buildFailed: number; securityHighFindings: number; repliesWithUnverifiedClaims: number; stoppedForBalance: number; stoppedAtLengthLimit: number };
  longTasks?: { handoffs: number; finished: number; unfinished: number; stopped: number; parts: number; chargedMicro: number; rawMicro: number; ms: number; agentErrors: number; timeStops: number };
}

export interface EvalRun {
  createdAt: string;
  metrics: Record<string, string | number>;
  /** "manual" (run by hand), "deploy", "schedule"; older runs have none. */
  trigger?: string;
  suite?: "quick" | "full";
  /** Cases that passed in the previous run of the same set and fail now. */
  regressions?: string[];
  note?: string | null;
  results: { id: string; category: string; split: string; passed: boolean; flaky?: boolean; failures: string[]; latencyMs: number; chargedMicro: number; rawCostMicro?: number }[];
}

export interface OutreachSegment {
  plans?: string[];
  signedUpMinDays?: number;
  signedUpMaxDays?: number;
  only?: string[];
}
export interface OutreachSenderInfo {
  name: string;
  email: string;
  replyTo: string;
  verified?: boolean;
}
export interface OutreachTemplate {
  id: string;
  name: string;
  subject: string;
  body: string;
  updatedBy: string;
  updatedAt: string;
}
export interface OutreachCampaign {
  id: string;
  category?: EmailCategory;
  style?: "personal" | "announcement";
  createdBy: { sub: string; email: string; name: string };
  sender: OutreachSenderInfo;
  subject: string;
  body?: string;
  segment: OutreachSegment;
  status: "queued" | "expanding" | "sending" | "done" | "cancelled" | "failed";
  counts: { audience: number; sent: number; failed: number; skipped: number };
  unsubscribed?: number;
  createdAt: string;
  updatedAt: string;
  finishedAt?: string;
  note?: string;
}
export interface OutreachRecipient {
  sub: string;
  email: string;
  status: "queued" | "sending" | "sent" | "failed" | "skipped" | "retry";
  messageId?: string;
  error?: string;
  reason?: string;
  attempts: number;
  updatedAt: string;
}
/** Outreach: personal notes from a staff member. Email: Codaq's own branded emails. */
export type Channel = "outreach" | "email";
export type EmailCategory = "updates" | "tips" | "offers" | "events" | "important";
export interface ComposeBody {
  subject: string;
  body: string;
  category: EmailCategory;
  heading?: string;
  cta?: { label: string; url: string } | null;
}
export interface OutreachStarter {
  id: string;
  name: string;
  subject: string;
  body: string;
  category?: EmailCategory;
  heading?: string;
  cta?: { label: string; url: string };
}
export interface OutreachHome {
  sender: OutreachSenderInfo | null;
  canSend: boolean;
  canManage: boolean;
  canSendImportant: boolean;
  policy: OutreachPolicyInfo;
  variables: Record<string, string>;
  topics: Record<string, { label: string; description: string }>;
  starters: OutreachStarter[];
  templates: (OutreachTemplate & Partial<OutreachStarter>)[];
  campaigns: OutreachCampaign[];
}
export interface OutreachPolicyInfo {
  companyName: string;
  postalAddress: string;
  maxRecipientsPerCampaign: number;
  maxPerSenderPerDay: number;
  maxPromoPerCustomerPerWeek: number;
  announcementFrom: string;
}
export interface OutreachPreview {
  problems: string[];
  /** What still stops the caller from sending (sender, verification, postal address). */
  blockers: string[];
  audience: { count: number; matched: number; complete: boolean; excluded: Record<string, number>; cappedAt: number | null; customers: number };
  /** `example`: nobody matched, so it's filled in for an example customer. */
  samples: { to: string; subject: string; text: string; html: string; example?: boolean }[];
  from: string;
}

export interface ActiveRegression {
  runId: string;
  trigger: string;
  suite: string;
  startedAt: string;
  updatedAt: string;
  done: number;
  passed: number;
  total: number;
  current: string | null;
  chargedMicro: number;
  stopRequested: boolean;
}

export interface GenerationRow {
  key: string;
  generationId: string;
  projectId: string;
  sub: string;
  prompt: string;
  intent?: string;
  mode?: string;
  model: string;
  files: number;
  build: "passed" | "failed" | "not-applicable" | null;
  securityHigh: number;
  claims: number;
  stopped: string | null;
  latencyMs: number | null;
  chargedMicro: number;
  createdAt: string;
}

export interface GenerationDetail {
  generationId: string;
  projectId: string;
  sub: string;
  prompt: string;
  message: string;
  plan: string[];
  files: string[];
  created: string[];
  deletes: string[];
  intent?: string;
  mode?: string;
  model: string;
  routeReason?: string;
  inputTokens: number;
  outputTokens: number;
  chargedMicro: number;
  estimateMicro: number | null;
  rawCostMicro: number | null;
  markupX: number | null;
  workspaceChargeMicro: number;
  workspaceSeconds: number;
  modelCalls: number | null;
  modelsUsed: string[];
  stopped?: string;
  version?: number;
  checks: { build: { status: string; errors: string[]; warnings: number }; skippedPaths?: string[] } | null;
  /** New gate reports have counts/blocked/title; older generations have summary/message. */
  security: {
    counts?: { critical: number; high: number; medium: number; low: number };
    summary?: { high: number; medium: number; low: number } | string;
    blocked?: boolean;
    autoFix?: { rounds: number; fixed: number; stop?: string; rawMicro: number };
    tools?: { tool: string; ok: boolean; findings: number; ms: number; note?: string }[];
    findings: { severity: string; file: string; line: number; message?: string; title?: string; fix?: string; tool?: string }[];
  } | null;
  claims: string[];
  latencyMs?: number;
  createdAt: string;
}

export interface LogEvent {
  time: string;
  message: string;
}

export interface Runs {
  runs: RunSummary[];
  cursor: Cursor;
  limits: { idleMinutes: number; maxSessionMinutes: number; dailyMinutes: Record<Plan, number>; concurrent: number; cpu: string; memory: string; architecture: string };
  last30d: { finished: number; autoStopped: number; failed: number; minutes: number; byLanguage: Record<string, number> };
}

export interface ProjectRow {
  projectId: string;
  sub: string;
  name: string;
  version: number;
  fileCount?: number;
  publishedUrl: string | null;
  deployments: string[];
  deleted: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface Deployment {
  projectId: string;
  projectName?: string;
  sub: string;
  provider: string;
  status: "SUCCEEDED" | "FAILED";
  url: string | null;
  mode: string | null;
  error: string | null;
  createdAt: string;
}

export interface ProjectDetail {
  project: {
    projectId: string;
    sub: string;
    ownerEmail: string | null;
    name: string;
    version: number;
    fileCount?: number;
    publishedUrl: string | null;
    publishedAt: string | null;
    deployments: Record<string, { url?: string; mode?: string; deployedAt?: string }>;
    createdAt: string;
    updatedAt: string;
  };
  generations: { key: string; prompt: string; mode?: string; model: string; build: string | null; files: number; createdAt: string }[];
  deploys: Deployment[];
  runs: RunSummary[];
}

export interface PublishedApp {
  sub: string;
  projectId: string;
  projectName?: string;
  slug: string;
  url: string;
  publishedAt: string;
  bytes?: number;
}

export interface Billing {
  paymentsEnabled: boolean;
  plans: { id: Plan; name: string; priceMicro: number; creditsMicro: number; subscribers: number }[];
  revenue: { totalMicro: number; last30dMicro: number; invoices30d: number; daily: { day: string; revenueMicro: number; chargedMicro: number }[] };
  credits: {
    grantedFreeMicro: number;
    chargedMicro: number;
    counted: number;
    complete: boolean;
    byPlan: Record<string, number>;
    byStatus: Record<string, number>;
    outstandingCreditMicro: number;
    reservedMicro: number;
  };
  transactions: { sub: string; kind: string; amountMicro: number; paidMicro: number | null; plan: string | null; modelId: string | null; reason: string | null; createdAt: string }[];
  cursor: Cursor;
}

export interface Security {
  wafEnabled: boolean;
  blockedIps: { ip: string; reason: string; blockedAt: string; expiresAt: string; blockedBy: string }[];
  last30d: { highSeverityFindings: number; unverifiedClaims: number };
  protections: string[];
}

export interface SecurityEvent {
  at: string;
  kind: string;
  label?: string;
  subject: string;
  sub?: string;
  ip?: string;
  note?: string;
  outcome?: string;
  shadowOutcome?: string;
  score?: number;
  severity?: string;
  details?: Record<string, unknown>;
  allowlisted?: boolean;
}
export interface AiAssessmentView {
  riskLevel: string;
  confidence: number;
  summary: string;
  recommendedAction: string;
  categories?: string[];
  model?: string;
  at: string;
}
export interface RestrictionView {
  sub?: string;
  level: "throttled" | "restricted";
  until: string;
  reason: string;
  by: string;
  auto: boolean;
  createdAt: string;
  appeal?: { message: string; at: string } | null;
}
export interface SecurityOverview {
  mode: "enforce" | "monitor";
  emergencyStop: boolean;
  pauseFreeAi: boolean;
  today: { events: number; byKind: Record<string, number>; challenged: number; throttled: number; restricted: number; shadow: number };
  riskySubjects: { subject: string; score: number; kinds: Record<string, number>; updatedAt: string; ai: AiAssessmentView | null }[];
  restrictions: RestrictionView[];
  recentEvents: SecurityEvent[];
  ai: { enabled: boolean; model: string; available: boolean; unavailableReason: string | null; today: { analyses: number; usd: number; maxPerDay: number; maxDailyUsd: number }; breakerOpenUntil: string | null };
  signals: Record<string, string>;
}
export interface SubjectDetail {
  subject: string;
  score: number;
  thresholds: Record<string, number>;
  kinds: Record<string, number>;
  recent: { kind: string; at: string; note?: string }[];
  ai: AiAssessmentView | null;
  account: { sub: string; email: string; status: string; plan: string; createdAt: string; customerId?: string; signupNetwork: string | null } | null;
  restriction: RestrictionView | null;
  notes: { at: string; by: string; note: string }[];
  events: SecurityEvent[];
}

export interface AuditEntry {
  SK: string;
  actor: string;
  action: string;
  target?: string;
  details?: Record<string, unknown>;
  createdAt: string;
}

export interface PlatformConfig {
  features: Record<string, boolean>;
  disabledModels: string[];
  globalDailyRawCapUsd: number | null;
  freeDailyRawCapUsd: number | null;
  markupX: number;
  minMarkupX: number;
  /** Markup for Pay as you go accounts (never below markupX). */
  paygMarkupX: number;
  /** Markup per Codaq mode the customer picks manually. Auto and Free use markupX. */
  modeMarkupX: { fast: number; pro: number; max: number };
  /** Plan prices and credit; null = the built-in ones. */
  planPrices: PlanPrices | null;
  priceNoticeDays: number;
  maintenanceMessage: string;
  /** Set from Plans & models; the settings save leaves it alone (the server merges over the stored config). */
  planModels: Record<Plan, string[]> | null;
  bugReportEmail: string;
  contactEmail: string;
  billingCurrency: BillingCurrency;
  /** Units of billingCurrency per US dollar. */
  usdExchangeRate: number;
  supportModel: string;
  supportDailyCapUsd: number;
  diagnosticsMarkupX: number;
  /** Monitoring Agent: price is the plan's normal rate × priceMultiplier. */
  monitoringAgent: { enabled: boolean; priceMultiplier: number; defaultDailyBudgetUsd: number; defaultMaxFixesPerDay: number };
  videoClips: { enabled: boolean; maxPerTask: number; allowHd: boolean; paidPlansOnly: boolean; markupX: number };
  longTaskParts: number;
  longTaskMaxUsd: number;
  outreach: OutreachPolicyInfo;
  regression: { afterDeploy: "off" | "quick" | "full"; scheduled: "off" | "quick" | "full"; everyHours: number; maxUsdPerRun: number; retryFailures: boolean };
  spendingCaps: { enabled: boolean; presetsUsd: number[]; minUsd: number; maxUsd: number; allowCustom: boolean; defaultWarnPct: number[]; maxWarnings: number };
  updatedAt?: string;
  updatedBy?: string;
}

export interface Settings {
  config: PlatformConfig;
  features: Record<string, string>;
  /** minPlan is null when the model is on no plan. */
  selectableModels: { id: string; label: string; provider: string; minPlan: Plan | null; awaitingAccess: boolean }[];
  /** Deployed defaults, used when no console value is set. */
  capDefaults: { globalDailyRawCapMicro: number; freeDailyRawCapMicro: number };
  /** The most the console may raise each cap to. */
  capCeilings: { globalDailyRawCapMicro: number; freeDailyRawCapMicro: number };
  effectiveCaps: { globalDailyRawCapMicro: number; freeDailyRawCapMicro: number };
  capsToday: { rawCostMicro: number; freeRawCostMicro: number } | null;
  markupBounds: { min: number; max: number };
  integrations: { name: string; status: string; detail: unknown }[];
  /** Models AWS offers that aren't in Codaq's list, with the hourly real-call result. */
  newModels?: { id: string; name: string; provider: string; ok: boolean; checkedAt: string; since?: string }[];
  alarms: Alarm[];
  staff: { email: string; role: Role; enabled: boolean; status?: string; createdAt: string | null }[];
  permissions: { action: string; roles: string[] }[];
}

export type UserAction =
  | { action: "SET_STATUS"; status: "ACTIVE" | "SUSPENDED" | "BANNED"; reason: string }
  | { action: "ADJUST_CREDITS"; amountUsd: number; reason: string }
  | { action: "SET_PLAN"; plan: Plan; reason: string }
  | { action: "DELETE_ACCOUNT"; reason: string; confirmEmail: string }
  | { action: "RESTORE_ACCOUNT"; reason: string }
  | { action: "PURGE_ACCOUNT"; reason: string; confirmEmail: string };

export class AdminApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
  ) {
    super(message);
  }
}

async function call<T>(path: string, init: { method?: "GET" | "POST" | "PUT" | "DELETE"; body?: unknown; idempotencyKey?: string } = {}): Promise<T> {
  const [{ adminApiUrl }, token] = await Promise.all([getConfig(), idToken()]);
  if (!token) throw new AdminApiError(401, "UNAUTHORIZED", "Your session has ended. Sign in again.");
  const res = await fetch(`${adminApiUrl}${path}`, {
    method: init.method ?? (init.body ? "POST" : "GET"),
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
      ...(init.idempotencyKey ? { "idempotency-key": init.idempotencyKey } : {}),
    },
    body: init.body ? JSON.stringify(init.body) : undefined,
  });
  const data = (await res.json().catch(() => ({}))) as { error?: string; message?: string };
  if (!res.ok) {
    const message = res.status === 403 && data.error === "FORBIDDEN" ? "Your role doesn't allow this." : (data.message ?? `Request failed (${res.status})`);
    throw new AdminApiError(res.status, data.error ?? "ERROR", message);
  }
  return data as T;
}

const qs = (params: Record<string, string | number | undefined | null>) => {
  const s = new URLSearchParams(
    Object.entries(params)
      .filter(([, v]) => v !== undefined && v !== null && v !== "")
      .map(([k, v]) => [k, String(v)]),
  ).toString();
  return s ? `?${s}` : "";
};
const enc = encodeURIComponent;

export const adminApi = {
  me: () => call<{ staff: Staff }>("/v1/me"),
  overview: () => call<Overview>("/v1/overview"),

  users: (p: { q?: string; status?: string; plan?: string; cursor?: string | null } = {}) => call<{ users: UserSummary[]; cursor: Cursor }>(`/v1/users${qs(p)}`),
  user: (sub: string) => call<UserDetail>(`/v1/users/${enc(sub)}`),
  referrals: (sub: string) => call<{ referredBy: StaffReferral | null; referrals: StaffReferral[] }>(`/v1/users/${enc(sub)}/referrals`),
  referralReview: () => call<{ items: StaffReferral[] }>("/v1/referrals/review"),
  referralAction: (refereeSub: string, action: "approve" | "reject" | "revoke", note?: string, side?: "referrer" | "referee") => call<{ referral: StaffReferral }>(`/v1/referrals/${enc(refereeSub)}/actions`, { body: { action, note, side }, idempotencyKey: crypto.randomUUID() }),
  act: (sub: string, action: UserAction) => call<{ user: UserSummary }>(`/v1/users/${enc(sub)}/actions`, { body: action, idempotencyKey: crypto.randomUUID() }),

  ai: () => call<AiOps>("/v1/ai"),
  evals: () => call<{ runs: EvalRun[]; active: ActiveRegression | null }>("/v1/evals"),
  outreach: (ch: Channel = "outreach") => call<OutreachHome>(`/v1/${ch}`),
  outreachPreview: (body: ComposeBody & { segment: OutreachSegment }, ch: Channel = "outreach") => call<OutreachPreview>(`/v1/${ch}/preview`, { body }),
  outreachTest: (body: ComposeBody, ch: Channel = "outreach") => call<{ sentTo: string }>(`/v1/${ch}/test`, { body }),
  outreachSend: (body: ComposeBody & { templateId?: string; segment: OutreachSegment; reason: string; expectedRecipients: number }, ch: Channel = "outreach") => call<{ campaign: { id: string; recipients: number } }>(`/v1/${ch}/campaigns`, { body }),
  outreachCampaign: (id: string, status?: string, ch: Channel = "outreach") => call<{ campaign: OutreachCampaign; recipients: OutreachRecipient[] }>(`/v1/${ch}/campaigns/${enc(id)}${status ? `?status=${enc(status)}` : ""}`),
  outreachRetry: (id: string, reason: string, ch: Channel = "outreach") => call<{ requeued: number }>(`/v1/${ch}/campaigns/${enc(id)}/retry`, { body: { reason } }),
  outreachCancel: (id: string, reason: string, ch: Channel = "outreach") => call<{ cancelled: boolean }>(`/v1/${ch}/campaigns/${enc(id)}/cancel`, { body: { reason } }),
  outreachSaveTemplate: (body: ComposeBody & { id?: string; name: string }, ch: Channel = "outreach") => call<{ id: string }>(`/v1/${ch}/templates`, { body }),
  outreachDeleteTemplate: (id: string) => call<{ deleted: boolean }>("/v1/outreach/templates/delete", { body: { id } }),
  outreachStaff: () => call<{ staff: { sub: string; email: string; fullName: string; outreachGrant: boolean; outreachSender: OutreachSenderInfo | null }[] }>("/v1/outreach/staff"),
  outreachSetStaff: (sub: string, body: { grant?: boolean; sender?: { name: string; email: string; replyTo: string } | null; reason: string }) => call<{ updated: boolean; senderVerified?: boolean }>(`/v1/outreach/staff/${enc(sub)}`, { body }),
  runRegression: (suite: "quick" | "full") => call<{ started: boolean }>("/v1/evals/run", { body: { suite } }),
  stopRegression: (runId: string) => call<{ stopping: boolean }>("/v1/evals/stop", { body: { runId } }),
  generations: (p: { day?: string; cursor?: string | null } = {}) => call<{ day: string; generations: GenerationRow[]; cursor: Cursor }>(`/v1/generations${qs(p)}`),
  generation: (key: string) => call<{ generation: GenerationDetail }>(`/v1/generations/detail${qs({ key })}`),
  logs: (p: { fn?: string; level?: "error" | "warn" | "all"; hours?: number }) => call<{ function: string; functions: string[]; events: LogEvent[] }>(`/v1/logs${qs(p)}`),

  runs: (p: { scope?: "active" | "recent"; cursor?: string | null } = {}) => call<Runs>(`/v1/runs${qs(p)}`),
  runLogs: (sub: string, runId: string) => call<{ run: RunSummary; logs: LogEvent[] }>(`/v1/runs/${enc(sub)}/${enc(runId)}/logs`),
  stopRun: (sub: string, runId: string, reason: string) => call<{ run: RunSummary }>(`/v1/runs/${enc(sub)}/${enc(runId)}/stop`, { body: { reason } }),

  projects: (p: { cursor?: string | null } = {}) => call<{ projects: ProjectRow[]; cursor: Cursor }>(`/v1/projects${qs(p)}`),
  project: (sub: string, projectId: string) => call<ProjectDetail>(`/v1/projects/${enc(sub)}/${enc(projectId)}`),
  unpublish: (sub: string, projectId: string, reason: string) => call<{ ok: true; removedObjects: number }>(`/v1/projects/${enc(sub)}/${enc(projectId)}/unpublish`, { body: { reason } }),
  deployments: (p: { cursor?: string | null } = {}) =>
    call<{ deployments: Deployment[]; cursor: Cursor; last30d: { total: number; succeeded: number; failed: number } }>(`/v1/deployments${qs(p)}`),
  published: (p: { cursor?: string | null } = {}) => call<{ apps: PublishedApp[]; cursor: Cursor }>(`/v1/published${qs(p)}`),

  billing: (p: { kind?: string; cursor?: string | null } = {}) => call<Billing>(`/v1/billing${qs(p)}`),

  fraud: (p: { status?: "OPEN" | "RESOLVED" | "ALL"; cursor?: string | null } = {}) => call<{ alerts: FraudAlert[]; cursor: Cursor }>(`/v1/fraud${qs(p)}`),
  resolveFraud: (id: string, reason: string) => call<{ ok: true }>(`/v1/fraud/${enc(id)}/resolve`, { body: { reason } }),
  security: () => call<Security>("/v1/security"),
  securityOverview: () => call<SecurityOverview>("/v1/security/overview"),
  securityEvents: (day?: string, cursor?: string | null) => call<{ day: string; events: SecurityEvent[]; cursor: string | null }>(`/v1/security/events?${new URLSearchParams({ ...(day ? { day } : {}), ...(cursor ? { cursor } : {}) })}`),
  securitySubject: (subject: string) => call<SubjectDetail>(`/v1/security/subjects/${enc(subject)}`),
  clearRisk: (subject: string, reason: string) => call<{ ok: true }>(`/v1/security/subjects/${enc(subject)}/clear`, { body: { reason } }),
  analyseRisk: (subject: string, reason: string) => call<{ assessment: AiAssessmentView; outcome: string; review: boolean }>(`/v1/security/subjects/${enc(subject)}/analyse`, { body: { reason } }),
  restriction: (sub: string, action: "restrict" | "throttle" | "lift", reason: string, hours?: number) => call<{ restriction: RestrictionView | null }>(`/v1/security/accounts/${enc(sub)}/restriction`, { body: { action, reason, ...(hours ? { hours } : {}) } }),
  securityNote: (sub: string, note: string) => call<{ ok: true }>(`/v1/security/accounts/${enc(sub)}/notes`, { body: { note } }),
  securityPolicy: () => call<{ policy: Record<string, unknown> }>("/v1/security/policy"),
  updateSecurityPolicy: (policy: Record<string, unknown>, reason: string) => call<{ policy: Record<string, unknown>; changed: string[] }>("/v1/security/policy", { method: "PUT", body: { policy, reason } }),
  blockIp: (ip: string, reason: string) => call<{ ok: true }>("/v1/security/block-ip", { body: { ip, reason } }),
  unblockIp: (ip: string, reason: string) => call<{ ok: true }>("/v1/security/unblock-ip", { body: { ip, reason } }),

  audit: (p: { day?: string; actor?: string; cursor?: string | null } = {}) =>
    call<{ day: string | null; actor: string | null; entries: AuditEntry[]; cursor: Cursor }>(`/v1/audit${qs(p)}`),
  settings: () => call<Settings>("/v1/settings"),
  /** Write-only: the key is checked with Bachs and stored; it is never sent back. */
  connectBachs: (body: { secretKey: string; reason: string }) =>
    call<{ mode: "live" | "sandbox"; keyEnding: string; webhook: { url: string; endpointId: string; action: "created" | "rotated"; missingEvents: string[] }; activeWithinMinutes: number }>("/v1/settings/payments", {
      method: "PUT",
      body,
    }),
  saveCaps: (body: { globalDailyRawCapUsd: number | null; freeDailyRawCapUsd: number | null; reason: string }) =>
    call<{ config: PlatformConfig; effectiveCaps: Settings["effectiveCaps"] }>("/v1/settings/caps", { method: "PUT", body }),
  saveSettings: (body: Omit<PlatformConfig, "updatedAt" | "updatedBy" | "planModels" | "globalDailyRawCapUsd" | "freeDailyRawCapUsd"> & { reason: string }) => call<{ config: PlatformConfig }>("/v1/settings", { method: "PUT", body }),

  creditRequests: (p: { status?: CreditRequestStatus; cursor?: string | null } = {}) =>
    call<{ requests: CreditRequest[]; cursor: Cursor }>(`/v1/credit-requests${qs(p)}`),
  createCreditRequest: (body: { targetSub: string; amountUsd: number; reason: string; expiresAt: string; targetWorkspace?: string }) =>
    call<{ request: CreditRequest }>("/v1/credit-requests", { body }),
  approveCredit: (id: string, reason: string) => call<{ request: CreditRequest }>(`/v1/credit-requests/${enc(id)}/approve`, { body: { reason } }),
  rejectCredit: (id: string, reason: string) => call<{ request: CreditRequest }>(`/v1/credit-requests/${enc(id)}/reject`, { body: { reason } }),
  revokeCredit: (id: string, reason: string) => call<{ request: CreditRequest; reclaimedMicro: number }>(`/v1/credit-requests/${enc(id)}/revoke`, { body: { reason } }),

  tickets: (p: { status?: string; cursor?: string | null; channel?: "live"; department?: string; mine?: "1" } = {}) => call<{ tickets: Ticket[]; cursor: Cursor }>(`/v1/support/tickets${qs(p)}`),
  ticket: (id: string) => call<TicketDetail>(`/v1/support/tickets/${enc(id)}`),
  assignees: () => call<{ assignees: Assignee[]; departments: Department[] }>("/v1/support/assignees"),
  transferTicket: (id: string, body: { department: Department; assigneeSub?: string; note: string }) => call<TicketDetail>(`/v1/support/tickets/${enc(id)}/transfer`, { body }),
  updateProfile: (body: { fullName: string; title?: string }) => call<{ profile: { fullName: string; title?: string; departments: Department[] } }>("/v1/me/profile", { method: "PUT", body }),
  setStaffDepartments: (sub: string, departments: Department[], reason: string) => call<{ profile: unknown }>(`/v1/staff/${enc(sub)}/departments`, { body: { departments, reason } }),
  ambassadors: (p: { status?: string; cursor?: string | null } = {}) => call<{ applications: AmbassadorApplication[]; cursor: Cursor }>(`/v1/ambassadors${qs(p)}`),
  decideAmbassador: (sub: string, body: { decision: "approved" | "rejected"; note?: string; reason: string }) =>
    call<{ application: AmbassadorApplication }>(`/v1/ambassadors/${encodeURIComponent(sub)}/decision`, { body }),
  investigateTicket: (id: string) => call<{ investigation: Investigation }>(`/v1/support/tickets/${enc(id)}/investigate`, { body: {} }),
  replyTicket: (id: string, body: string, internal: boolean) =>
    call<TicketDetail>(`/v1/support/tickets/${enc(id)}/reply`, { body: { body, internal } }),
  updateTicket: (id: string, body: { status?: string; priority?: string; assignToMe?: boolean; unassign?: boolean; overrideReason?: string }) =>
    call<TicketDetail>(`/v1/support/tickets/${enc(id)}/update`, { body }),

  subscriptions: (p: { filter?: SubscriptionFilter; cursor?: string | null } = {}) => call<{ subscriptions: SubscriptionRow[]; cursor: Cursor }>(`/v1/subscriptions${qs(p)}`),
  subscriptionAction: (sub: string, body: SubscriptionAction) =>
    call<{ subscription: SubscriptionRow | null; refunded: unknown }>(`/v1/subscriptions/${enc(sub)}/actions`, { body, idempotencyKey: crypto.randomUUID() }),

  plans: () => call<PlansOverview>("/v1/plans"),
  savePlanModels: (body: { planModels: Record<Plan, string[]>; notifyCustomers: boolean; reason: string }) =>
    call<{ planModels: Record<Plan, string[]>; changes: PlanChange[]; broadcast: Broadcast | null }>("/v1/plans/models", { method: "PUT", body }),

  aiUsage: (days: number) => call<AiUsage>(`/v1/ai/usage${qs({ days })}`),

  cases: (p: { status?: CaseStatus | "all"; cursor?: string | null } = {}) => call<{ cases: Case[]; cursor: Cursor }>(`/v1/cases${qs(p)}`),
  createCase: (body: { title: string; description: string; severity: CaseSeverity; ticketId?: string; customer?: string }) => call<{ case: Case }>("/v1/cases", { body }),
  case: (id: string) => call<CaseDetail>(`/v1/cases/${enc(id)}`),
  addCaseNote: (id: string, body: string) => call<CaseDetail>(`/v1/cases/${enc(id)}/notes`, { body: { body } }),
  updateCase: (id: string, body: { status?: CaseStatus; severity?: CaseSeverity; assignToMe?: boolean; unassign?: boolean; resolution?: string; linkTicketId?: string }) =>
    call<CaseDetail>(`/v1/cases/${enc(id)}/update`, { body }),

  knowledge: () => call<Knowledge>("/v1/knowledge"),
  createArticle: (body: ArticleInput) => call<{ article: Article }>("/v1/knowledge", { body }),
  updateArticle: (id: string, body: ArticleInput) => call<{ article: Article }>(`/v1/knowledge/${enc(id)}`, { method: "PUT", body }),
  deleteArticle: (id: string) => call<{ ok: true }>(`/v1/knowledge/${enc(id)}`, { method: "DELETE" }),
  testAssistant: (question: string) =>
    call<{ reply: string; topic: string; needsHuman: boolean; handoff: { available: boolean; reason?: string } }>("/v1/knowledge/test", { body: { question } }),

  staff: () => call<StaffList>("/v1/staff"),
  inviteStaff: (body: { email: string; role: string; departments: Department[]; reason: string }) => call<{ invite: StaffInvite; note: string }>("/v1/staff/invite", { body }),
  changeStaffRole: (sub: string, role: string, reason: string) => call<{ ok: true; email: string; role: string }>(`/v1/staff/${enc(sub)}/role`, { body: { role, reason } }),
  revokeStaff: (sub: string, reason: string) => call<{ ok: true; email: string }>(`/v1/staff/${enc(sub)}/revoke`, { body: { reason } }),
};

export interface AmbassadorApplication {
  sub: string;
  email: string;
  username?: string;
  fullName: string;
  country: string;
  role: string;
  building: string;
  goals: string;
  howCodaqHelps: string;
  whyAmbassador: string;
  community?: string;
  hoursPerWeek: string;
  links: string[];
  status: "pending" | "approved" | "rejected";
  createdAt: string;
  updatedAt: string;
  decidedBy?: string;
  decidedAt?: string;
  note?: string;
}

export interface Ticket {
  id: string;
  ref: string;
  sub: string;
  email: string;
  subject: string;
  category: string;
  priority: string;
  status: string;
  projectId?: string;
  messageCount: number;
  lastAuthor: "customer" | "staff";
  assignee?: string;
  assigneeName?: string;
  assigneeSub?: string;
  department?: Department;
  createdAt: string;
  updatedAt: string;
  /** "live": live chat (paid plans), answered on screen in real time. */
  channel?: "live";
}
export interface TicketMessage {
  id: string;
  author: "customer" | "staff";
  authorName: string;
  body: string;
  createdAt: string;
  internal?: boolean;
  context?: string;
}

export interface TicketEvent {
  id: string;
  kind: "assigned" | "unassigned" | "transferred" | "status" | "priority";
  byName: string;
  byEmail: string;
  note?: string;
  from?: string;
  to?: string;
  createdAt: string;
}
export interface TicketCustomer {
  sub: string;
  name: string | null;
  email: string;
  username: string | null;
  customerId: string | null;
  plan: Plan;
  status: AccountStatus;
  balanceMicro: number;
  createdAt: string | null;
  projects: number | null;
  otherTickets: number;
  subscription: { plan: string; interval: string; status: string; renews: boolean; periodEnd: string } | null;
}
export interface TicketDetail {
  ticket: Ticket;
  messages: TicketMessage[];
  events?: TicketEvent[];
  /** The account facts for whoever opened it (null for website visitors). */
  customer?: TicketCustomer | null;
  /** The latest AI investigation of this request (support agent), when the stage has it. */
  investigation?: Investigation | null;
  supportAgent?: boolean;
}
export interface Investigation {
  status: "running" | "done" | "failed";
  byName: string;
  startedAt: string;
  finishedAt?: string;
  steps: string[];
  error?: string;
  result?: {
    summary: string;
    likelyCause: string;
    confidence: "high" | "medium" | "low";
    evidence: string[];
    draftReply: string;
    proposedActions: { action: string; reason: string }[];
    needsEngineering: boolean;
    unverified: string[];
  };
}
export interface Assignee {
  sub: string;
  name: string;
  email: string;
  title?: string;
  departments: Department[];
}

export interface StaffMember {
  sub: string;
  email: string;
  name?: string;
  title?: string;
  departments?: Department[];
  roles: string[];
  primaryRole: string | null;
  enabled: boolean;
  status?: string;
  createdAt: string | null;
}
export interface StaffInvite {
  id: string;
  email: string;
  role: string;
  departments?: Department[];
  status: string;
  invitedBy?: string;
  expiresAt: string;
  createdAt?: string;
}
/** Readable name for a role id: "BILLING_FINANCE_ADMIN" → "Billing finance admin". ADMIN is the legacy super admin. */
export const roleLabel = (role: string | null | undefined) => {
  if (!role) return "No role";
  if (role === "ADMIN") return "Super admin";
  const s = role.replace(/_/g, " ").toLowerCase();
  return s.charAt(0).toUpperCase() + s.slice(1);
};

export interface StaffList {
  staff: StaffMember[];
  invites: StaffInvite[];
  assignableRoles: string[];
  departments?: Department[];
}

export type CreditRequestStatus = "pending" | "approved" | "rejected" | "expired" | "revoked";
export interface CreditRequest {
  id: string;
  status: CreditRequestStatus;
  targetSub: string;
  targetEmail: string | null;
  targetWorkspace: string | null;
  amountMicro: number;
  reason: string;
  expiresAt: string;
  requestedByEmail: string;
  requestedBySub: string;
  requestedAt: string;
  approvedByEmail: string | null;
  approvedAt: string | null;
  rejectedByEmail: string | null;
  rejectedAt: string | null;
  revokedByEmail: string | null;
  revokedAt: string | null;
  decisionReason: string | null;
  reclaimedMicro: number | null;
  createdAt: string;
}

export type SubscriptionFilter = "all" | "attention" | "active" | "past_due" | "canceled" | "ended";
export interface SubscriptionRow {
  sub: string;
  customerId: string | null;
  email: string;
  accountStatus: string;
  plan: Plan;
  planName: string;
  interval: string;
  status: "active" | "past_due" | "canceled" | "ended" | string;
  amountMinor: number;
  currency: string;
  currentPeriodEnd: string;
  cancelAtPeriodEnd: boolean;
  nextAttemptAt: string | null;
  failedAttempts: number;
  lastError: string | null;
  lastPaidAt: string | null;
  card: { brand: string; last4: string; expMonth: number | string; expYear: number | string } | null;
  flags: string[];
}
export type SubscriptionAction =
  | { action: "CANCEL_AT_PERIOD_END"; reason: string }
  | { action: "RESUME"; reason: string }
  | { action: "END_NOW"; reason: string; refundLastPayment: boolean }
  | { action: "REFUND"; reason: string; amountMinor?: number };

export interface PlanChange {
  planName: string;
  added: string[];
  removed: string[];
}
export interface Broadcast {
  id: string;
  status: "queued" | "sending" | "done" | "failed";
  changes: PlanChange[];
  createdBy: string;
  createdAt: string;
  sent: number;
  skipped: number;
  failed: number;
  finishedAt?: string;
}
export interface PlansOverview {
  plans: { id: Plan; name: string; priceMicro: number; agent: boolean; models: string[] }[];
  models: { id: string; label: string; provider: string; tier: string; awaitingAccess: boolean; disabled: boolean }[];
  usingDefaults: boolean;
  defaults: Record<Plan, string[]>;
  broadcasts: Broadcast[];
}

export interface AiUsage {
  days: number;
  from: string;
  to: string;
  models: {
    bedrockModelId: string;
    id: string | null;
    label: string;
    provider: string;
    invocations: number;
    inputTokens: number;
    outputTokens: number;
    throttles: number;
    errors: number;
    /** null when the model isn't in Codaq's catalog (no price known). */
    estimatedCostUsd: number | null;
    codaqRequests: number;
    codaqChargedUsd: number;
  }[];
  mostUsed: { label: string; invocations: number } | null;
  mostExpensive: { label: string; estimatedCostUsd: number | null } | null;
  estimatedTotalUsd: number;
  daily: { day: string; usd: number }[];
  billed: { usd: number; byService: { service: string; usd: number }[]; at: string } | null;
  supportAssistant: { requests: number; rawUsd: number; handoffs: number };
}

export type CaseStatus = "open" | "investigating" | "solved" | "closed";
export type CaseSeverity = "low" | "medium" | "high" | "critical";
export interface Case {
  id: string;
  ref: string;
  title: string;
  description: string;
  severity: CaseSeverity;
  status: CaseStatus;
  assignee: string | null;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  customers: { sub: string; email: string; customerId?: string }[];
  tickets: { id: string; ref: string; subject: string }[];
  resolution?: string;
  solvedAt?: string;
  solvedBy?: string;
}
export interface CaseEvent {
  kind: "created" | "note" | "status" | "severity" | "assignee" | "link";
  by: string;
  at: string;
  text?: string;
  from?: string;
  to?: string | null;
  ticket?: string;
}
export interface CaseDetail {
  case: Case;
  timeline: CaseEvent[];
}

export interface Article {
  id: string;
  title: string;
  body: string;
  tags: string[];
  status: "published" | "draft";
  updatedBy: string;
  updatedAt: string;
  createdAt: string;
}
export type ArticleInput = Pick<Article, "title" | "body" | "tags" | "status">;
export interface Knowledge {
  articles: Article[];
  builtin: { id: string; title: string; tags: string[]; body: string }[];
  questions: { at: string; question: string; reply: string; topic: string; needsHuman: boolean; plan?: string; signedIn: boolean }[];
  model: string;
}

/**
 * Permission-based capability checks, derived from the staff member's role via the shared
 * ROLE_PERMISSIONS matrix. The server re-checks every protected action independently; these only
 * decide what the UI shows. Each staff account holds a single assigned role.
 */
export const can = {
  has: (role: Role, perm: Permission | Permission[]) => hasPermission(permissionsForRoles([role]), perm),
  act: (role: Role) => can.has(role, "users:write"),
  ban: (role: Role) => can.has(role, "users:ban"),
  setPlan: (role: Role) => can.has(role, "users:setplan"),
  stopRun: (role: Role) => can.has(role, "runtime:write"),
  runRegression: (role: Role) => can.has(role, "settings:write") || can.has(role, "plans:write"),
  readLogs: (role: Role) => can.has(role, "logs:read"),
  unpublish: (role: Role) => can.has(role, "projects:write"),
  blockIp: (role: Role) => can.has(role, "security:write"),
  /** Restrict accounts, clear scores, run AI analysis, edit the security policy. */
  securityWrite: (role: Role) => can.has(role, "security:write"),
  /** Lift / throttle, add case notes (support handles appeals). */
  fraudWrite: (role: Role) => can.has(role, "fraud:write"),
  audit: (role: Role) => can.has(role, "audit:read"),
  settings: (role: Role) => can.has(role, "settings:read"),
  creditAlloc: (role: Role) => can.has(role, ["credit:request", "credit:approve"]),
  manageStaff: (role: Role) => can.has(role, "staff:manage"),
  paymentKeys: (roles: string[]) => hasPermission(permissionsForRoles(roles), "payments:keys"),
  lowerCaps: (roles: string[]) => hasPermission(permissionsForRoles(roles), ["caps:lower", "caps:raise"]),
  raiseCaps: (roles: string[]) => hasPermission(permissionsForRoles(roles), "caps:raise"),
  readSupport: (role: Role) => can.has(role, "support:read"),
  writeSupport: (role: Role) => can.has(role, "support:write"),
  writeBilling: (role: Role) => can.has(role, "billing:write"),
  writePlans: (role: Role) => can.has(role, "plans:write"),
  readCases: (role: Role) => can.has(role, "cases:read"),
  writeCases: (role: Role) => can.has(role, "cases:write"),
  writeKb: (role: Role) => can.has(role, "kb:write"),
  creditLimitUsd: (role: Role) => creditLimitUsdForRoles([role]),
  /** Super admins (and legacy ADMIN) are managed by the account owner, never from the console. */
  isSuperAdmin: (roles: string[]) => isSuperAdmin(roles),
};

export interface StaffReferralSide {
  status: "pending" | "review" | "active" | "rejected" | "revoked";
  qualifiedAt?: string;
  activatedAt?: string;
  revokedAt?: string;
  qualifyingReference?: string;
  shortfallMicro?: number;
  decidedBy?: string;
  note?: string;
  flags?: string[];
}

/** One referral: two independent $10 rewards, each unlocked by its owner's own paid plan. */
export interface StaffReferral {
  refereeSub: string;
  referrerSub: string;
  refereeEmailMasked: string;
  referrer?: StaffReferralSide;
  referee?: StaffReferralSide;
  /** Older records only. */
  status?: StaffReferralSide["status"];
  flags: string[];
  rewardMicro: number;
  createdAt: string;
  qualifiedAt?: string;
  activatedAt?: string;
  revokedAt?: string;
  qualifyingReference?: string;
  shortfallMicro?: number;
  decidedBy?: string;
  note?: string;
}

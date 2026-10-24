"use client";

import { creditLimitUsdForRoles, hasPermission, permissionsForRoles, type AdminRole, type Permission } from "@codaq/core";
import { idToken } from "./auth";
import { getConfig } from "./config";

/** Typed client for the Codaq Admin API (services/api/src/admin/handler.ts). */

/** Any assigned role name (seven enterprise roles + three legacy roles). */
export type Role = AdminRole | string;
export type AccountStatus = "ACTIVE" | "PAUSED" | "FLAGGED_FOR_FRAUD" | "SUSPENDED" | "BANNED" | "PENDING_DELETION";
export type Plan = "FREE" | "PRO" | "SCALE" | "TEAM";
type Cursor = string | null;

export interface Staff {
  sub: string;
  email: string;
  role: Role;
  roles?: string[];
  permissions?: string[];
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
  stripeCustomerId?: string;
  stripeSubscriptionId?: string;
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
}

export interface EvalRun {
  createdAt: string;
  metrics: Record<string, string | number>;
  results: { id: string; category: string; split: string; passed: boolean; failures: string[]; latencyMs: number; chargedMicro: number }[];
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
  security: { summary: { high: number; medium: number; low: number }; findings: { severity: string; file: string; line: number; message: string }[] } | null;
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
  maintenanceMessage: string;
  updatedAt?: string;
  updatedBy?: string;
}

export interface Settings {
  config: PlatformConfig;
  features: Record<string, string>;
  selectableModels: { id: string; label: string; provider: string; minPlan: Plan; awaitingAccess: boolean }[];
  hardCaps: { globalDailyRawCapMicro: number; freeDailyRawCapMicro: number };
  effectiveCaps: { globalDailyRawCapMicro: number; freeDailyRawCapMicro: number };
  markupBounds: { min: number; max: number };
  integrations: { name: string; status: string; detail: unknown }[];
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

async function call<T>(path: string, init: { method?: "GET" | "POST" | "PUT"; body?: unknown; idempotencyKey?: string } = {}): Promise<T> {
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
  act: (sub: string, action: UserAction) => call<{ user: UserSummary }>(`/v1/users/${enc(sub)}/actions`, { body: action, idempotencyKey: crypto.randomUUID() }),

  ai: () => call<AiOps>("/v1/ai"),
  evals: () => call<{ runs: EvalRun[] }>("/v1/evals"),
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
  blockIp: (ip: string, reason: string) => call<{ ok: true }>("/v1/security/block-ip", { body: { ip, reason } }),
  unblockIp: (ip: string, reason: string) => call<{ ok: true }>("/v1/security/unblock-ip", { body: { ip, reason } }),

  audit: (p: { day?: string; actor?: string; cursor?: string | null } = {}) =>
    call<{ day: string | null; actor: string | null; entries: AuditEntry[]; cursor: Cursor }>(`/v1/audit${qs(p)}`),
  settings: () => call<Settings>("/v1/settings"),
  saveSettings: (body: Omit<PlatformConfig, "updatedAt" | "updatedBy"> & { reason: string }) => call<{ config: PlatformConfig }>("/v1/settings", { method: "PUT", body }),

  creditRequests: (p: { status?: CreditRequestStatus; cursor?: string | null } = {}) =>
    call<{ requests: CreditRequest[]; cursor: Cursor }>(`/v1/credit-requests${qs(p)}`),
  createCreditRequest: (body: { targetSub: string; amountUsd: number; reason: string; expiresAt: string; targetWorkspace?: string }) =>
    call<{ request: CreditRequest }>("/v1/credit-requests", { body }),
  approveCredit: (id: string, reason: string) => call<{ request: CreditRequest }>(`/v1/credit-requests/${enc(id)}/approve`, { body: { reason } }),
  rejectCredit: (id: string, reason: string) => call<{ request: CreditRequest }>(`/v1/credit-requests/${enc(id)}/reject`, { body: { reason } }),
  revokeCredit: (id: string, reason: string) => call<{ request: CreditRequest; reclaimedMicro: number }>(`/v1/credit-requests/${enc(id)}/revoke`, { body: { reason } }),

  tickets: (p: { status?: string; cursor?: string | null } = {}) => call<{ tickets: Ticket[]; cursor: Cursor }>(`/v1/support/tickets${qs(p)}`),
  ticket: (id: string) => call<{ ticket: Ticket; messages: TicketMessage[] }>(`/v1/support/tickets/${enc(id)}`),
  replyTicket: (id: string, body: string, internal: boolean) =>
    call<{ ticket: Ticket; messages: TicketMessage[] }>(`/v1/support/tickets/${enc(id)}/reply`, { body: { body, internal } }),
  updateTicket: (id: string, body: { status?: string; priority?: string; assignToMe?: boolean; unassign?: boolean }) =>
    call<{ ticket: Ticket; messages: TicketMessage[] }>(`/v1/support/tickets/${enc(id)}/update`, { body }),

  staff: () => call<StaffList>("/v1/staff"),
  inviteStaff: (body: { email: string; role: string; reason: string }) => call<{ invite: StaffInvite; note: string }>("/v1/staff/invite", { body }),
  changeStaffRole: (sub: string, role: string, reason: string) => call<{ ok: true; email: string; role: string }>(`/v1/staff/${enc(sub)}/role`, { body: { role, reason } }),
  revokeStaff: (sub: string, reason: string) => call<{ ok: true; email: string }>(`/v1/staff/${enc(sub)}/revoke`, { body: { reason } }),
};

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
  createdAt: string;
  updatedAt: string;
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

export interface StaffMember {
  sub: string;
  email: string;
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
  status: string;
  invitedBy?: string;
  expiresAt: string;
  createdAt?: string;
}
export interface StaffList {
  staff: StaffMember[];
  invites: StaffInvite[];
  assignableRoles: string[];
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

/** UI-side mirror of the server's role rules (the server enforces them regardless). */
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
  readLogs: (role: Role) => can.has(role, "logs:read"),
  unpublish: (role: Role) => can.has(role, "projects:write"),
  blockIp: (role: Role) => can.has(role, "security:write"),
  audit: (role: Role) => can.has(role, "audit:read"),
  settings: (role: Role) => can.has(role, "settings:read"),
  creditAlloc: (role: Role) => can.has(role, ["credit:request", "credit:approve"]),
  manageStaff: (role: Role) => can.has(role, "staff:manage"),
  readSupport: (role: Role) => can.has(role, "support:read"),
  writeSupport: (role: Role) => can.has(role, "support:write"),
  creditLimitUsd: (role: Role) => creditLimitUsdForRoles([role]),
};

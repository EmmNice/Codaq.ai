"use client";

import { idToken } from "./auth";
import { getConfig } from "./config";

/** Typed client for the Codaq Admin API (services/api/src/admin/handler.ts). */

export type Role = "VIEWER" | "SUPPORT" | "ADMIN";
export type AccountStatus = "ACTIVE" | "PAUSED" | "FLAGGED_FOR_FRAUD" | "SUSPENDED" | "BANNED";
export type Plan = "FREE" | "PRO" | "SCALE" | "ENTERPRISE";

export interface Staff {
  sub: string;
  email: string;
  role: Role;
}

export interface Stats {
  totalUsers: number;
  generations: number;
  rawCostMicro: number;
  chargedMicro: number;
  freeRawCostMicro: number;
  shortfallMicro: number;
  creditsGrantedMicro: number;
  grossMarginPct: number;
  daily: { day: string; rawCostMicro: number; chargedMicro: number; generations: number }[];
}

export interface Health {
  stage: string;
  time: string;
  spendCaps: {
    globalDailyRawCapMicro: number;
    globalDailyRawUsedMicro: number;
    freeDailyRawCapMicro: number;
    freeDailyRawUsedMicro: number;
    generationPaused: boolean;
    freeGenerationPaused: boolean;
  };
}

export interface UserSummary {
  sub: string;
  email: string;
  name?: string;
  plan: Plan;
  status: AccountStatus;
  balanceMicro: number;
  periodCreditsMicro: number;
  lifetimeSpendMicro: number;
  lifetimeRawCostMicro: number;
  promptCount: number;
  signupIp?: string;
  flaggedReason?: string;
  stripeCustomerId?: string;
  currentPeriodEnd?: string;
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

export interface UserDetail {
  user: UserSummary;
  ledger: LedgerEntry[];
  projects: { projectId: string; name: string; version: number; publishedUrl?: string; updatedAt: string }[];
  fraudAlerts: FraudAlert[];
}

export interface AuditEntry {
  SK: string;
  actor: string;
  action: string;
  target?: string;
  details?: Record<string, unknown>;
  createdAt: string;
}

export type UserAction =
  | { action: "SET_STATUS"; status: "ACTIVE" | "SUSPENDED" | "BANNED"; reason: string }
  | { action: "ADJUST_CREDITS"; amountUsd: number; reason: string }
  | { action: "SET_PLAN"; plan: Plan; reason: string };

export class AdminApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
  ) {
    super(message);
  }
}

async function call<T>(path: string, init: { method?: "GET" | "POST"; body?: unknown; idempotencyKey?: string } = {}): Promise<T> {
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
  if (!res.ok) throw new AdminApiError(res.status, data.error ?? "ERROR", data.message ?? `Request failed (${res.status})`);
  return data as T;
}

const qs = (params: Record<string, string | undefined>) => {
  const s = new URLSearchParams(Object.entries(params).filter((e): e is [string, string] => Boolean(e[1]))).toString();
  return s ? `?${s}` : "";
};

export const adminApi = {
  me: () => call<{ staff: Staff }>("/v1/me"),
  stats: () => call<Stats>("/v1/stats"),
  health: () => call<Health>("/v1/health"),
  users: (p: { q?: string; status?: string; cursor?: string } = {}) =>
    call<{ users: UserSummary[]; cursor: string | null }>(`/v1/users${qs(p)}`),
  user: (sub: string) => call<UserDetail>(`/v1/users/${encodeURIComponent(sub)}`),
  act: (sub: string, action: UserAction) =>
    call<{ user: UserSummary }>(`/v1/users/${encodeURIComponent(sub)}/actions`, { body: action, idempotencyKey: crypto.randomUUID() }),
  fraud: (p: { status?: "OPEN" | "RESOLVED" | "ALL"; cursor?: string } = {}) =>
    call<{ alerts: FraudAlert[]; cursor: string | null }>(`/v1/fraud${qs(p)}`),
  resolveFraud: (id: string, reason: string) => call<{ ok: true }>(`/v1/fraud/${encodeURIComponent(id)}/resolve`, { body: { reason } }),
  audit: (p: { day?: string; cursor?: string } = {}) =>
    call<{ day: string; entries: AuditEntry[]; cursor: string | null }>(`/v1/audit${qs(p)}`),
};

export const can = {
  act: (role: Role) => role === "SUPPORT" || role === "ADMIN",
  ban: (role: Role) => role === "ADMIN",
  setPlan: (role: Role) => role === "ADMIN",
  audit: (role: Role) => role === "ADMIN",
  creditLimitUsd: (role: Role) => (role === "ADMIN" ? 1000 : role === "SUPPORT" ? 50 : 0),
};

"use client";

import { idToken } from "./auth";
import { getConfig } from "./config";

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public details?: Record<string, unknown>,
  ) {
    super(message);
  }
}

export async function api<T = unknown>(path: string, init: { method?: string; body?: unknown; auth?: boolean } = {}): Promise<T> {
  const { httpApiUrl } = await getConfig();
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (init.auth !== false) {
    const token = await idToken();
    if (!token) throw new ApiError(401, "UNAUTHORIZED", "Please log in.");
    headers.authorization = `Bearer ${token}`;
  }
  const res = await fetch(`${httpApiUrl}${path}`, {
    method: init.method ?? (init.body ? "POST" : "GET"),
    headers,
    body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
  });
  const data = (await res.json().catch(() => ({}))) as { error?: string; message?: string; details?: Record<string, unknown> };
  if (!res.ok) throw new ApiError(res.status, data.error ?? "ERROR", data.message ?? `Request failed (${res.status})`, data.details);
  return data as T;
}

export interface Me {
  sub: string;
  email: string;
  name?: string;
  plan: "FREE" | "PRO" | "SCALE" | "TEAM";
  status: string;
  balanceMicro: number;
  periodCreditsMicro: number;
  currentPeriodEnd?: string;
  promptCount: number;
  createdAt?: string;
  purgeAfter?: string;
  models: { id: string; label: string; provider: string; description: string; tier: string }[];
}

export interface Project {
  projectId: string;
  name: string;
  description?: string;
  version: number;
  fileCount: number;
  createdAt: string;
  updatedAt: string;
  lastModel?: string;
  publishedUrl?: string;
  publishedAt?: string;
  publishedVersion?: number;
  deployments?: Record<string, { url: string; dashboardUrl?: string; mode?: string; note?: string; deployedAt?: string }>;
  importedFrom?: { host: "github" | "gitlab"; repo: string; ref: string; url?: string };
}

export const account = {
  updateName: (name: string) => api<{ name: string }>("/me", { method: "PUT", body: { name } }),
  deleteAccount: (confirmEmail: string) => api<{ purgeAfter: string }>("/me", { method: "DELETE", body: { confirmEmail } }),
  deleteProject: (projectId: string) => api<{ ok: true; database: string | null }>(`/projects/${projectId}`, { method: "DELETE" }),
};

export interface Generation {
  generationId: string;
  prompt: string;
  message: string;
  files: string[];
  /** Files this generation created (the rest of `files` were edited). */
  created?: string[];
  plan?: string[];
  mode?: "chat" | "agent";
  model: string;
  chargedMicro: number;
  stopped?: string;
  /** Project version produced by this generation (restorable checkpoint). */
  version?: number;
  security?: SecurityReport;
  /** Platform-verified checks run after the reply (not claims made by the model). */
  checks?: BuildChecks;
  intent?: string;
  createdAt: string;
}

export interface BuildChecks {
  build: { status: "passed" | "failed" | "not-applicable"; errors: string[]; warnings: number };
  skippedPaths?: string[];
}

export interface SecurityFinding {
  rule: string;
  severity: "HIGH" | "MEDIUM" | "LOW";
  file: string;
  line: number;
  message: string;
}

export interface SecurityReport {
  findings: SecurityFinding[];
  summary: { high: number; medium: number; low: number };
}

// ── Support ────────────────────────────────────────────────────────────────
export type TicketStatus = "open" | "pending_customer" | "resolved" | "closed";
export interface SupportTicket {
  id: string;
  ref: string;
  email: string;
  subject: string;
  category: string;
  priority: string;
  status: TicketStatus;
  projectId?: string;
  messageCount: number;
  lastAuthor: "customer" | "staff";
  createdAt: string;
  updatedAt: string;
}
export interface SupportMessage {
  id: string;
  author: "customer" | "staff";
  authorName: string;
  body: string;
  createdAt: string;
}

export const support = {
  list: () => api<{ tickets: SupportTicket[]; categories: Record<string, string>; priorities: string[] }>("/support/tickets"),
  create: (body: { subject: string; body: string; category: string; priority: string; projectId?: string; context?: string }) =>
    api<{ ticket: SupportTicket }>("/support/tickets", { body }),
  get: (id: string) => api<{ ticket: SupportTicket; messages: SupportMessage[] }>(`/support/tickets/${encodeURIComponent(id)}`),
  reply: (id: string, body: string) => api<{ ticket: SupportTicket; messages: SupportMessage[] }>(`/support/tickets/${encodeURIComponent(id)}/messages`, { body: { body } }),
  setStatus: (id: string, status: "open" | "closed") => api<{ ticket: SupportTicket; messages: SupportMessage[] }>(`/support/tickets/${encodeURIComponent(id)}/status`, { body: { status } }),
};

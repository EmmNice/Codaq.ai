import type { FileMap } from "@codaq/core/preview";
import { idToken } from "./auth";
import { config } from "./config";
import { OFFLINE_MESSAGE, TIMEOUT_MESSAGE, userMessage } from "./errors";

/**
 * Platform API client. Same contract as apps/web/src/lib/api.ts (Bearer Cognito ID token,
 * `{ error, message, details }` errors). Only the endpoints the mobile app uses are wrapped;
 * the response types are copied from the web app until they move into @codaq/core.
 */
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
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (init.auth !== false) {
    const token = await idToken();
    if (!token) throw new ApiError(401, "UNAUTHORIZED", "Please sign in again.");
    headers.authorization = `Bearer ${token}`;
  }
  let res: Response;
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), 30_000);
  try {
    res = await fetch(`${config.httpApiUrl}${path}`, {
      method: init.method ?? (init.body !== undefined ? "POST" : "GET"),
      headers,
      body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
      signal: abort.signal,
    });
  } catch (e) {
    throw abort.signal.aborted ? new ApiError(0, "TIMEOUT", TIMEOUT_MESSAGE) : new ApiError(0, "NETWORK", OFFLINE_MESSAGE, { cause: userMessage(e) });
  } finally {
    clearTimeout(timer);
  }
  const data = (await res.json().catch(() => ({}))) as { error?: string; message?: string; details?: Record<string, unknown> };
  if (!res.ok) {
    // Server messages are written for customers; anything else gets a plain sentence.
    const fallback =
      res.status === 429 ? "You're doing that too often. Wait a moment and try again." : res.status >= 500 ? "Codaq is having trouble right now. Please try again in a moment." : res.status === 401 ? "Please log in again." : `Request failed (${res.status}).`;
    throw new ApiError(res.status, data.error ?? "ERROR", data.message ? userMessage({ message: data.message }) : fallback, data.details);
  }
  return data as T;
}

export type PlanId = "FREE" | "PAYG" | "PRO" | "SCALE" | "TEAM";

export interface ModelOption {
  id: string;
  label: string;
  provider: string;
  description: string;
  tier: string;
  available: boolean;
  /** Optional: API deploys older than the client don't send it (crashed the picker on device). */
  minPlan?: PlanId;
}

export interface Me {
  sub: string;
  email: string;
  name?: string;
  plan: PlanId;
  status: string;
  balanceMicro: number;
  periodCreditsMicro: number;
  currentPeriodEnd?: string;
  promptCount: number;
  /** Tasks running on the account (reserved, not yet settled). Missing on older API deploys. */
  activeGenerations?: number;
  models: ModelOption[];
  limits?: { agent: boolean; extraWorkspaces: number; membersPerWorkspace: number; removeBadge: boolean; parallelTasks: number; boost: boolean };
  firstName?: string;
  lastName?: string;
  username?: string;
  /** Public customer ID (cdq_…) to quote to support. */
  customerId?: string | null;
}

export interface Project {
  projectId: string;
  name: string;
  description?: string;
  version: number;
  fileCount: number;
  createdAt: string;
  updatedAt: string;
  publishedUrl?: string;
  publishedAt?: string;
  workspaceId?: string;
  role?: "owner" | "editor";
  hideBadge?: boolean;
}

export interface BuildChecks {
  build: { status: "passed" | "failed" | "not-applicable"; errors: string[]; warnings: number };
}

export interface SecurityReport {
  findings: { rule: string; severity: "HIGH" | "MEDIUM" | "LOW"; file: string; line: number; message: string }[];
  summary: { high: number; medium: number; low: number };
}

export interface Generation {
  generationId: string;
  prompt: string;
  message: string;
  files: string[];
  created?: string[];
  plan?: string[];
  mode?: "chat" | "agent";
  model: string;
  chargedMicro: number;
  stopped?: string;
  version?: number;
  security?: SecurityReport;
  checks?: BuildChecks;
  createdAt: string;
}

export const accountApi = {
  me: () => api<Me>("/me"),
  /** Public: runs FraudShield, then creates the Cognito user (which emails a 6-digit code). */
  signUp: (body: { email: string; password: string; name?: string; replaceDeleted?: boolean; termsVersion?: string }) => api("/auth/signup", { body, auth: false }),
  updateProfile: (body: { firstName?: string; lastName?: string; username?: string }) => api<{ name?: string; firstName?: string; lastName?: string; username?: string }>("/me", { method: "PUT", body }),
  usernameAvailable: (u: string) => api<{ available: boolean; reason?: string }>(`/me/username?u=${encodeURIComponent(u)}`),
  /** Closing an account doesn't cancel a renewing plan unless cancelRenewal is set (server default false). */
  deleteAccount: (confirmEmail: string, cancelRenewal = false) => api<{ purgeAfter: string }>("/me", { method: "DELETE", body: { confirmEmail, cancelRenewal } }),
  billing: () => api<{ subscription: { planName: string; status: string; cancelAtPeriodEnd: boolean; currentPeriodEnd: string } | null }>("/billing"),
};

export const projectsApi = {
  list: () => api<{ projects: Project[] }>("/projects"),
  create: (name: string, description?: string) => api<{ project: Project }>("/projects", { body: { name: name.slice(0, 80), description } }),
  get: (id: string) => api<{ project: Project; files: FileMap }>(`/projects/${encodeURIComponent(id)}`),
  generations: (id: string) => api<{ generations: Generation[] }>(`/projects/${encodeURIComponent(id)}/generations`),
  publish: (id: string, html: string) => api<{ url: string }>(`/projects/${encodeURIComponent(id)}/publish`, { body: { html } }),
  remove: (id: string) => api<{ ok: true }>(`/projects/${encodeURIComponent(id)}`, { method: "DELETE" }),
};

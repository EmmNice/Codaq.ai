import type { InvitableRole, TimelineItem, WorkspaceRole } from "@codaq/core";
import type { FileMap } from "@codaq/core/preview";
import { powChallengeFromError, withPowChallenge } from "@codaq/core";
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

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Reads (GET) are retried on a weak connection: up to 3 attempts, backing off 0.6s then 1.8s
 * (plus jitter), on network errors, timeouts, 429 and 502–504. Writes are never retried here:
 * a POST that timed out may still have run on the server (creating a project twice, charging
 * twice). Paths are only ever built from encodeURIComponent'd ids, so nothing user-typed can
 * change the route.
 */
export async function api<T = unknown>(path: string, init: { method?: string; body?: unknown; auth?: boolean; timeoutMs?: number } = {}): Promise<T> {
  const method = init.method ?? (init.body !== undefined ? "POST" : "GET");
  const attempts = method === "GET" ? 3 : 1;
  for (let attempt = 1; ; attempt++) {
    try {
      return await request<T>(path, method, init);
    } catch (e) {
      const retryable = e instanceof ApiError && (e.status === 0 || e.status === 429 || (e.status >= 502 && e.status <= 504));
      if (!retryable || attempt >= attempts) throw e;
      await sleep(600 * 3 ** (attempt - 1) + Math.random() * 250);
    }
  }
}

async function request<T>(path: string, method: string, init: { body?: unknown; auth?: boolean; timeoutMs?: number }): Promise<T> {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (init.auth !== false) {
    const token = await idToken();
    if (!token) throw new ApiError(401, "UNAUTHORIZED", "Please log in again.");
    headers.authorization = `Bearer ${token}`;
  }
  let res: Response;
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), init.timeoutMs ?? 30_000);
  try {
    res = await fetch(`${config.httpApiUrl}${path}`, {
      method,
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
  /** Stage capabilities the app needs to know about (GET /me). */
  capabilities?: { buildBoard?: boolean; liveEdits?: boolean; livePreview?: boolean; safeDrafts?: boolean };
  email: string;
  name?: string;
  plan: PlanId;
  status: string;
  /** A temporary security restriction, or null. */
  restriction?: { level: "throttled" | "restricted"; until: string; appealed: boolean } | null;
  balanceMicro: number;
  periodCreditsMicro: number;
  currentPeriodEnd?: string;
  promptCount: number;
  /** Tasks running on the account (reserved, not yet settled). Missing on older API deploys. */
  activeGenerations?: number;
  models: ModelOption[];
  /** Codaq modes (Fast / Pro / Max) next to Auto; the plan decides which are usable. Missing on older API deploys. */
  modes?: { id: string; label: string; description: string; models?: string[]; available: boolean; minPlan?: PlanId }[];
  limits?: { agent: boolean; extraWorkspaces: number; membersPerWorkspace: number; removeBadge: boolean; parallelTasks: number; boost: boolean };
  firstName?: string;
  lastName?: string;
  username?: string;
  /** Email notification switches (enforced by the server). Missing on older API deploys. */
  notificationPrefs?: { productEmails: boolean; agentRunEmail: boolean; recapEmail: boolean };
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
  publishedVersion?: number;
  deployments?: Record<string, { url: string; dashboardUrl?: string; mode?: string; note?: string; deployedAt?: string }>;
  importedFrom?: { host: "github" | "gitlab"; repo: string; ref: string; url?: string; branch?: string; pullRequestUrl?: string; pullRequestNumber?: number; pushedAt?: string };
  workspaceId?: string;
  /** Your role: "owner" for your own projects, otherwise your role in its workspace. */
  role?: WorkspaceRole;
  hideBadge?: boolean;
  /** Project rules: always-on instructions for the agent (set by the owner). */
  rules?: string;
}

export interface Workspace {
  workspaceId: string;
  name: string;
  role: WorkspaceRole;
  ownerName?: string;
  createdAt: string;
}

export interface WorkspaceMembers {
  workspace: { workspaceId: string; name: string; role: WorkspaceRole };
  members: { sub: string; email: string; role: WorkspaceRole; joinedAt: string }[];
  invites: { inviteId: string; email: string; role: InvitableRole; expiresAt: string }[];
  /** From the owner's plan: seats for admins and developers; viewers are free up to `viewers`. */
  limits?: { seats: number; viewers: number };
}

const enc = encodeURIComponent;

/** Same contract as the web's workspacesApi. Creating needs Pro; inviting needs Scale (server-enforced). */
export const workspacesApi = {
  list: () => api<{ workspaces: Workspace[] }>("/workspaces"),
  create: (name: string) => api<{ workspace: Workspace }>("/workspaces", { body: { name: name.slice(0, 60) } }),
  rename: (id: string, name: string) => api(`/workspaces/${enc(id)}`, { method: "PUT", body: { name: name.slice(0, 60) } }),
  remove: (id: string) => api(`/workspaces/${enc(id)}`, { method: "DELETE" }),
  members: (id: string) => api<WorkspaceMembers>(`/workspaces/${enc(id)}/members`),
  invite: (id: string, email: string, role: InvitableRole = "developer") => api<{ inviteId: string; role: InvitableRole; expiresAt: string; emailed: boolean; link?: string }>(`/workspaces/${enc(id)}/invites`, { body: { email, role } }),
  setRole: (id: string, member: string, role: InvitableRole) => api<{ ok: true; role: InvitableRole }>(`/workspaces/${enc(id)}`, { method: "PUT", body: { member, role } }),
  revokeInvite: (id: string, inviteId: string) => api(`/workspaces/${enc(id)}/invites/${enc(inviteId)}`, { method: "DELETE" }),
  removeMember: (id: string, sub: string) => api(`/workspaces/${enc(id)}/members/${enc(sub)}`, { method: "DELETE" }),
};

export interface BuildChecks {
  build: { status: "passed" | "failed" | "not-applicable"; errors: string[]; warnings: number };
  /** A tester used the app like a visitor: which planned features really work. */
  featureTest?: { results: { feature: string; works: boolean }[] };
  /** Graphics made with the design tool in this task (latest version of each), ready to download. */
  designs?: { url: string; name: string; format: string; width: number; height: number }[];
}

export interface SecurityReport {
  findings: { rule: string; severity: "HIGH" | "MEDIUM" | "LOW"; file: string; line: number; message: string }[];
  summary: { high: number; medium: number; low: number };
}

/** Phased build progress (large apps built one tested phase at a time; see SPEC.md). */
export interface PhaseInfo {
  kind: "plan" | "phase";
  n?: number;
  title?: string;
  passed?: boolean;
  total: number;
  phases: { n: number; title: string; detail: string; done: boolean }[];
  status: string;
  mode: "auto" | "ask";
  next?: { n: number; title: string };
  queued?: string;
  tests?: string[];
  costMicro?: number;
  totalMicro?: number;
  estimate?: { lowMicro: number; highMicro: number; text: string };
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
  /** How long the reply took (ms). */
  latencyMs?: number;
  stopped?: string;
  version?: number;
  security?: SecurityReport;
  checks?: BuildChecks;
  /** "plan" for a Plan-mode reply (shown as a plan card with Build this plan). */
  intent?: string;
  /** Phased build: the plan (intent "phase-plan") or a phase's result (intent "phase"). */
  phase?: PhaseInfo;
  /** The task's steps, for Details. */
  steps?: string[];
  /** Narration, reasoning and tool calls in order (newer tasks). */
  timeline?: TimelineItem[];
  createdAt: string;
}

export const accountApi = {
  me: () => api<Me>("/me"),
  /** Public: runs FraudShield, then creates the Cognito user (which emails a 6-digit code). */
  /** Solves the server's proof-of-work check (428 CHALLENGE_REQUIRED) when asked, then retries. */
  signUp: (body: { email: string; password: string; name?: string; replaceDeleted?: boolean; termsVersion?: string }, onChecking?: () => void, captcha?: (siteKey: string) => Promise<string | null>) =>
    withPowChallenge((proofs) => api("/auth/signup", { body: { ...body, ...proofs }, auth: false }), powChallengeFromError, onChecking, captcha),
  /** Appeal a temporary security restriction (reviewed by staff). */
  appeal: (message: string) => api<{ ok: boolean; message: string }>("/me/appeal", { body: { message } }),
  updateProfile: (body: { firstName?: string; lastName?: string; username?: string }) => api<{ name?: string; firstName?: string; lastName?: string; username?: string }>("/me", { method: "PUT", body }),
  usernameAvailable: (u: string) => api<{ available: boolean; reason?: string }>(`/me/username?u=${encodeURIComponent(u)}`),
  /** Closing an account doesn't cancel a renewing plan unless cancelRenewal is set (server default false). */
  deleteAccount: (confirmEmail: string, cancelRenewal = false) => api<{ purgeAfter: string }>("/me", { method: "DELETE", body: { confirmEmail, cancelRenewal } }),
  billing: () => api<{ subscription: { planName: string; status: string; cancelAtPeriodEnd: boolean; currentPeriodEnd: string } | null }>("/billing"),
};

export const projectsApi = {
  list: () => api<{ projects: Project[] }>("/projects"),
  /** workspaceId: create inside a workspace you own ("personal" or undefined = personal). */
  create: (name: string, description?: string, workspaceId?: string) =>
    api<{ project: Project }>("/projects", { body: { name: name.slice(0, 80), description, ...(workspaceId && workspaceId !== "personal" ? { workspaceId } : {}) } }),
  /** First save of imported files into a new, empty project (baseVersion 0). */
  putFiles: (id: string, files: FileMap) => api<{ version: number }>(`/projects/${encodeURIComponent(id)}/files`, { method: "PUT", body: { files, baseVersion: 0 }, timeoutMs: 60_000 }),
  /** `active`: a task is running on the project right now (the socket attaches to it). */
  get: (id: string) => api<{ project: Project; files: FileMap; active?: { generationId: string; prompt: string; startedAt: string } }>(`/projects/${encodeURIComponent(id)}`),
  /** Details → Changes of one task: per-file diffs. */
  changes: (id: string, generationId: string) =>
    api<{ changes: { path: string; status: "created" | "edited" | "deleted"; added: number; removed: number; diff: string; truncated?: boolean }[] }>(`/projects/${encodeURIComponent(id)}/changes/${encodeURIComponent(generationId)}`),
  generations: (id: string) => api<{ generations: Generation[] }>(`/projects/${encodeURIComponent(id)}/generations`),
  /** Restore an earlier version (saved as a new version, so nothing is lost). */
  restore: (id: string, version: number) => api<{ version: number }>(`/projects/${encodeURIComponent(id)}/restore/${version}`, { method: "POST" }),
  /** Build Board "Revert to here" after the task ended (code only; a new version). */
  restoreCheckpoint: (id: string, checkpointId: string) => api<{ version: number }>(`/projects/${encodeURIComponent(id)}/checkpoints/${encodeURIComponent(checkpointId)}/restore`, { method: "POST" }),
  /** Build Board "Reject this change" after the task ended: the file goes back to before that task. */
  revertFile: (id: string, path: string, version: number) => api<{ version: number }>(`/projects/${encodeURIComponent(id)}/revert-file`, { body: { path, version } }),
  publish: (id: string, html: string) => api<{ url: string }>(`/projects/${encodeURIComponent(id)}/publish`, { body: { html } }),
  remove: (id: string) => api<{ ok: true }>(`/projects/${encodeURIComponent(id)}`, { method: "DELETE" }),
};

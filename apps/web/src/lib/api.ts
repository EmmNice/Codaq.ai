"use client";

import type { InvitableRole, WorkspaceRole } from "@codaq/core";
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

/** No response from Codaq at all (as opposed to an error Codaq sent back). */
function networkError(offline: boolean): ApiError {
  return new ApiError(
    0,
    "NETWORK",
    offline
      ? "You're offline. Reconnect to the internet and try again."
      : "Couldn't reach Codaq: the connection dropped before an answer came back. Check your internet and try again.",
  );
}

export async function api<T = unknown>(path: string, init: { method?: string; body?: unknown; auth?: boolean } = {}): Promise<T> {
  const { httpApiUrl } = await getConfig();
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (init.auth !== false) {
    const token = await idToken();
    if (!token) throw new ApiError(401, "UNAUTHORIZED", "Please log in.");
    headers.authorization = `Bearer ${token}`;
  }
  const method = init.method ?? (init.body ? "POST" : "GET");
  const send = () => fetch(`${httpApiUrl}${path}`, { method, headers, body: init.body !== undefined ? JSON.stringify(init.body) : undefined });
  let res: Response;
  try {
    res = await send();
  } catch {
    // fetch() rejects only when no response arrived (connection dropped, offline, blocked). The
    // browser's own text for that is "Failed to fetch", which told users nothing (live, Publish
    // panel 2026-10-31). Reads are retried once; a change isn't, since it may have gone through.
    const offline = typeof navigator !== "undefined" && navigator.onLine === false;
    if (method === "GET" && !offline) {
      await new Promise((r) => setTimeout(r, 1500));
      try {
        res = await send();
      } catch {
        throw networkError(false);
      }
    } else throw networkError(offline);
  }
  const data = (await res.json().catch(() => ({}))) as { error?: string; message?: string; details?: Record<string, unknown> };
  if (!res.ok) throw new ApiError(res.status, data.error ?? "ERROR", data.message ?? `Request failed (${res.status})`, data.details);
  return data as T;
}

export interface Me {
  sub: string;
  /** Public customer ID (cdq_…) to quote to support. */
  customerId?: string | null;
  email: string;
  name?: string;
  plan: "FREE" | "PAYG" | "PRO" | "SCALE" | "TEAM";
  status: string;
  balanceMicro: number;
  periodCreditsMicro: number;
  /** Bought pay-as-you-go credit still on the balance (it never resets). */
  purchasedMicro?: number;
  currentPeriodEnd?: string;
  promptCount: number;
  createdAt?: string;
  purgeAfter?: string;
  /** A temporary security restriction, or null. */
  restriction?: { level: "throttled" | "restricted"; until: string; appealed: boolean } | null;
  models: { id: string; label: string; provider: string; description: string; tier: string; available: boolean; minPlan: Me["plan"] }[];
  notificationPrefs?: { productEmails: boolean; agentRunEmail: boolean; recapEmail: boolean; promoEmails?: boolean; topics?: Record<string, boolean> };
  modes?: { id: string; label: string; description: string; models?: string[]; available: boolean; minPlan: Me["plan"] }[];
  limits: { agent: boolean; extraWorkspaces: number; membersPerWorkspace: number; removeBadge: boolean; parallelTasks: number; boost: boolean };
  onboardedAt?: string;
  onboardingStep?: OnboardingStep;
  firstName?: string;
  lastName?: string;
  username?: string;
  heardFrom?: string;
  role?: string;
  /** Features enabled on this stage (absent on older API versions = off). */
  capabilities?: { visualEditor?: boolean; figmaImport?: boolean; safeDrafts?: boolean; liveEdits?: boolean; livePreview?: boolean; buildBoard?: boolean; phasedBuild?: boolean };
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
  /** Project rules ("steering"): standing instructions for every Codaq task here. */
  rules?: string;
  publishedVersion?: number;
  deployments?: Record<string, { url: string; dashboardUrl?: string; mode?: string; note?: string; deployedAt?: string }>;
  importedFrom?: { host: "github" | "gitlab"; repo: string; ref: string; url?: string; branch?: string; pullRequestUrl?: string; pullRequestNumber?: number; pushedAt?: string };
  workspaceId?: string;
  /** Your role on it: "owner" for your own projects, otherwise your role in its workspace. */
  role?: WorkspaceRole;
  hideBadge?: boolean;
}

export type OnboardingStep = "welcome" | "profile" | "heard" | "role" | "plan" | "done";

export interface Workspace {
  workspaceId: string;
  name: string;
  role: WorkspaceRole;
  ownerName?: string;
  createdAt: string;
}

export const workspacesApi = {
  list: () => api<{ workspaces: Workspace[] }>("/workspaces"),
  create: (name: string) => api<{ workspace: Workspace }>("/workspaces", { body: { name } }),
  rename: (id: string, name: string) => api(`/workspaces/${id}`, { method: "PUT", body: { name } }),
  remove: (id: string) => api(`/workspaces/${id}`, { method: "DELETE" }),
  members: (id: string) =>
    api<{ workspace: { workspaceId: string; name: string; role: WorkspaceRole }; ownerSub: string; members: { sub: string; email: string; role: WorkspaceRole; joinedAt: string }[]; invites: { inviteId: string; email: string; role: InvitableRole; expiresAt: string }[]; limits?: { seats: number; viewers: number } }>(`/workspaces/${id}/members`),
  invite: (id: string, email: string, role: InvitableRole = "developer") => api<{ inviteId: string; role: InvitableRole; expiresAt: string; emailed: boolean; link?: string }>(`/workspaces/${id}/invites`, { body: { email, role } }),
  setRole: (id: string, member: string, role: InvitableRole) => api<{ ok: true; role: InvitableRole }>(`/workspaces/${id}`, { method: "PUT", body: { member, role } }),
  revokeInvite: (id: string, inviteId: string) => api(`/workspaces/${id}/invites/${inviteId}`, { method: "DELETE" }),
  removeMember: (id: string, sub: string) => api(`/workspaces/${id}/members/${sub}`, { method: "DELETE" }),
  previewInvite: (token: string) => api<{ workspaceName: string; ownerName: string; email: string; role?: InvitableRole; expiresAt: string }>("/invites/preview", { body: { token } }),
  acceptInvite: (token: string) => api<{ workspace: { workspaceId: string; name: string } }>("/invites/accept", { body: { token } }),
};

export const onboardingApi = {
  save: (body: { step: OnboardingStep; firstName?: string; lastName?: string; username?: string; heardFrom?: string; role?: string }) => api("/me/onboarding", { method: "PUT", body }),
  usernameAvailable: (u: string) => api<{ available: boolean; reason?: string }>(`/me/username?u=${encodeURIComponent(u)}`),
};

export const projectSettingsApi = {
  update: (projectId: string, body: { hideBadge?: boolean; workspaceId?: string }) => api<{ hideBadge?: boolean; republishNeeded?: boolean }>(`/projects/${projectId}/settings`, { method: "PUT", body }),
};

export const account = {
  updateProfile: (body: { name?: string; firstName?: string; lastName?: string; username?: string }) => api<{ name?: string; firstName?: string; lastName?: string; username?: string }>("/me", { method: "PUT", body }),
  deleteAccount: (confirmEmail: string, cancelRenewal = false) => api<{ purgeAfter: string }>("/me", { method: "DELETE", body: { confirmEmail, cancelRenewal } }),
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
  /** How long the reply took (ms). */
  latencyMs?: number;
  stopped?: string;
  /** Project version produced by this generation (restorable checkpoint). */
  version?: number;
  security?: SecurityReport;
  /** Platform-verified checks run after the reply (not claims made by the model). */
  checks?: BuildChecks;
  intent?: string;
  /** The task's steps, for Details (agent tasks since step history is kept). */
  steps?: string[];
  /** The task timeline (narration, reasoning, tools with details), when the task recorded one. */
  timeline?: import("@codaq/core").TimelineItem[];
  /** Phased build: the plan (intent "phase-plan") or a phase's result (intent "phase"). */
  phase?: PhaseInfo;
  createdAt: string;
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

export interface BuildChecks {
  build: { status: "passed" | "failed" | "not-applicable"; errors: string[]; warnings: number };
  skippedPaths?: string[];
  /** A tester used the app like a visitor: which planned features really work. */
  featureTest?: { results: { feature: string; works: boolean }[] };
  /** Graphics made with the design tool in this task (latest version of each), ready to download. */
  designs?: { url: string; name: string; format: string; width: number; height: number }[];
  /** safeDrafts: the result failed required checks, so it was kept as a draft (the current version is unchanged). */
  draft?: { draftId: string; failures: string[] };
  /** liveEdits: the user's saves the task took in while it worked (conflicts: the user's version won). */
  liveEdits?: { taken: string[]; conflicts: string[] };
}

/** Work kept aside instead of replacing the current version (GET /projects/{id}/drafts). */
export interface DraftMeta {
  draftId: string;
  projectId: string;
  generationId: string;
  /** failed: its required checks fail. interrupted: the task stopped (crash, time-out) before finishing. */
  kind: "checkpoint" | "failed" | "interrupted";
  baseVersion: number;
  failures: string[];
  changed: string[];
  prompt: string;
  createdAt: string;
  updatedAt: string;
  seq: number;
}
export interface Draft extends DraftMeta {
  files: Record<string, string>;
}

export const drafts = {
  list: (projectId: string) => api<{ drafts: DraftMeta[] }>(`/projects/${projectId}/drafts`),
  get: (projectId: string, draftId: string) => api<{ draft: Draft }>(`/projects/${projectId}/drafts/${encodeURIComponent(draftId)}`),
  apply: (projectId: string, draftId: string) => api<{ version: number; conflicts: string[]; applied: string[] }>(`/projects/${projectId}/drafts/${encodeURIComponent(draftId)}/apply`, { method: "POST" }),
  discard: (projectId: string, draftId: string) => api<{ ok: true }>(`/projects/${projectId}/drafts/${encodeURIComponent(draftId)}`, { method: "DELETE" }),
};

export type Severity = "critical" | "high" | "medium" | "low";

/** One finding from the security gate, in plain words. */
export interface SecurityFinding {
  rule: string;
  severity: Severity;
  file: string;
  line: number;
  title: string;
  explanation: string;
  fix: string;
  tool?: string;
  package?: { name: string; version: string; ecosystem: string; fixedIn?: string };
}

/** The security gate's result for one build (stored per version). */
export interface SecurityView {
  counts: Record<Severity, number>;
  /** Unresolved Critical/High findings: publishing and deploying are blocked. */
  blocked: boolean;
  /** Plain-language result. */
  text: string;
  findings: SecurityFinding[];
  tools: { tool: string; ok: boolean; findings: number; note?: string }[];
  suppressed: { rule: string; file: string; line: number; justification: string; accepted: boolean }[];
  /** Fixed automatically during the build (free). */
  autoFix?: { rounds: number; fixed: number; stop?: string };
}

/** Older generations stored the simple scan (HIGH/MEDIUM/LOW, one message). */
interface LegacySecurityReport {
  findings: { rule: string; severity: "HIGH" | "MEDIUM" | "LOW"; file: string; line: number; message: string }[];
  summary: { high: number; medium: number; low: number };
}

/** As sent by the API: the gate view also carries the legacy `summary` counts. */
export type SecurityReport = (SecurityView & { summary?: unknown }) | LegacySecurityReport;

/** One shape for the UI, whichever format the report was saved in. */
export function securityView(r: SecurityReport): SecurityView {
  if ("counts" in r) return r;
  const { high, medium, low } = r.summary;
  return {
    counts: { critical: 0, high, medium, low },
    blocked: false,
    text: high + medium + low ? `${high + medium + low} possible problem${high + medium + low === 1 ? "" : "s"} found.` : "No problems found.",
    findings: r.findings.map((f) => ({ rule: f.rule, severity: f.severity.toLowerCase() as Severity, file: f.file, line: f.line, title: f.message, explanation: "", fix: "" })),
    tools: [],
    suppressed: [],
  };
}

/** Body details of a 409 SECURITY_BLOCKED from publish or deploy. */
export interface SecurityBlockedDetails {
  counts: Record<Severity, number>;
  findings: { severity: Severity; title: string; file: string; line: number; fix: string }[];
  version: number;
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

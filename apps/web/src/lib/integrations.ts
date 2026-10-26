"use client";

import { GIT_PROVIDERS, HOSTING_PROVIDERS, type GitHost, type HostingProviderId, type ProviderInfo } from "@codaq/core";
import { api } from "./api";

// Provider names, help text and token links live in @codaq/core (also served to the mobile app
// by GET /app-config), so every client shows the same, current list.
export type ProviderId = HostingProviderId;
export type { GitHost, ProviderInfo };
export const PROVIDER_INFO: Record<ProviderId, ProviderInfo<ProviderId>> = HOSTING_PROVIDERS;
export const GIT_INFO: Record<GitHost, ProviderInfo<GitHost>> = GIT_PROVIDERS;

export interface RepoSummary {
  fullName: string;
  defaultBranch: string;
  private: boolean;
  description?: string;
  webUrl: string;
  updatedAt: string;
}

export interface ImportResult {
  project: { projectId: string; name: string };
  imported: number;
  skippedCount: number;
  skippedSummary: string;
  source: { host: GitHost; repo: string; ref: string };
}

export interface Connected {
  provider: ProviderId | GitHost;
  account: string;
  tokenHint: string;
  connectedAt: string;
  /** "oauth" = signed in with the provider; "token" = an older pasted token. */
  authType?: "oauth" | "token";
}

export interface EnvVarInfo {
  key: string;
  required: boolean;
  hint?: string;
  set: boolean;
  /** Codaq's own connection settings (CODAQ_*): shown, never editable. */
  managed?: boolean;
  preview?: string;
}

export interface DeployResult {
  url: string;
  dashboardUrl: string;
  mode: "source" | "static" | "setup-only";
  note?: string;
}

export const importApi = {
  repos: (host: GitHost) => api<{ repos: RepoSummary[]; connectedWith?: "oauth" | "token"; manageUrl?: string; needsInstall?: boolean }>(`/import/git/${host}/repos`),
  fromGit: (body: { provider: GitHost; repo: string; ref?: string; name?: string; projectId?: string }) => api<ImportResult>("/import/git", { body }),
  push: (projectId: string, body: { title?: string; description?: string } = {}) =>
    api<{ repo: string; host: GitHost; branch: string; pullRequestUrl: string; createdPullRequest: boolean; changed: number; removed: number }>(`/projects/${projectId}/repo/push`, { body }),
};

const RETURN_KEY = "codaq:git-return";

/**
 * Sends the customer to GitHub/GitLab to sign in (and, on GitHub, choose repositories). They come
 * back to /integrations/{host}/callback, which finishes the connection and returns here.
 */
export async function startGitSignIn(host: GitHost, opts: { install?: boolean; returnTo?: string } = {}) {
  try {
    sessionStorage.setItem(RETURN_KEY, opts.returnTo ?? `${location.pathname}${location.search}`);
  } catch {
    /* private mode: return to Import */
  }
  const r = await api<{ url: string }>(`/integrations/${host}/oauth/start`, { body: { origin: location.origin, install: opts.install } });
  location.assign(r.url);
}

export function takeGitReturn(): string {
  try {
    const v = sessionStorage.getItem(RETURN_KEY);
    sessionStorage.removeItem(RETURN_KEY);
    // Only paths on this site.
    if (v && v.startsWith("/") && !v.startsWith("//")) return v;
  } catch {
    /* ignore */
  }
  return "/import";
}

export const integrationsApi = {
  list: () => api<{ connected: Connected[] }>("/integrations"),
  connect: (provider: ProviderId | GitHost, token: string) => api<Connected>(`/integrations/${provider}`, { method: "PUT", body: { token } }),
  finishGitSignIn: (host: GitHost, code: string, state: string) => api<{ account: string }>(`/integrations/${host}/oauth/callback`, { body: { code, state } }),
  disconnect: (provider: ProviderId | GitHost) => api(`/integrations/${provider}`, { method: "DELETE" }),
  env: (projectId: string) => api<{ vars: EnvVarInfo[] }>(`/projects/${projectId}/env`),
  saveEnv: (projectId: string, vars: Record<string, string | null>) => api(`/projects/${projectId}/env`, { method: "PUT", body: { vars } }),
  deploy: (projectId: string, provider: ProviderId, html: string) =>
    api<DeployResult>(`/projects/${projectId}/deploy/${provider}`, { method: "POST", body: { html } }),
};

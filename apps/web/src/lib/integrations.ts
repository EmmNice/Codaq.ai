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
}

export interface EnvVarInfo {
  key: string;
  required: boolean;
  hint?: string;
  set: boolean;
  preview?: string;
}

export interface DeployResult {
  url: string;
  dashboardUrl: string;
  mode: "source" | "static" | "setup-only";
  note?: string;
}

export const importApi = {
  repos: (host: GitHost) => api<{ repos: RepoSummary[] }>(`/import/git/${host}/repos`),
  fromGit: (body: { provider: GitHost; repo: string; ref?: string; name?: string }) => api<ImportResult>("/import/git", { body }),
};

export const integrationsApi = {
  list: () => api<{ connected: Connected[] }>("/integrations"),
  connect: (provider: ProviderId | GitHost, token: string) => api<Connected>(`/integrations/${provider}`, { method: "PUT", body: { token } }),
  disconnect: (provider: ProviderId | GitHost) => api(`/integrations/${provider}`, { method: "DELETE" }),
  env: (projectId: string) => api<{ vars: EnvVarInfo[] }>(`/projects/${projectId}/env`),
  saveEnv: (projectId: string, vars: Record<string, string | null>) => api(`/projects/${projectId}/env`, { method: "PUT", body: { vars } }),
  deploy: (projectId: string, provider: ProviderId, html: string) =>
    api<DeployResult>(`/projects/${projectId}/deploy/${provider}`, { method: "POST", body: { html } }),
};

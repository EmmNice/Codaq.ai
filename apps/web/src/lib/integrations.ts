"use client";

import { api } from "./api";

export type ProviderId = "vercel" | "netlify" | "railway";

export interface ProviderInfo {
  id: ProviderId;
  label: string;
  /** Where users create a token for Codaq. */
  tokenUrl: string;
  tokenHelp: string;
  /** What a deploy does on this provider. */
  summary: string;
}

export const PROVIDER_INFO: Record<ProviderId, ProviderInfo> = {
  vercel: {
    id: "vercel",
    label: "Vercel",
    tokenUrl: "https://vercel.com/account/settings/tokens",
    tokenHelp: "Account Settings → Tokens → Create. Any scope works: your personal account or a team (Codaq deploys there). Pick no expiry or a long one.",
    summary: "Builds and hosts web apps. Codaq creates the project, sets your variables and deploys.",
  },
  netlify: {
    id: "netlify",
    label: "Netlify",
    tokenUrl: "https://app.netlify.com/user/applications#personal-access-tokens",
    tokenHelp: "User settings → Applications → Personal access tokens → New access token.",
    summary: "Hosts your app as a static site with variables set on the site.",
  },
  railway: {
    id: "railway",
    label: "Railway",
    tokenUrl: "https://railway.com/account/tokens",
    tokenHelp: "Account Settings → Tokens → Create. Choose \"No workspace\" for an account token, or a workspace to deploy there. Project tokens from project settings won't work.",
    summary: "Runs backends. Codaq creates the project, service and variables; you connect the Git repo.",
  },
};

export type GitHost = "github" | "gitlab";

export const GIT_INFO: Record<GitHost, { id: GitHost; label: string; tokenUrl: string; tokenHelp: string; summary: string }> = {
  github: {
    id: "github",
    label: "GitHub",
    tokenUrl: "https://github.com/settings/personal-access-tokens/new",
    tokenHelp: "Settings → Developer settings → Fine-grained tokens → Generate. Give it read-only access to Contents and Metadata for the repositories you want to import.",
    summary: "Import your repositories, including private ones. Public repositories import without connecting.",
  },
  gitlab: {
    id: "gitlab",
    label: "GitLab",
    tokenUrl: "https://gitlab.com/-/user_settings/personal_access_tokens",
    tokenHelp: "Preferences → Access tokens → Add new token with the read_api and read_repository scopes.",
    summary: "Import your GitLab projects, including private ones. Public projects import without connecting.",
  },
};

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

import type { GitHost } from "@codaq/core";
import { api } from "./api";

/**
 * Port of apps/web/src/lib/integrations.ts (same providers, help text and endpoints). Tokens go
 * straight to the API over HTTPS, are encrypted server-side and are never stored on the phone or
 * sent back (the API returns only a hint such as "…a1b2").
 */
export type ProviderId = "vercel" | "netlify" | "railway";
export type { GitHost };

export interface ProviderInfo {
  id: ProviderId;
  label: string;
  tokenUrl: string;
  tokenHelp: string;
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
    tokenHelp: 'Account Settings → Tokens → Create. Choose "No workspace" for an account token, or a workspace to deploy there. Project tokens from project settings won\'t work.',
    summary: "Runs backends. Codaq creates the project, service and variables; you connect the Git repo.",
  },
};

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

export interface GitImportResult {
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

export const importApi = {
  repos: (host: GitHost) => api<{ repos: RepoSummary[] }>(`/import/git/${host}/repos`),
  // A git import can take a while on a big repo; the server does the download.
  fromGit: (body: { provider: GitHost; repo: string; ref?: string; name?: string }) => api<GitImportResult>("/import/git", { body, timeoutMs: 90_000 }),
};

export const integrationsApi = {
  list: () => api<{ connected: Connected[] }>("/integrations"),
  connect: (provider: ProviderId | GitHost, token: string) => api<Connected>(`/integrations/${provider}`, { method: "PUT", body: { token } }),
  disconnect: (provider: ProviderId | GitHost) => api(`/integrations/${provider}`, { method: "DELETE" }),
};

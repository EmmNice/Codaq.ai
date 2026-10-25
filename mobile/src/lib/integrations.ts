import type { GitHost, HostingProviderId, ProviderInfo } from "@codaq/core";
import { api } from "./api";

/**
 * Same endpoints as apps/web/src/lib/integrations.ts. Tokens go
 * straight to the API over HTTPS, are encrypted server-side and are never stored on the phone or
 * sent back (the API returns only a hint such as "…a1b2").
 */
export type ProviderId = HostingProviderId;
export type { GitHost, ProviderInfo };
// Names, help text, token links and how to connect come from GET /app-config (useAppConfig().providers),
// with @codaq/core's copy as the fallback, so changes reach installed apps without a release.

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

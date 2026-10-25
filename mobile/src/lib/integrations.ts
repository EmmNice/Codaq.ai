import * as WebBrowser from "expo-web-browser";
import type { GitHost, HostingProviderId, ProviderInfo } from "@codaq/core";
import { api, ApiError } from "./api";
import { getAppConfig } from "./app-config";
import { config } from "./config";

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
  /** "oauth" = signed in with the provider (can push and open pull requests); "token" = an older pasted token (import only). */
  authType?: "oauth" | "token";
}

export interface PushResult {
  repo: string;
  host: GitHost;
  branch: string;
  pullRequestUrl: string;
  createdPullRequest: boolean;
  changed: number;
  removed: number;
}

export const importApi = {
  /** needsInstall: signed in on GitHub but no repositories chosen for Codaq yet. */
  repos: (host: GitHost) => api<{ repos: RepoSummary[]; connectedWith?: "oauth" | "token"; manageUrl?: string; needsInstall?: boolean }>(`/import/git/${host}/repos`),
  // A git import can take a while on a big repo; the server does the download.
  // projectId: bring the repository into this empty project (picked from the chat) and link it.
  fromGit: (body: { provider: GitHost; repo: string; ref?: string; name?: string; projectId?: string }) => api<GitImportResult>("/import/git", { body, timeoutMs: 90_000 }),
  /** Push the project to Codaq's own branch of the linked repository and open/update the pull request. */
  push: (projectId: string, body: { title?: string; description?: string } = {}) => api<PushResult>(`/projects/${encodeURIComponent(projectId)}/repo/push`, { body, timeoutMs: 90_000 }),
};

export const integrationsApi = {
  list: () => api<{ connected: Connected[] }>("/integrations"),
  connect: (provider: ProviderId | GitHost, token: string) => api<Connected>(`/integrations/${provider}`, { method: "PUT", body: { token } }),
  disconnect: (provider: ProviderId | GitHost) => api(`/integrations/${provider}`, { method: "DELETE" }),
};

const RETURN = "codaq://oauth-return";

/**
 * Connect GitHub/GitLab by signing in with the provider, inside the app (a secure in-app browser
 * tab, so the password is only ever typed on github.com / gitlab.com). On GitHub, `install` also
 * shows the page where the customer chooses which repositories Codaq may use.
 *
 * The provider returns to the site's callback page (the redirect registered with GitHub/GitLab),
 * which recognises a mobile sign-in by its state and hands code + state to codaq://oauth-return.
 * The app then finishes with its own session; the state is one-time and bound to this account.
 * Resolves to the connected account, "unchanged" (closed, or only the repository list changed),
 * or throws with a customer-facing message.
 */
export async function signInWithGit(host: GitHost, opts: { install?: boolean } = {}): Promise<{ account?: string; unchanged?: boolean }> {
  // An API deploy that can't hand sign-ins back to the app yet: finish on the website instead.
  if (!getAppConfig().mobile.gitSignIn) {
    await WebBrowser.openBrowserAsync(`${config.siteUrl}/integrations`);
    return {};
  }
  const { url } = await api<{ url: string }>(`/integrations/${host}/oauth/start`, { body: { origin: config.siteUrl, install: opts.install, client: "mobile" } });
  const r = await WebBrowser.openAuthSessionAsync(url, RETURN);
  if (r.type !== "success") return { unchanged: true };
  const q = new URL(r.url).searchParams;
  const label = host === "github" ? "GitHub" : "GitLab";
  if (q.get("error")) throw new ApiError(400, "OAUTH_CANCELLED", q.get("error_description") || `${label} sign-in was cancelled.`);
  const code = q.get("code");
  const state = q.get("state");
  // GitHub returns without a code when only the repository list changed.
  if (!code || !state) return { unchanged: true };
  const done = await api<{ account: string }>(`/integrations/${host}/oauth/callback`, { body: { code, state } });
  return { account: done.account };
}

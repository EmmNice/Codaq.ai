/**
 * Git hosts and hosting providers customers connect, with the text shown to them. One source for
 * the API (served to the mobile app in GET /app-config, so a new provider or a new connect flow
 * reaches installed apps without a store release) and the clients.
 *
 * `connect` says how an account is connected: "token" (paste a personal access token) today.
 * When a provider moves to a sign-in flow (OAuth), set it here and clients that understand it
 * switch automatically; older clients keep the token form.
 */
import type { GitHost } from "./import.js";

export type HostingProviderId = "vercel" | "netlify" | "railway";
export type ConnectMethod = "token" | "oauth";

export interface ProviderInfo<Id extends string = string> {
  id: Id;
  label: string;
  /** Where users create a token for Codaq. */
  tokenUrl: string;
  tokenHelp: string;
  summary: string;
  connect: ConnectMethod;
}

export const GIT_PROVIDERS: Record<GitHost, ProviderInfo<GitHost>> = {
  github: {
    id: "github",
    label: "GitHub",
    tokenUrl: "https://github.com/settings/personal-access-tokens/new",
    tokenHelp: "Settings → Developer settings → Fine-grained tokens → Generate. Give it read-only access to Contents and Metadata for the repositories you want to import.",
    summary: "Import your repositories, including private ones. Public repositories import without connecting.",
    connect: "token",
  },
  gitlab: {
    id: "gitlab",
    label: "GitLab",
    tokenUrl: "https://gitlab.com/-/user_settings/personal_access_tokens",
    tokenHelp: "Preferences → Access tokens → Add new token with the read_api and read_repository scopes.",
    summary: "Import your GitLab projects, including private ones. Public projects import without connecting.",
    connect: "token",
  },
};

export const HOSTING_PROVIDERS: Record<HostingProviderId, ProviderInfo<HostingProviderId>> = {
  vercel: {
    id: "vercel",
    label: "Vercel",
    tokenUrl: "https://vercel.com/account/settings/tokens",
    tokenHelp: "Account Settings → Tokens → Create. Any scope works: your personal account or a team (Codaq deploys there). Pick no expiry or a long one.",
    summary: "Builds and hosts web apps. Codaq creates the project, sets your variables and deploys.",
    connect: "token",
  },
  netlify: {
    id: "netlify",
    label: "Netlify",
    tokenUrl: "https://app.netlify.com/user/applications#personal-access-tokens",
    tokenHelp: "User settings → Applications → Personal access tokens → New access token.",
    summary: "Hosts your app as a static site with variables set on the site.",
    connect: "token",
  },
  railway: {
    id: "railway",
    label: "Railway",
    tokenUrl: "https://railway.com/account/tokens",
    tokenHelp: 'Account Settings → Tokens → Create. Choose "No workspace" for an account token, or a workspace to deploy there. Project tokens from project settings won\'t work.',
    summary: "Runs backends. Codaq creates the project, service and variables; you connect the Git repo.",
    connect: "token",
  },
};

/** Version of the Terms of Service shown at sign-up; bumped when the Terms change materially. */
export const TERMS_VERSION = "2026-10-24";

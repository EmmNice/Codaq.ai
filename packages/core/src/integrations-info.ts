/**
 * Git hosts and hosting providers customers connect, with the text shown to them. One source for
 * the API (served to the mobile app in GET /app-config, so a new provider or a new connect flow
 * reaches installed apps without a store release) and the clients.
 *
 * `connect` says how an account is connected: "oauth" (sign in with the provider and choose what
 * Codaq may access) or "token" (paste a personal access token). Clients that don't support sign-in
 * yet send people to the website.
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
    tokenHelp: "Sign in with GitHub and choose which repositories Codaq may use. You can change the list any time on GitHub.",
    summary: "Sign in with GitHub, choose repositories, and Codaq works on them: it pushes to its own branch and opens a pull request for you to review.",
    connect: "oauth",
  },
  gitlab: {
    id: "gitlab",
    label: "GitLab",
    tokenUrl: "https://gitlab.com/-/user_settings/personal_access_tokens",
    tokenHelp: "Sign in with GitLab. Codaq can use projects where you're a Developer or higher.",
    summary: "Sign in with GitLab and Codaq works on your projects: it pushes to its own branch and opens a merge request for you to review.",
    connect: "oauth",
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

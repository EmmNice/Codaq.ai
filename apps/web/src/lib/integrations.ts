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
    tokenHelp: "Account Settings → Tokens → Create. Choose the team to deploy to and no expiry or a long one.",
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
    tokenHelp: "Account Settings → Tokens → Create an account token (not a project token).",
    summary: "Runs backends. Codaq creates the project, service and variables; you connect the Git repo.",
  },
};

export interface Connected {
  provider: ProviderId;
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

export const integrationsApi = {
  list: () => api<{ connected: Connected[] }>("/integrations"),
  connect: (provider: ProviderId, token: string) => api<Connected>(`/integrations/${provider}`, { method: "PUT", body: { token } }),
  disconnect: (provider: ProviderId) => api(`/integrations/${provider}`, { method: "DELETE" }),
  env: (projectId: string) => api<{ vars: EnvVarInfo[] }>(`/projects/${projectId}/env`),
  saveEnv: (projectId: string, vars: Record<string, string | null>) => api(`/projects/${projectId}/env`, { method: "PUT", body: { vars } }),
  deploy: (projectId: string, provider: ProviderId, html: string) =>
    api<DeployResult>(`/projects/${projectId}/deploy/${provider}`, { method: "POST", body: { html } }),
};

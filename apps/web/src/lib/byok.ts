"use client";

/** Settings → API integration: the customer's own provider keys (the server never returns a key). */
import { useEffect, useState } from "react";
import type { ByokProvider } from "@codaq/core";
import { api } from "./api";

export interface ByokKey {
  provider: ByokProvider;
  label: string;
  hint: string;
  model: string;
  models: ByokModel[];
  modelsCheckedAt?: string;
  enabled: boolean;
  validatedAt: string;
  lastUsedAt?: string;
  problem?: { code: string; message: string; at: string };
}
export interface ByokModel {
  id: string;
  name: string;
  /** Context window in tokens, when the provider says. */
  context?: number;
  /** Costs nothing with the provider (OpenRouter's free models). */
  free?: boolean;
}
export interface ByokProviderInfo {
  id: ByokProvider;
  label: string;
  keyUrl: string;
  keyHelp: string;
  usualPrefixes?: string[];
  defaultModel: string;
}

export const byokApi = {
  list: () => api<{ keys: ByokKey[]; providers: ByokProviderInfo[] }>("/byok"),
  save: (provider: ByokProvider, apiKey: string, model?: string) => api<ByokKey>(`/byok/${provider}`, { method: "PUT", body: { apiKey, model } }),
  update: (provider: ByokProvider, patch: { enabled?: boolean; model?: string }) => api<ByokKey>(`/byok/${provider}`, { method: "PATCH", body: patch }),
  /** Asks the provider again which models the key can use. */
  refreshModels: (provider: ByokProvider) => api<{ models: ByokModel[] }>(`/byok/${provider}/models`),
  remove: (provider: ByokProvider) => api(`/byok/${provider}`, { method: "DELETE" }),
};

const EVENT = "codaq:byok-changed";
export const byokChanged = () => window.dispatchEvent(new Event(EVENT));

/** Enabled keys for the picker (paid plans only; Free never asks the server). */
export function useByokKeys(paid: boolean): ByokKey[] | null {
  const [keys, setKeys] = useState<ByokKey[] | null>(paid ? null : []);
  useEffect(() => {
    if (!paid) return;
    let alive = true;
    const load = () =>
      byokApi
        .list()
        .then((r) => alive && setKeys(r.keys.filter((k) => k.enabled)))
        .catch(() => alive && setKeys([]));
    void load();
    window.addEventListener(EVENT, load);
    return () => {
      alive = false;
      window.removeEventListener(EVENT, load);
    };
  }, [paid]);
  return keys;
}

import { useSyncExternalStore } from "react";
import type { ByokProvider } from "@codaq/core";
import { api } from "./api";

/**
 * Bring your own key (same endpoints as apps/web/src/lib/byok.ts). The key is sent once over HTTPS,
 * checked with the provider and stored encrypted on the server; the app only ever gets a masked
 * hint back, never the key. Paid plans only (the server enforces it).
 */
export interface ByokKey {
  provider: ByokProvider;
  label: string;
  hint: string;
  model: string;
  models: string[];
  enabled: boolean;
  validatedAt: string;
  lastUsedAt?: string;
  problem?: { code: string; message: string; at: string };
}
export interface ByokProviderInfo {
  id: ByokProvider;
  label: string;
  keyUrl: string;
  keyHelp: string;
  defaultModel: string;
}

const enc = encodeURIComponent;
export const byokApi = {
  list: () => api<{ keys: ByokKey[]; providers: ByokProviderInfo[] }>("/byok"),
  save: (provider: ByokProvider, apiKey: string, model?: string) => api<ByokKey>(`/byok/${enc(provider)}`, { method: "PUT", body: { apiKey, model } }),
  update: (provider: ByokProvider, patch: { enabled?: boolean; model?: string }) => api<ByokKey>(`/byok/${enc(provider)}`, { method: "PATCH", body: patch }),
  remove: (provider: ByokProvider) => api(`/byok/${enc(provider)}`, { method: "DELETE" }),
};

/** Turned-on keys for the AI picker, shared by every picker; null = not loaded yet. */
let keys: ByokKey[] | null = null;
let loadedFor: boolean | null = null;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

export function refreshByok(paid: boolean) {
  loadedFor = paid;
  if (!paid) {
    keys = [];
    emit();
    return;
  }
  void byokApi
    .list()
    .then((r) => (keys = r.keys.filter((k) => k.enabled)))
    .catch(() => (keys = keys ?? []))
    .then(emit);
}

/** Clears the list on log out so the next account never sees this one's keys. */
export function resetByok() {
  keys = null;
  loadedFor = null;
  emit();
}

export function useByokKeys(paid: boolean): ByokKey[] | null {
  const v = useSyncExternalStore(
    (l) => {
      listeners.add(l);
      if (loadedFor !== paid) refreshByok(paid);
      return () => listeners.delete(l);
    },
    () => keys,
  );
  return paid ? v : [];
}

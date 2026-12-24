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
  /** Older API deploys sent plain ids; normalised to objects by byokApi. */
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
  defaultModel: string;
  /** Typical start of this provider's keys, shown as a hint only (the provider decides). */
  usualPrefixes?: string[];
}

const toModels = (list: unknown): ByokModel[] =>
  Array.isArray(list) ? list.map((m) => (typeof m === "string" ? { id: m, name: m } : (m as ByokModel))).filter((m) => m && typeof m.id === "string") : [];
const norm = (k: ByokKey): ByokKey => ({ ...k, models: toModels(k.models) });

const enc = encodeURIComponent;
export const byokApi = {
  list: () => api<{ keys: ByokKey[]; providers: ByokProviderInfo[] }>("/byok").then((r) => ({ ...r, keys: r.keys.map(norm) })),
  // Saving checks the key and tries a model with the provider (can take a few seconds per model).
  save: (provider: ByokProvider, apiKey: string, model?: string) => api<ByokKey>(`/byok/${enc(provider)}`, { method: "PUT", body: { apiKey, model }, timeoutMs: 60_000 }).then(norm),
  /** Switching model tests it with the provider first. */
  update: (provider: ByokProvider, patch: { enabled?: boolean; model?: string }) => api<ByokKey>(`/byok/${enc(provider)}`, { method: "PATCH", body: patch, timeoutMs: 45_000 }).then(norm),
  /** Ask the provider again which models the key can use. */
  refreshModels: (provider: ByokProvider) => api<{ models: ByokModel[] }>(`/byok/${enc(provider)}/models`, { timeoutMs: 45_000 }).then((r) => ({ models: toModels(r.models) })),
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

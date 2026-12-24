import AsyncStorage from "@react-native-async-storage/async-storage";
import Constants from "expo-constants";
import { useSyncExternalStore } from "react";
import { AppState } from "react-native";
import { buildAppConfig, FEATURES, type AppConfig, type Feature, type PlanId } from "@codaq/core";
import { api } from "./api";
import { mergeAppConfig } from "./app-config-merge";

export { mergeAppConfig, versionLess } from "./app-config-merge";

/**
 * Plans, plan limits, providers, import limits, the Terms version, feature switches and the
 * minimum supported app version come from the server (GET /app-config), so a platform change
 * reaches installed apps without waiting for a store release or an OTA update.
 *
 *   1. start: the copy saved from the last run (or the one bundled in this build);
 *   2. then the live copy, re-checked when the app returns to the foreground (at most every 5 min);
 *   3. any field the server doesn't send (older API deploy) keeps the bundled value.
 *
 * Only public, non-account data is here. Per-account data (plan, limits, models, balance) comes
 * from GET /me. Build-time settings stay in config.ts: the API/Cognito addresses (needed to reach
 * the server at all), the web site address (the server's PUBLIC_SITE_URL, getcodaq.com, doesn't
 * resolve yet) and purchase links (tied to the store build's payment-policy review).
 */
const KEY = "codaq:app-config:v1";
const REFRESH_MS = 5 * 60_000;

const bundled: AppConfig = buildAppConfig({
  features: Object.fromEntries(Object.keys(FEATURES).map((f) => [f, true])) as Record<Feature, boolean>,
  maintenanceMessage: "This feature is temporarily unavailable. Please try again soon.",
  supportEmail: "support@getcodaq.com",
});
// Not until the server says so (see AppConfig.mobile.gitSignIn).
bundled.mobile = { minVersion: bundled.mobile.minVersion, gitSignIn: false };

let current: AppConfig = bundled;
let fetchedAt = 0;
let inflight: Promise<void> | null = null;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

function set(next: AppConfig) {
  current = next;
  emit();
}

/** Fetch the live config (skipped if fetched in the last 5 minutes unless forced). Never throws. */
export function refreshAppConfig(force = false): Promise<void> {
  if (!force && Date.now() - fetchedAt < REFRESH_MS) return Promise.resolve();
  inflight ??= (async () => {
    try {
      const raw = await api<unknown>("/app-config", { auth: false, timeoutMs: 10_000 });
      fetchedAt = Date.now();
      set(mergeAppConfig(bundled, raw));
      await AsyncStorage.setItem(KEY, JSON.stringify(raw)).catch(() => undefined);
    } catch {
      // Offline or an API without /app-config yet: keep the saved/bundled copy.
    } finally {
      inflight = null;
    }
  })();
  return inflight;
}

/** Load the saved copy, then the live one; re-check on returning to the foreground. Call once at startup. */
export async function startAppConfig(): Promise<void> {
  try {
    const saved = await AsyncStorage.getItem(KEY);
    if (saved) set(mergeAppConfig(bundled, JSON.parse(saved)));
  } catch {
    /* corrupt cache: ignore */
  }
  void refreshAppConfig(true);
  AppState.addEventListener("change", (s) => s === "active" && void refreshAppConfig());
}

/** For non-React code (error messages, API helpers). */
export const getAppConfig = () => current;

export function useAppConfig(): AppConfig {
  return useSyncExternalStore(
    (l) => (listeners.add(l), () => listeners.delete(l)),
    () => current,
  );
}

/** The cheapest plan (in display order) whose limits pass `test`, e.g. the first with workspaces. */
export function firstPlanWith(cfg: AppConfig, test: (l: AppConfig["plans"][PlanId]["limits"]) => boolean): AppConfig["plans"][PlanId] | undefined {
  return cfg.planOrder.map((id) => cfg.plans[id]).find((p) => p && p.recurring && test(p.limits));
}

/** This build's version (app.json "version"). */
export const appVersion = Constants.expoConfig?.version ?? "0.0.0";

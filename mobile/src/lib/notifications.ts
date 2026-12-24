import AsyncStorage from "@react-native-async-storage/async-storage";
import { useSyncExternalStore } from "react";
import { Vibration } from "react-native";
import type { AppNotification, NotificationPrefs } from "@codaq/core";
import { api } from "./api";

/**
 * Notification center, email switches and bulk export (same endpoints as the web's
 * lib/notify-prefs.ts). Email switches live on the account and the server enforces them; the
 * "buzz when the agent needs you" switch is per device, like the web's agent sound.
 */
export const notificationsApi = {
  list: () => api<{ items: AppNotification[]; unread: number }>("/notifications"),
  read: (ids?: string[]) => api<{ marked: number }>("/notifications/read", { body: { ids } }),
  savePrefs: (notificationPrefs: Partial<NotificationPrefs>) => api<{ notificationPrefs: NotificationPrefs }>("/me", { method: "PUT", body: { notificationPrefs } }),
  startExport: () => api<{ exportId: string; status: string }>("/me/exports", { body: {} }),
  exportStatus: (id: string) => api<{ exportId: string; status: "pending" | "ready" | "failed"; count?: number; bytes?: number; expiresAt: string; url?: string }>(`/me/exports/${encodeURIComponent(id)}`),
};

const BUZZ_KEY = "codaq:notify-buzz";
let buzz = true;
const listeners = new Set<() => void>();
void AsyncStorage.getItem(BUZZ_KEY).then((v) => {
  if (v === null) return;
  buzz = v === "1";
  listeners.forEach((l) => l());
});

/** Vibrate when the agent needs your answer (a permission request or a question). On by default. */
export function useAgentBuzz(): [boolean, (v: boolean) => void] {
  const v = useSyncExternalStore(
    (l) => (listeners.add(l), () => listeners.delete(l)),
    () => buzz,
  );
  return [
    v,
    (next) => {
      buzz = next;
      void AsyncStorage.setItem(BUZZ_KEY, next ? "1" : "0");
      listeners.forEach((l) => l());
    },
  ];
}

export function buzzForAttention() {
  if (buzz) Vibration.vibrate([0, 120, 80, 120]);
}

/**
 * Where a notification leads, inside the app. Notifications carry web paths (/workspace?p=…,
 * /settings?tab=data&export=…); anything else opens the matching page in the app or nothing.
 */
export type NotificationTarget = { kind: "project"; id: string } | { kind: "export"; id: string } | { kind: "path"; path: string } | null;

export function targetOf(url: string | undefined): NotificationTarget {
  if (!url) return null;
  try {
    const u = new URL(url, "https://codaq.app");
    const p = u.searchParams;
    if (u.pathname === "/workspace" && p.get("p")) return { kind: "project", id: p.get("p")! };
    if (u.pathname === "/settings" && p.get("export")) return { kind: "export", id: p.get("export")! };
    const inApp: Record<string, string> = { "/home": "/", "/projects": "/projects", "/deployments": "/deployments", "/integrations": "/integrations", "/import": "/import", "/billing": "/plans" };
    if (inApp[u.pathname]) return { kind: "path", path: inApp[u.pathname]! };
    if (u.pathname === "/settings") return { kind: "path", path: p.get("tab") ? `/settings/${p.get("tab")}` : "/settings" };
  } catch {
    /* not a URL */
  }
  return null;
}

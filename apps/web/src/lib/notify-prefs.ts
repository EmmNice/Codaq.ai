"use client";

/**
 * Per-device agent notifications: a sound when the agent needs your answer, and a browser
 * notification when it finishes or needs you while the tab is in the background. Email switches
 * are on the account (Settings → Notifications) and enforced by the server.
 */
import { useCallback, useSyncExternalStore } from "react";
import { api } from "./api";
import type { AppNotification, NotificationPrefs } from "@codaq/core";

const SOUND = "codaq:notify-sound";
const DESKTOP = "codaq:notify-desktop";
const EVENT = "codaq:notify-prefs";

const read = (k: string, fallback: boolean) => {
  try {
    const v = localStorage.getItem(k);
    return v === null ? fallback : v === "1";
  } catch {
    return fallback;
  }
};
const subscribe = (cb: () => void) => {
  window.addEventListener(EVENT, cb);
  window.addEventListener("storage", cb);
  return () => {
    window.removeEventListener(EVENT, cb);
    window.removeEventListener("storage", cb);
  };
};
function usePref(key: string, fallback: boolean): [boolean, (v: boolean) => void] {
  const v = useSyncExternalStore(subscribe, () => read(key, fallback), () => fallback);
  return [
    v,
    useCallback((next: boolean) => {
      try {
        localStorage.setItem(key, next ? "1" : "0");
      } catch {
        /* private mode */
      }
      window.dispatchEvent(new Event(EVENT));
    }, [key]),
  ];
}

export const useAgentSound = () => usePref(SOUND, true);
export const useDesktopNotify = () => usePref(DESKTOP, false);

/** A short two-note chime (Web Audio, no file to download). */
export function playChime() {
  if (!read(SOUND, true)) return;
  try {
    const ctx = new AudioContext();
    const t = ctx.currentTime;
    for (const [i, f] of [660, 880].entries()) {
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.frequency.value = f;
      o.type = "sine";
      g.gain.setValueAtTime(0.0001, t + i * 0.16);
      g.gain.exponentialRampToValueAtTime(0.18, t + i * 0.16 + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, t + i * 0.16 + 0.28);
      o.connect(g).connect(ctx.destination);
      o.start(t + i * 0.16);
      o.stop(t + i * 0.16 + 0.3);
    }
    setTimeout(() => void ctx.close(), 900);
  } catch {
    /* audio blocked until the person interacts with the page */
  }
}

/** Shows a browser notification when the page isn't visible (and the person turned them on). */
export function desktopNotify(title: string, body: string, url?: string) {
  if (!read(DESKTOP, false) || typeof Notification === "undefined" || Notification.permission !== "granted" || document.visibilityState === "visible") return;
  try {
    const n = new Notification(title, { body: body.slice(0, 180), icon: "/icon.svg", tag: "codaq-agent" });
    n.onclick = () => {
      window.focus();
      if (url) location.assign(url);
      n.close();
    };
  } catch {
    /* some browsers only allow notifications from a service worker */
  }
}

export const notificationsApi = {
  list: () => api<{ items: AppNotification[]; unread: number }>("/notifications"),
  read: (ids?: string[]) => api<{ marked: number }>("/notifications/read", { body: { ids } }),
  savePrefs: (notificationPrefs: Partial<NotificationPrefs>) => api<{ notificationPrefs: NotificationPrefs }>("/me", { method: "PUT", body: { notificationPrefs } }),
  startExport: () => api<{ exportId: string; status: string }>("/me/exports", { body: {} }),
  exportStatus: (id: string) => api<{ exportId: string; status: "pending" | "ready" | "failed"; count?: number; bytes?: number; expiresAt: string; url?: string }>(`/me/exports/${id}`),
};

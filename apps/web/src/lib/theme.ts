"use client";

/**
 * Appearance: "system" (follow the device), "light" or "dark". Stored per device (a device
 * preference, kept when a different account signs in). The resolved theme is written to
 * <html data-theme> by the inline script in app/layout.tsx before first paint, and kept in sync here.
 */
import { useCallback, useEffect, useSyncExternalStore } from "react";

export type ThemeChoice = "system" | "light" | "dark";
import { isPublicPath, THEME_KEY } from "./theme-boot";
export { THEME_KEY };
const EVENT = "codaq:theme";

const read = (): ThemeChoice => {
  try {
    const v = localStorage.getItem(THEME_KEY);
    return v === "light" || v === "dark" ? v : "system";
  } catch {
    return "system";
  }
};

export function resolveTheme(choice: ThemeChoice): "light" | "dark" {
  if (choice !== "system") return choice;
  return typeof window !== "undefined" && window.matchMedia?.("(prefers-color-scheme: light)").matches ? "light" : "dark";
}

export function apply(choice: ThemeChoice = read()) {
  // Public pages keep the site's light design whatever the signed-in choice is.
  const t = isPublicPath(window.location.pathname) ? "light" : resolveTheme(choice);
  document.documentElement.dataset.theme = t;
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", t === "light" ? "#F6F6F8" : "#0B0B0E");
}

const subscribe = (cb: () => void) => {
  window.addEventListener(EVENT, cb);
  window.addEventListener("storage", cb);
  return () => {
    window.removeEventListener(EVENT, cb);
    window.removeEventListener("storage", cb);
  };
};

export function useTheme(): [ThemeChoice, (t: ThemeChoice) => void, "light" | "dark"] {
  const choice = useSyncExternalStore(subscribe, read, () => "system" as ThemeChoice);
  useEffect(() => {
    apply(choice);
    if (choice !== "system") return;
    const mq = window.matchMedia("(prefers-color-scheme: light)");
    const on = () => apply("system");
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, [choice]);
  const set = useCallback((t: ThemeChoice) => {
    try {
      localStorage.setItem(THEME_KEY, t);
    } catch {
      /* private mode */
    }
    apply(t);
    window.dispatchEvent(new Event(EVENT));
  }, []);
  return [choice, set, typeof window === "undefined" ? "dark" : resolveTheme(choice)];
}


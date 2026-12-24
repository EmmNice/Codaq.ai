import AsyncStorage from "@react-native-async-storage/async-storage";
import { createContext, useContext, useSyncExternalStore } from "react";
import { useColorScheme } from "react-native";

/**
 * Codaq design tokens, copied from packages/ui/src/theme.css (dark is the app default; the light
 * values are the html[data-theme="light"] overrides). Same names as the web's Tailwind tokens.
 */
const dark = {
  obsidian: "#0b0b0e", // page
  charcoal: "#16161d", // cards, sidebar
  charcoal2: "#1c1c25",
  line: "#2a2a36",
  lineSoft: "#22222e",
  slate: "#8a8a93", // muted text
  slate2: "#b4b4bd", // body text
  white: "#ffffff", // headings / primary text
  pink: "#ff13f0",
  pink300: "#ff7af5",
  pink600: "#d10fc4",
  success: "#2ee6a6",
  warning: "#ffb547",
  danger: "#ff4d6d",
  dangerText: "#ffb3c1",
  /** white/[0.06], white/[0.08]: the subtle fills used for chips and the active nav item. */
  fill: "rgba(255,255,255,0.06)",
  fillActive: "rgba(255,255,255,0.08)",
  pinkTint: "rgba(255,19,240,0.16)",
  pinkRing: "rgba(255,19,240,0.25)",
  /** "New project" is white on dark, ink on light. */
  invert: "#ffffff",
  onInvert: "#0b0b0e",
  scrim: "rgba(0,0,0,0.6)",
};
export type Palette = typeof dark;

const light: Palette = {
  obsidian: "#f6f6f8",
  charcoal: "#ffffff",
  charcoal2: "#f0f0f4",
  line: "#dedee5",
  lineSoft: "#eaeaf0",
  slate: "#6b6b76",
  slate2: "#3d3d47",
  white: "#121217",
  pink: "#ff13f0",
  pink300: "#c0089f",
  pink600: "#d10fc4",
  success: "#0f9f6e",
  warning: "#b45309",
  danger: "#d61f45",
  dangerText: "#b4123a",
  fill: "rgba(18,18,23,0.05)",
  fillActive: "rgba(18,18,23,0.07)",
  pinkTint: "rgba(255,19,240,0.10)",
  pinkRing: "rgba(255,19,240,0.25)",
  invert: "#121217",
  onInvert: "#ffffff",
  scrim: "rgba(18,18,23,0.4)",
};

export const palettes = { dark, light };
export const radius = { lg: 8, xl: 12, "2xl": 16, "3xl": 24, full: 999 };

/** Font families loaded in app/_layout.tsx (the web uses Geist, Geist Mono and Nunito). */
export const fonts = {
  regular: "Geist_400Regular",
  medium: "Geist_500Medium",
  semibold: "Geist_600SemiBold",
  bold: "Geist_700Bold",
  mono: "GeistMono_400Regular",
  wordmark: "Nunito_800ExtraBold",
};

// ── Appearance (like the web's Settings → Appearance: system / light / dark, per device) ──────
export type ThemeChoice = "system" | "light" | "dark";
const KEY = "codaq-theme";
let choice: ThemeChoice = "system";
const listeners = new Set<() => void>();
void AsyncStorage.getItem(KEY).then((v) => {
  if (v === "light" || v === "dark") {
    choice = v;
    listeners.forEach((l) => l());
  }
});
export function setThemeChoice(next: ThemeChoice) {
  choice = next;
  void AsyncStorage.setItem(KEY, next);
  listeners.forEach((l) => l());
}
export function useThemeChoice(): [ThemeChoice, (c: ThemeChoice) => void] {
  const c = useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => void listeners.delete(cb);
    },
    () => choice,
  );
  return [c, setThemeChoice];
}

/** Resolved scheme for the signed-in app. */
export function useAppScheme(): "light" | "dark" {
  const [c] = useThemeChoice();
  const system = useColorScheme();
  return c === "system" ? (system === "light" ? "light" : "dark") : c;
}

/**
 * Screens can force a scheme: sign-in, sign-up and reset always use the light design, as the
 * web's public pages do (apps/web/src/lib/theme-boot.ts PUBLIC_PATH_SOURCE).
 */
export const SchemeContext = createContext<"light" | "dark" | null>(null);

export function useScheme(): "light" | "dark" {
  const forced = useContext(SchemeContext);
  const app = useAppScheme();
  return forced ?? app;
}

export function useTheme(): Palette {
  return palettes[useScheme()];
}

export function useIsDark() {
  return useScheme() === "dark";
}

import { useColorScheme } from "react-native";

/** Brand tokens from packages/ui/src/theme.css (dark is the default, light follows the OS). */
const dark = {
  bg: "#0b0b0e",
  card: "#16161d",
  card2: "#1c1c25",
  line: "#2a2a36",
  lineSoft: "#22222e",
  muted: "#8a8a93",
  body: "#b4b4bd",
  text: "#ffffff",
  pink: "#ff13f0",
  pinkSoft: "#ff7af5",
  pinkTint: "rgba(255,19,240,0.12)",
  success: "#2ee6a6",
  warning: "#ffb547",
  danger: "#ff4d6d",
  onPink: "#ffffff",
};

export type Palette = typeof dark;

const light: Palette = {
  bg: "#f6f6f8",
  card: "#ffffff",
  card2: "#f0f0f4",
  line: "#dedee5",
  lineSoft: "#eaeaf0",
  muted: "#6b6b76",
  body: "#3d3d47",
  text: "#121217",
  pink: "#ff13f0",
  pinkSoft: "#c0089f",
  pinkTint: "rgba(255,19,240,0.10)",
  success: "#0f9f6e",
  warning: "#b45309",
  danger: "#d61f45",
  onPink: "#ffffff",
};

export const radius = { card: 16, button: 12, input: 12, pill: 999 };

export function useTheme(): Palette {
  return useColorScheme() === "light" ? light : dark;
}

export function useIsDark() {
  return useColorScheme() !== "light";
}

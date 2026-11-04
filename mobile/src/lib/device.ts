import * as Device from "expo-device";
import { Platform, useWindowDimensions } from "react-native";

/**
 * What kind of device the app is on, and which layout to use.
 *
 * The *hardware* type comes from expo-device (Android derives it from the screen diagonal:
 * 3–6.9" phone, 7–18" tablet). The *layout* comes from the current window size in dp, because
 * that is what changes at runtime: a foldable opened up, a phone turned sideways, split screen,
 * Samsung DeX or a resizable iPhone window. Android 16 ignores orientation locks on large
 * screens, so every screen adapts instead of locking to portrait.
 *
 * Breakpoints (dp, the shortest side unless noted):
 *   < 360         small phone (Galaxy A0x, older iPhone SE): tighter padding and type
 *   360–599       phone
 *   ≥ 600         tablet-sized window (tablet, open foldable)
 *   width ≥ 900   wide: persistent sidebar; the project screen shows chat and preview side by side
 */
export type DeviceKind = "phone" | "foldable" | "tablet" | "desktop" | "tv" | "unknown";
export type LayoutClass = "compact" | "regular" | "wide";

const FOLDABLE = /fold|flip|razr|find n|magic ?v|mix ?fold|pixel ?fold|open$/i;

export function hardwareKind(): DeviceKind {
  const model = `${Device.modelName ?? ""} ${Device.designName ?? ""}`;
  switch (Device.deviceType) {
    case Device.DeviceType.TABLET:
      return FOLDABLE.test(model) ? "foldable" : "tablet";
    case Device.DeviceType.PHONE:
      return FOLDABLE.test(model) ? "foldable" : "phone";
    case Device.DeviceType.DESKTOP:
      return "desktop";
    case Device.DeviceType.TV:
      return "tv";
    default:
      return "unknown";
  }
}

export interface DeviceLayout {
  kind: DeviceKind;
  layout: LayoutClass;
  width: number;
  height: number;
  landscape: boolean;
  /** Small phone: < 360dp wide. */
  small: boolean;
  /** Tablet-sized window right now (shortest side ≥ 600dp). */
  large: boolean;
  /** Persistent sidebar and split project view. */
  wide: boolean;
  /** Horizontal page padding. */
  gutter: number;
  /** Max width of reading content (forms, lists) so lines stay readable on tablets. */
  contentWidth: number;
}

export function layoutFor(width: number, height: number, kind: DeviceKind = hardwareKind()): DeviceLayout {
  const shortest = Math.min(width, height);
  const small = width < 360;
  const large = shortest >= 600;
  const wide = width >= 900 || (large && width >= 840);
  return {
    kind,
    layout: wide ? "wide" : small ? "compact" : "regular",
    width,
    height,
    landscape: width > height,
    small,
    large,
    wide,
    gutter: small ? 14 : large ? 32 : 20,
    contentWidth: 760,
  };
}

/** Re-renders on rotation, fold/unfold and window resize. */
export function useDeviceLayout(): DeviceLayout {
  const { width, height } = useWindowDimensions();
  return layoutFor(width, height);
}

/** One line for diagnostics and support: "Samsung SM-S931B · phone · Android 16 (API 36) · 412×915dp". */
export function deviceSummary(width?: number, height?: number): string {
  const name = [Device.manufacturer, Device.modelName].filter(Boolean).join(" ") || "Unknown device";
  const os = Platform.OS === "android" ? `Android ${Device.osVersion ?? "?"} (API ${Device.platformApiLevel ?? Platform.Version})` : `${Device.osName ?? Platform.OS} ${Device.osVersion ?? ""}`.trim();
  const size = width && height ? ` · ${Math.round(width)}×${Math.round(height)}dp` : "";
  const ram = Device.totalMemory ? ` · ${Math.round(Device.totalMemory / 1024 ** 3)} GB RAM` : "";
  return `${name} · ${hardwareKind()}${Device.isDevice ? "" : " (emulator)"} · ${os}${size}${ram}`;
}

import { AlertCircle, CheckCircle2, Eye, EyeOff } from "lucide-react-native";
import { useState, type ReactNode } from "react";
import {
  ActivityIndicator,
  Pressable,
  Text as RNText,
  TextInput,
  View,
  type PressableProps,
  type StyleProp,
  type TextInputProps,
  type TextProps,
  type TextStyle,
  type ViewStyle,
} from "react-native";
import { fonts, radius, useTheme, type Palette } from "@/lib/theme";

/**
 * React Native versions of packages/ui (Input, PasswordInput, Alert, SubmitButton, Spinner) and
 * the btn-* utilities in theme.css, with the same tokens, sizes and states.
 */

type Tone = "white" | "slate" | "slate2" | "pink" | "pink300" | "danger" | "success" | "warning";
const weightFont: Record<string, string> = { "400": fonts.regular, "500": fonts.medium, "600": fonts.semibold, "700": fonts.bold, "800": fonts.bold };

/** Geist text. `tone` picks a token colour (default text-slate-2, like the web body). */
export function Text({ style, tone = "slate2", weight = "400", mono, ...props }: TextProps & { tone?: Tone; weight?: "400" | "500" | "600" | "700"; mono?: boolean }) {
  const t = useTheme();
  const color = { white: t.white, slate: t.slate, slate2: t.slate2, pink: t.pink, pink300: t.pink300, danger: t.dangerText, success: t.success, warning: t.warning }[tone];
  return <RNText {...props} style={[{ color, fontSize: 15, fontFamily: mono ? fonts.mono : weightFont[weight] }, style]} />;
}

export function H1({ children, style, center }: { children: ReactNode; style?: StyleProp<TextStyle>; center?: boolean }) {
  return (
    <Text tone="white" weight="600" style={[{ fontSize: 28, lineHeight: 33, letterSpacing: -0.6, textAlign: center ? "center" : "left" }, style]}>
      {children}
    </Text>
  );
}

type Variant = "primary" | "outline" | "ghost" | "danger" | "invert";
function variantStyle(v: Variant, t: Palette): { bg: string; fg: string; border: string } {
  switch (v) {
    case "primary":
      return { bg: t.pink, fg: "#ffffff", border: t.pink };
    case "danger":
      return { bg: t.danger, fg: "#ffffff", border: t.danger };
    case "outline":
      return { bg: t.charcoal, fg: t.white, border: t.line };
    case "invert":
      return { bg: t.invert, fg: t.onInvert, border: t.invert };
    default:
      return { bg: "transparent", fg: t.slate2, border: "transparent" };
  }
}

/** btn-primary / btn-outline / btn-ghost: rounded-xl, px-4 py-2.5, text-sm semibold. */
export function Button({
  title,
  variant = "primary",
  busy,
  disabled,
  icon,
  style,
  textStyle,
  ...rest
}: Omit<PressableProps, "style" | "children"> & { title: string; variant?: Variant; busy?: boolean; icon?: ReactNode; style?: StyleProp<ViewStyle>; textStyle?: StyleProp<TextStyle> }) {
  const t = useTheme();
  const s = variantStyle(variant, t);
  const off = Boolean(disabled || busy);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={title}
      accessibilityState={{ disabled: off, busy: Boolean(busy) }}
      disabled={off}
      style={({ pressed }) => [
        {
          minHeight: 44,
          paddingHorizontal: 16,
          paddingVertical: 10,
          borderRadius: radius.xl,
          borderWidth: 1,
          borderColor: s.border,
          backgroundColor: s.bg,
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "center",
          gap: 8,
          opacity: off ? 0.5 : 1,
          transform: [{ scale: pressed && variant === "primary" ? 0.98 : 1 }],
        },
        variant === "primary" && { shadowColor: t.pink, shadowOpacity: 0.45, shadowRadius: 12, shadowOffset: { width: 0, height: 0 }, elevation: 4 },
        pressed && variant !== "primary" && { backgroundColor: variant === "ghost" ? t.fill : s.bg, borderColor: variant === "outline" ? `${t.pink}99` : s.border },
        style,
      ]}
      {...rest}
    >
      {busy ? <ActivityIndicator size="small" color={s.fg} /> : icon}
      <Text weight="600" style={[{ color: s.fg, fontSize: 14 }, textStyle]}>
        {title}
      </Text>
    </Pressable>
  );
}

/** Full-width primary submit (packages/ui SubmitButton: btn-primary w-full py-3). */
export function SubmitButton(props: Parameters<typeof Button>[0]) {
  return <Button {...props} style={[{ minHeight: 48, width: "100%" }, props.style]} />;
}

const inputBase = (t: Palette, focused: boolean): TextStyle => ({
  minHeight: 46,
  borderRadius: radius.xl,
  borderWidth: 1,
  borderColor: focused ? `${t.pink}b3` : t.line,
  backgroundColor: t.obsidian,
  paddingHorizontal: 14,
  paddingVertical: 10,
  fontSize: 16,
  fontFamily: fonts.regular,
  color: t.white,
});

function Label({ children, aside }: { children: ReactNode; aside?: ReactNode }) {
  return (
    <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
      <Text weight="500" style={{ fontSize: 14 }}>
        {children}
      </Text>
      {aside}
    </View>
  );
}

export function Input({ label, hint, style, onFocus, onBlur, ...props }: TextInputProps & { label?: string; hint?: string }) {
  const t = useTheme();
  const [focused, setFocused] = useState(false);
  return (
    <View style={{ gap: 6 }}>
      {label ? <Label>{label}</Label> : null}
      <TextInput
        accessibilityLabel={label}
        placeholderTextColor={`${t.slate}b3`}
        selectionColor={t.pink}
        onFocus={(e) => (setFocused(true), onFocus?.(e))}
        onBlur={(e) => (setFocused(false), onBlur?.(e))}
        style={[inputBase(t, focused), style]}
        {...props}
      />
      {hint ? <Text tone="slate" style={{ fontSize: 12 }}>{hint}</Text> : null}
    </View>
  );
}

/** Password field with the show/hide eye and an optional element beside the label. */
export function PasswordInput({ label, labelAside, onFocus, onBlur, ...props }: TextInputProps & { label: string; labelAside?: ReactNode }) {
  const t = useTheme();
  const [show, setShow] = useState(false);
  const [focused, setFocused] = useState(false);
  return (
    <View style={{ gap: 6 }}>
      <Label aside={labelAside}>{label}</Label>
      <View>
        <TextInput
          accessibilityLabel={label}
          secureTextEntry={!show}
          autoCapitalize="none"
          autoCorrect={false}
          placeholderTextColor={`${t.slate}b3`}
          selectionColor={t.pink}
          onFocus={(e) => (setFocused(true), onFocus?.(e))}
          onBlur={(e) => (setFocused(false), onBlur?.(e))}
          style={[inputBase(t, focused), { paddingRight: 44 }]}
          {...props}
        />
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={show ? "Hide password" : "Show password"}
          onPress={() => setShow((v) => !v)}
          hitSlop={6}
          style={{ position: "absolute", right: 0, top: 0, bottom: 0, width: 44, alignItems: "center", justifyContent: "center" }}
        >
          {show ? <EyeOff size={16} color={t.slate} /> : <Eye size={16} color={t.slate} />}
        </Pressable>
      </View>
    </View>
  );
}

export function Alert({ kind = "error", children }: { kind?: "error" | "success" | "info"; children: ReactNode }) {
  const t = useTheme();
  const c =
    kind === "error"
      ? { border: `${t.danger}66`, bg: `${t.danger}1a`, fg: t.dangerText }
      : kind === "success"
        ? { border: `${t.success}66`, bg: `${t.success}1a`, fg: t.success }
        : { border: t.line, bg: t.charcoal, fg: t.slate2 };
  const Icon = kind === "success" ? CheckCircle2 : AlertCircle;
  return (
    <View
      accessibilityRole={kind === "error" ? "alert" : "text"}
      accessibilityLiveRegion="polite"
      style={{ flexDirection: "row", alignItems: "flex-start", gap: 10, borderRadius: radius.xl, borderWidth: 1, borderColor: c.border, backgroundColor: c.bg, paddingHorizontal: 14, paddingVertical: 12 }}
    >
      <Icon size={16} color={c.fg} style={{ marginTop: 2 }} />
      <View style={{ flex: 1 }}>{typeof children === "string" ? <Text style={{ color: c.fg, fontSize: 14, lineHeight: 20 }}>{children}</Text> : children}</View>
    </View>
  );
}

export function Card({ children, style }: { children: ReactNode; style?: StyleProp<ViewStyle> }) {
  const t = useTheme();
  return <View style={[{ borderRadius: radius["2xl"], borderWidth: 1, borderColor: t.line, backgroundColor: t.charcoal, padding: 16 }, style]}>{children}</View>;
}

export function Spinner({ size = "small" }: { size?: "small" | "large" }) {
  const t = useTheme();
  return <ActivityIndicator size={size} color={t.pink} accessibilityLabel="Loading" />;
}

export function Center({ children }: { children: ReactNode }) {
  const t = useTheme();
  return <View style={{ flex: 1, alignItems: "center", justifyContent: "center", gap: 16, padding: 24, backgroundColor: t.obsidian }}>{children}</View>;
}

/** Divider with a centered label (web AuthDivider). */
export function Divider({ label }: { label?: string }) {
  const t = useTheme();
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 12, marginVertical: 8 }}>
      <View style={{ height: 1, flex: 1, backgroundColor: label ? t.line : t.lineSoft }} />
      {label ? <Text tone="slate" style={{ fontSize: 12 }}>{label}</Text> : null}
      {label ? <View style={{ height: 1, flex: 1, backgroundColor: t.line }} /> : null}
    </View>
  );
}

/**
 * Codaq's toggle (instead of the system Switch, which looks different on every phone): pink track
 * when on, white knob, same size on Android and iOS. Same props as Switch for a drop-in swap.
 */
export function Toggle({
  value,
  onValueChange,
  disabled,
  accessibilityLabel,
}: {
  value: boolean;
  onValueChange?: (v: boolean) => void;
  disabled?: boolean;
  accessibilityLabel?: string;
  trackColor?: unknown;
  thumbColor?: unknown;
}) {
  const t = useTheme();
  return (
    <Pressable
      accessibilityRole="switch"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ checked: value, disabled: Boolean(disabled) }}
      disabled={disabled}
      hitSlop={8}
      onPress={() => onValueChange?.(!value)}
      style={{ width: 44, height: 26, borderRadius: 13, padding: 3, justifyContent: "center", backgroundColor: value ? t.pink : t.line, opacity: disabled ? 0.5 : 1 }}
    >
      <View style={{ width: 20, height: 20, borderRadius: 10, backgroundColor: "#ffffff", alignSelf: value ? "flex-end" : "flex-start", shadowColor: "#000", shadowOpacity: 0.25, shadowRadius: 2, shadowOffset: { width: 0, height: 1 }, elevation: 2 }} />
    </Pressable>
  );
}

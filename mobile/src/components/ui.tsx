import type { ReactNode } from "react";
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text as RNText,
  TextInput,
  View,
  type PressableProps,
  type StyleProp,
  type TextInputProps,
  type TextProps,
  type ViewStyle,
} from "react-native";
import { radius, useTheme } from "@/lib/theme";

export function Text({ style, tone = "text", ...props }: TextProps & { tone?: "text" | "body" | "muted" | "pink" | "danger" | "success" }) {
  const t = useTheme();
  const color = { text: t.text, body: t.body, muted: t.muted, pink: t.pinkSoft, danger: t.danger, success: t.success }[tone];
  return <RNText {...props} style={[{ color, fontSize: 15 }, style]} />;
}

export function Title({ children, style }: { children: ReactNode; style?: TextProps["style"] }) {
  return <Text style={[{ fontSize: 26, fontWeight: "700", letterSpacing: -0.4 }, style]}>{children}</Text>;
}

export function Button({
  title,
  onPress,
  variant = "primary",
  busy,
  disabled,
  style,
  icon,
  ...rest
}: Omit<PressableProps, "style" | "children"> & {
  title: string;
  variant?: "primary" | "outline" | "ghost" | "danger";
  busy?: boolean;
  icon?: ReactNode;
  style?: StyleProp<ViewStyle>;
}) {
  const t = useTheme();
  const off = disabled || busy;
  const bg = { primary: t.pink, outline: "transparent", ghost: "transparent", danger: t.danger }[variant];
  const fg = variant === "primary" || variant === "danger" ? t.onPink : t.text;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled: !!off, busy: !!busy }}
      onPress={onPress}
      disabled={off}
      style={({ pressed }) => [
        styles.button,
        { backgroundColor: bg, borderColor: variant === "outline" ? t.line : "transparent", opacity: off ? 0.5 : pressed ? 0.8 : 1 },
        style,
      ]}
      {...rest}
    >
      {busy ? <ActivityIndicator color={fg} /> : icon}
      <RNText style={{ color: fg, fontSize: 15, fontWeight: "600" }}>{title}</RNText>
    </Pressable>
  );
}

export function Input({ label, style, ...props }: TextInputProps & { label?: string }) {
  const t = useTheme();
  return (
    <View style={{ gap: 6 }}>
      {label ? <Text style={{ fontSize: 13, fontWeight: "500" }} tone="body">{label}</Text> : null}
      <TextInput
        placeholderTextColor={t.muted}
        selectionColor={t.pink}
        style={[styles.input, { color: t.text, backgroundColor: t.card, borderColor: t.line }, style]}
        {...props}
      />
    </View>
  );
}

export function Card({ children, style }: { children: ReactNode; style?: StyleProp<ViewStyle> }) {
  const t = useTheme();
  return <View style={[styles.card, { backgroundColor: t.card, borderColor: t.line }, style]}>{children}</View>;
}

export function Alert({ kind = "error", children }: { kind?: "error" | "info" | "success"; children: ReactNode }) {
  const t = useTheme();
  const color = kind === "error" ? t.danger : kind === "success" ? t.success : t.line;
  return (
    <View accessibilityRole="alert" style={[styles.alert, { borderColor: color, backgroundColor: kind === "info" ? t.card2 : `${color}1a` }]}>
      <Text style={{ fontSize: 14 }} tone={kind === "error" ? "danger" : "body"}>
        {children}
      </Text>
    </View>
  );
}

export function Center({ children }: { children: ReactNode }) {
  const t = useTheme();
  return <View style={[styles.center, { backgroundColor: t.bg }]}>{children}</View>;
}

export function Spinner() {
  const t = useTheme();
  return <ActivityIndicator color={t.pink} />;
}

const styles = StyleSheet.create({
  button: {
    minHeight: 48,
    paddingHorizontal: 16,
    borderRadius: radius.button,
    borderWidth: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
  },
  input: { minHeight: 48, borderWidth: 1, borderRadius: radius.input, paddingHorizontal: 14, fontSize: 16 },
  card: { borderWidth: 1, borderRadius: radius.card, padding: 16 },
  alert: { borderWidth: 1, borderRadius: radius.button, padding: 12 },
  center: { flex: 1, alignItems: "center", justifyContent: "center", gap: 16, padding: 24 },
});

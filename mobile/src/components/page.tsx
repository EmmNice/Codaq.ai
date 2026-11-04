import { useState, type ReactNode } from "react";
import { KeyboardAvoidingView, Pressable, RefreshControl, ScrollView, View } from "react-native";
import { useDeviceLayout } from "@/lib/device";
import { radius, useTheme } from "@/lib/theme";
import { AppHeader } from "./sidebar";
import { Text } from "./ui";

/**
 * A top-level app page (web: `mx-auto max-w-3xl px-5 pt-8 pb-16`): app bar, title, optional
 * pull-to-refresh, and content that stays a readable width on tablets and open foldables.
 */
export function Page({ title, subtitle, children, onRefresh }: { title: string; subtitle?: string; children: ReactNode; onRefresh?: () => Promise<unknown> }) {
  const t = useTheme();
  const d = useDeviceLayout();
  const [refreshing, setRefreshing] = useState(false);
  return (
    <View style={{ flex: 1, backgroundColor: t.obsidian }}>
      <AppHeader />
      <KeyboardAvoidingView style={{ flex: 1 }} behavior="padding">
        <ScrollView
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={{ paddingHorizontal: d.gutter, paddingTop: d.large ? 48 : 32, paddingBottom: 64 }}
          refreshControl={
            onRefresh ? (
              <RefreshControl
                tintColor={t.pink}
                colors={[t.pink]}
                refreshing={refreshing}
                onRefresh={async () => {
                  setRefreshing(true);
                  await onRefresh().catch(() => undefined);
                  setRefreshing(false);
                }}
              />
            ) : undefined
          }
        >
          <View style={{ width: "100%", maxWidth: d.contentWidth, alignSelf: "center" }}>
            <Text tone="white" weight="700" accessibilityRole="header" style={{ fontSize: d.small ? 22 : 24 }}>{title}</Text>
            {subtitle ? <Text tone="slate" style={{ marginTop: 4, fontSize: 14, lineHeight: 20 }}>{subtitle}</Text> : null}
            <View style={{ marginTop: 24, gap: 16 }}>{children}</View>
          </View>
        </ScrollView>
      </KeyboardAvoidingView>
    </View>
  );
}

/** Uppercase section label (web: text-sm font-semibold tracking-wider text-slate uppercase). */
export function SectionLabel({ children, style }: { children: ReactNode; style?: object }) {
  return (
    <Text tone="slate" weight="600" style={[{ fontSize: 12, letterSpacing: 1.2, textTransform: "uppercase", marginTop: 12 }, style]}>
      {children}
    </Text>
  );
}

/** Pill badge (Connected / Live / Not live / PRO). */
export function Badge({ label, color, bg, icon }: { label: string; color: string; bg: string; icon?: ReactNode }) {
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 4, borderRadius: radius.full, backgroundColor: bg, paddingHorizontal: 10, paddingVertical: 3 }}>
      {icon}
      <Text weight="500" style={{ color, fontSize: 12 }}>{label}</Text>
    </View>
  );
}

/** Segmented tabs (web: role=tablist rounded-xl border bg-charcoal p-1). */
export function Tabs<T extends string>({ value, onChange, options, label }: { value: T; onChange: (v: T) => void; options: { id: T; label: string; icon?: ReactNode }[]; label: string }) {
  const t = useTheme();
  return (
    <View accessibilityRole="tablist" accessibilityLabel={label} style={{ flexDirection: "row", gap: 4, borderRadius: radius.xl, borderWidth: 1, borderColor: t.line, backgroundColor: t.charcoal, padding: 4 }}>
      {options.map((o) => {
        const active = o.id === value;
        return (
          <Pressable
            key={o.id}
            accessibilityRole="tab"
            accessibilityState={{ selected: active }}
            accessibilityLabel={o.label}
            onPress={() => onChange(o.id)}
            style={{ flex: 1, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8, borderRadius: radius.lg, paddingHorizontal: 8, paddingVertical: 9, backgroundColor: active ? t.fillActive : "transparent" }}
          >
            {o.icon}
            <Text tone={active ? "white" : "slate"} weight="500" numberOfLines={1} style={{ fontSize: 14 }}>{o.label}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

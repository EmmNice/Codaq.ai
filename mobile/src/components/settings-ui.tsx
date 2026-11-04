import { router } from "expo-router";
import { ChevronLeft } from "lucide-react-native";
import type { ReactNode } from "react";
import { KeyboardAvoidingView, Pressable, ScrollView, View } from "react-native";
import { radius, useTheme } from "@/lib/theme";
import { useDeviceLayout } from "@/lib/device";
import { AppHeader } from "./sidebar";
import { Text } from "./ui";

/** Settings building blocks, ported from apps/web/src/app/(app)/settings/page.tsx (Panel, Row). */
export function Panel({ title, description, children, footer, danger }: { title: string; description?: ReactNode; children?: ReactNode; footer?: ReactNode; danger?: boolean }) {
  const t = useTheme();
  return (
    <View style={{ overflow: "hidden", borderRadius: radius["2xl"], borderWidth: 1, borderColor: danger ? `${t.danger}66` : t.line, backgroundColor: t.charcoal }}>
      <View style={{ padding: 20 }}>
        <Text weight="600" tone={danger ? "danger" : "white"} style={{ fontSize: 16 }}>{title}</Text>
        {description ? typeof description === "string" ? <Text tone="slate" style={{ marginTop: 4, fontSize: 14, lineHeight: 20 }}>{description}</Text> : <View style={{ marginTop: 4 }}>{description}</View> : null}
        {children ? <View style={{ marginTop: 20, gap: 16 }}>{children}</View> : null}
      </View>
      {footer ? <View style={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "flex-end", alignItems: "center", gap: 12, borderTopWidth: 1, borderTopColor: t.lineSoft, backgroundColor: t.fill, paddingHorizontal: 20, paddingVertical: 12 }}>{footer}</View> : null}
    </View>
  );
}

export function Row({ label, children, last }: { label: string; children: ReactNode; last?: boolean }) {
  const t = useTheme();
  return (
    <View style={{ gap: 4, paddingVertical: 12, borderBottomWidth: last ? 0 : 1, borderBottomColor: t.lineSoft }}>
      <Text tone="slate" style={{ fontSize: 14 }}>{label}</Text>
      {typeof children === "string" ? <Text tone="white" style={{ fontSize: 14 }}>{children}</Text> : children}
    </View>
  );
}

/** One settings page: "‹ Settings", title + description, then panels. */
export function SettingsPage({ title, description, children }: { title: string; description: string; children: ReactNode }) {
  const t = useTheme();
  const d = useDeviceLayout();
  return (
    <View style={{ flex: 1, backgroundColor: t.obsidian }}>
      <AppHeader />
      {/* Edge-to-edge (Android 15+) no longer resizes the window for the keyboard: make room
          ourselves so the field being typed in stays visible above it. */}
      <KeyboardAvoidingView style={{ flex: 1 }} behavior="padding">
      <ScrollView contentContainerStyle={{ paddingHorizontal: d.gutter, paddingTop: 24, paddingBottom: 64, width: "100%", maxWidth: d.contentWidth, alignSelf: "center" }} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag" automaticallyAdjustKeyboardInsets>
        <Pressable accessibilityRole="button" onPress={() => (router.canGoBack() ? router.back() : router.replace("/settings"))} style={{ flexDirection: "row", alignItems: "center", gap: 4, marginBottom: 16 }}>
          <ChevronLeft size={16} color={t.slate} />
          <Text tone="slate" style={{ fontSize: 14 }}>Settings</Text>
        </Pressable>
        <View style={{ marginBottom: 24, borderBottomWidth: 1, borderBottomColor: t.lineSoft, paddingBottom: 20 }}>
          <Text tone="white" weight="600" accessibilityRole="header" style={{ fontSize: 20 }}>{title}</Text>
          <Text tone="slate" style={{ marginTop: 4, fontSize: 14 }}>{description}</Text>
        </View>
        <View style={{ gap: 24 }}>{children}</View>
      </ScrollView>
      </KeyboardAvoidingView>
    </View>
  );
}

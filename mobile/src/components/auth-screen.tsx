import type { ReactNode } from "react";
import { KeyboardAvoidingView, Platform, ScrollView, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useTheme } from "@/lib/theme";
import { Text, Title } from "./ui";

export function AuthScreen({ title, subtitle, children, brand }: { title: string; subtitle?: string; children: ReactNode; brand?: boolean }) {
  const t = useTheme();
  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: t.bg }} edges={brand ? ["top", "bottom"] : ["bottom"]}>
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === "ios" ? "padding" : undefined}>
        <ScrollView contentContainerStyle={{ flexGrow: 1, justifyContent: "center", padding: 24, gap: 24 }} keyboardShouldPersistTaps="handled">
          {brand ? (
            <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
              <View style={{ width: 36, height: 36, borderRadius: 10, backgroundColor: t.pink, alignItems: "center", justifyContent: "center" }}>
                <Text style={{ color: t.onPink, fontWeight: "800", fontSize: 20 }}>C</Text>
              </View>
              <Text style={{ fontSize: 22, fontWeight: "800", letterSpacing: -0.3 }}>codaq</Text>
            </View>
          ) : null}
          <View style={{ gap: 6 }}>
            <Title>{title}</Title>
            {subtitle ? <Text tone="muted">{subtitle}</Text> : null}
          </View>
          <View style={{ gap: 14 }}>{children}</View>
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

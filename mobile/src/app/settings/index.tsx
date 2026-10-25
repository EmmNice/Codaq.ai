import { router } from "expo-router";
import { ChevronRight } from "lucide-react-native";
import { Pressable, ScrollView, View } from "react-native";
import { AppHeader } from "@/components/sidebar";
import { RestrictionNotice } from "@/components/restriction-notice";
import { Text } from "@/components/ui";
import { useDeviceLayout } from "@/lib/device";
import { SECTIONS } from "@/lib/settings-sections";
import { radius, useTheme } from "@/lib/theme";

/** The web's Settings index (phone layout): grouped sections, each opening its own page. */
export default function Settings() {
  const t = useTheme();
  const d = useDeviceLayout();
  return (
    <View style={{ flex: 1, backgroundColor: t.obsidian }}>
      <AppHeader />
      <ScrollView contentContainerStyle={{ paddingHorizontal: d.gutter, paddingTop: 32, paddingBottom: 64, width: "100%", maxWidth: d.contentWidth, alignSelf: "center" }}>
        <Text tone="white" weight="700" accessibilityRole="header" style={{ fontSize: 24 }}>Settings</Text>
        <Text tone="slate" style={{ marginTop: 4, fontSize: 14 }}>Manage your account, security and how Codaq works for you.</Text>
        <RestrictionNotice />
        {SECTIONS.map((s) => (
          <View key={s.title} style={{ marginTop: 28 }}>
            <Text tone="slate" weight="600" style={{ fontSize: 12, letterSpacing: 1.2, textTransform: "uppercase", paddingHorizontal: 12, marginBottom: 8 }}>{s.title}</Text>
            <View style={{ overflow: "hidden", borderRadius: radius["2xl"], borderWidth: 1, borderColor: t.line, backgroundColor: t.charcoal }}>
              {s.items.map((item, i) => (
                <Pressable
                  key={item.id}
                  accessibilityRole="button"
                  onPress={() => router.push(`/settings/${item.id}`)}
                  style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 16, paddingVertical: 14, borderTopWidth: i ? 1 : 0, borderTopColor: t.lineSoft, backgroundColor: pressed ? t.fill : "transparent" })}
                >
                  <item.icon size={18} strokeWidth={1.75} color={t.slate} />
                  <View style={{ flex: 1, minWidth: 0 }}>
                    <Text tone="white" style={{ fontSize: 15 }}>{item.label}</Text>
                    <Text tone="slate" numberOfLines={1} style={{ fontSize: 12 }}>{item.description}</Text>
                  </View>
                  <ChevronRight size={16} color={t.slate} />
                </Pressable>
              ))}
            </View>
          </View>
        ))}
      </ScrollView>
    </View>
  );
}

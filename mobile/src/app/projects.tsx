import { router } from "expo-router";
import { Globe, Search, Trash2, Users } from "lucide-react-native";
import { useMemo, useState } from "react";
import { Alert as RNAlert, FlatList, Pressable, RefreshControl, TextInput, View } from "react-native";
import { AppHeader } from "@/components/sidebar";
import { Text } from "@/components/ui";
import { projectsApi, type Project } from "@/lib/api";
import { useDeviceLayout } from "@/lib/device";
import { userMessage } from "@/lib/errors";
import { useSession } from "@/lib/session";
import { fonts, radius, useTheme } from "@/lib/theme";
import { timeAgo } from "@/lib/time";

/** Port of apps/web/src/app/(app)/projects/page.tsx (Library). */
export default function Library() {
  const t = useTheme();
  const d = useDeviceLayout();
  const { projects, refreshProjects } = useSession();
  const [query, setQuery] = useState("");
  const [refreshing, setRefreshing] = useState(false);
  const list = useMemo(() => {
    const q = query.trim().toLowerCase();
    return q ? projects.filter((p) => p.name.toLowerCase().includes(q) || (p.description ?? "").toLowerCase().includes(q)) : projects;
  }, [projects, query]);

  const remove = (p: Project) =>
    RNAlert.alert(`Delete "${p.name}"?`, "This deletes the project, its history and its published app. It can't be undone.", [
      { text: "Cancel", style: "cancel" },
      { text: "Delete", style: "destructive", onPress: () => void projectsApi.remove(p.projectId).then(refreshProjects, (e: unknown) => RNAlert.alert("Couldn't delete", userMessage(e))) },
    ]);

  return (
    <View style={{ flex: 1, backgroundColor: t.obsidian }}>
      <AppHeader />
      <FlatList
        data={list}
        keyExtractor={(p) => p.projectId}
        contentContainerStyle={{ paddingHorizontal: d.gutter, paddingTop: 32, paddingBottom: 64, width: "100%", maxWidth: d.contentWidth, alignSelf: "center" }}
        refreshControl={
          <RefreshControl
            tintColor={t.pink}
            colors={[t.pink]}
            refreshing={refreshing}
            onRefresh={async () => {
              setRefreshing(true);
              await refreshProjects().catch(() => undefined);
              setRefreshing(false);
            }}
          />
        }
        ListHeaderComponent={
          <View style={{ marginBottom: 24 }}>
            <Text tone="white" weight="700" accessibilityRole="header" style={{ fontSize: 24 }}>Library</Text>
            <Text tone="slate" style={{ marginTop: 4, fontSize: 14 }}>All your projects.</Text>
            <View style={{ marginTop: 24, justifyContent: "center" }}>
              <View pointerEvents="none" style={{ position: "absolute", left: 12, zIndex: 1 }}>
                <Search size={16} color={t.slate} />
              </View>
              <TextInput
                value={query}
                onChangeText={setQuery}
                placeholder="Search projects"
                placeholderTextColor={t.slate}
                selectionColor={t.pink}
                accessibilityLabel="Search projects"
                style={{ borderRadius: radius.xl, borderWidth: 1, borderColor: t.line, backgroundColor: t.charcoal, paddingVertical: 9, paddingLeft: 36, paddingRight: 12, color: t.white, fontFamily: fonts.regular, fontSize: 14 }}
              />
            </View>
          </View>
        }
        ListEmptyComponent={
          <View style={{ borderRadius: radius["2xl"], borderWidth: 1, borderColor: t.lineSoft, padding: 32 }}>
            <Text tone="slate" style={{ textAlign: "center", fontSize: 14 }}>No projects found.</Text>
          </View>
        }
        ItemSeparatorComponent={() => <View style={{ height: 1, backgroundColor: t.lineSoft }} />}
        renderItem={({ item: p, index }) => (
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              backgroundColor: t.charcoal,
              borderColor: t.lineSoft,
              borderLeftWidth: 1,
              borderRightWidth: 1,
              borderTopWidth: index === 0 ? 1 : 0,
              borderBottomWidth: index === list.length - 1 ? 1 : 0,
              borderTopLeftRadius: index === 0 ? radius["2xl"] : 0,
              borderTopRightRadius: index === 0 ? radius["2xl"] : 0,
              borderBottomLeftRadius: index === list.length - 1 ? radius["2xl"] : 0,
              borderBottomRightRadius: index === list.length - 1 ? radius["2xl"] : 0,
            }}
          >
            <Pressable accessibilityRole="button" onPress={() => router.push({ pathname: "/project/[id]", params: { id: p.projectId } })} style={{ flex: 1, flexDirection: "row", alignItems: "center", gap: 12, paddingLeft: 20, paddingVertical: 16 }}>
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text tone="white" weight="500" numberOfLines={1} style={{ fontSize: 16 }}>{p.name}</Text>
                <Text tone="slate" numberOfLines={1} style={{ fontSize: 12 }}>{p.description ?? `${p.fileCount} files`}</Text>
              </View>
              {p.role === "editor" ? (
                <View style={{ flexDirection: "row", alignItems: "center", gap: 4, borderRadius: radius.full, backgroundColor: t.fill, paddingHorizontal: 8, paddingVertical: 2 }}>
                  <Users size={12} color={t.slate2} />
                  <Text style={{ fontSize: 11 }}>Shared</Text>
                </View>
              ) : null}
              {p.publishedUrl ? <Globe size={16} color={t.success} accessibilityLabel="Published" /> : null}
              <Text tone="slate" style={{ fontSize: 12 }}>v{p.version}</Text>
              <Text tone="slate" style={{ fontSize: 12 }}>{timeAgo(p.updatedAt)}</Text>
            </Pressable>
            {p.role !== "editor" ? (
              <Pressable accessibilityRole="button" accessibilityLabel={`Delete ${p.name}`} onPress={() => remove(p)} style={{ padding: 14 }}>
                <Trash2 size={16} color={t.slate} />
              </Pressable>
            ) : (
              <View style={{ width: 20 }} />
            )}
          </View>
        )}
      />
    </View>
  );
}

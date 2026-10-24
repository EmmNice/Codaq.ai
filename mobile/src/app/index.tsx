import { router } from "expo-router";
import { useState } from "react";
import { Alert as RNAlert, FlatList, Pressable, RefreshControl, StyleSheet, TextInput, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { formatUsd, projectNameFromPrompt } from "@codaq/core";
import { ModelPicker } from "@/components/model-picker";
import { Alert, Button, Center, Text, Title } from "@/components/ui";
import { projectsApi, type Project } from "@/lib/api";
import { useModelChoice } from "@/lib/model-choice";
import { useSession } from "@/lib/session";
import { radius, useTheme } from "@/lib/theme";
import { timeAgo } from "@/lib/time";

const SUGGESTIONS = ["A booking page for appointments", "A sales dashboard with charts", "An online store with a cart", "A habit tracker"];

function ProjectRow({ p, onDelete }: { p: Project; onDelete: (p: Project) => void }) {
  const t = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityHint="Long-press to delete"
      onPress={() => router.push({ pathname: "/project/[id]", params: { id: p.projectId } })}
      onLongPress={() => p.role !== "editor" && onDelete(p)}
      style={({ pressed }) => [styles.row, { backgroundColor: t.card, borderColor: t.line, opacity: pressed ? 0.8 : 1 }]}
    >
      <View style={[styles.thumb, { backgroundColor: t.pinkTint }]}>
        <Text tone="pink" style={{ fontWeight: "700" }}>{p.name.charAt(0).toUpperCase()}</Text>
      </View>
      <View style={{ flex: 1, gap: 2 }}>
        <Text numberOfLines={1} style={{ fontWeight: "600" }}>{p.name}</Text>
        <Text tone="muted" style={{ fontSize: 13 }}>
          {p.publishedUrl ? "Live · " : ""}Edited {timeAgo(p.updatedAt)}
          {p.role === "editor" ? " · Shared" : ""}
        </Text>
      </View>
      <Text tone="muted">›</Text>
    </Pressable>
  );
}

export default function Home() {
  const t = useTheme();
  const { me, projects, error, refresh, refreshProjects } = useSession();
  const [model, setModel] = useModelChoice();
  const [prompt, setPrompt] = useState("");
  const [busy, setBusy] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [startError, setStartError] = useState<string | null>(null);

  if (!me) {
    return (
      <Center>
        <Text tone="muted" style={{ textAlign: "center" }}>{error ?? "Couldn't load your account."}</Text>
        <Button title="Try again" variant="outline" onPress={() => void refresh()} />
      </Center>
    );
  }

  const firstName = (me.firstName || me.name || me.email.split("@")[0] || "").split(" ")[0] ?? "";
  const canSend = prompt.trim().length >= 3 && !busy && me.status === "ACTIVE";

  const start = async () => {
    if (!canSend) return;
    setBusy(true);
    setStartError(null);
    try {
      const text = prompt.trim();
      const { project } = await projectsApi.create(projectNameFromPrompt(text), text.slice(0, 500));
      setPrompt("");
      void refreshProjects();
      router.push({ pathname: "/project/[id]", params: { id: project.projectId, prompt: text } });
    } catch (e) {
      setStartError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const confirmDelete = (p: Project) =>
    RNAlert.alert(`Delete "${p.name}"?`, "This deletes the project, its history and its published app. It can't be undone.", [
      { text: "Cancel", style: "cancel" },
      {
        text: "Delete",
        style: "destructive",
        onPress: () => void projectsApi.remove(p.projectId).then(refreshProjects, (e: Error) => RNAlert.alert("Couldn't delete", e.message)),
      },
    ]);

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: t.bg }} edges={["top"]}>
      <FlatList
        data={projects}
        keyExtractor={(p) => p.projectId}
        contentContainerStyle={{ padding: 16, gap: 10, paddingBottom: 40 }}
        refreshControl={
          <RefreshControl
            tintColor={t.pink}
            refreshing={refreshing}
            onRefresh={async () => {
              setRefreshing(true);
              await Promise.all([refresh(), refreshProjects()]).catch(() => undefined);
              setRefreshing(false);
            }}
          />
        }
        ListHeaderComponent={
          <View style={{ gap: 16, marginBottom: 8 }}>
            <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
              <Title>{firstName ? `Hi ${firstName.charAt(0).toUpperCase()}${firstName.slice(1)}` : "Hi there"}</Title>
              <Pressable accessibilityRole="button" accessibilityLabel="Account" onPress={() => router.push("/account")} style={[styles.balance, { borderColor: t.line }]}>
                <Text testID="home-balance" style={{ fontSize: 13, fontWeight: "600" }}>{formatUsd(me.balanceMicro)}</Text>
              </Pressable>
            </View>
            {error ? <Alert>{error}</Alert> : null}
            {startError ? <Alert>{startError}</Alert> : null}
            <View style={[styles.prompt, { backgroundColor: t.card, borderColor: t.line }]}>
              <TextInput
                value={prompt}
                onChangeText={setPrompt}
                multiline
                maxLength={8000}
                placeholder="What do you want to build?"
                placeholderTextColor={t.muted}
                selectionColor={t.pink}
                style={{ color: t.text, fontSize: 17, minHeight: 72, textAlignVertical: "top" }}
                accessibilityLabel="Describe your app"
                testID="home-prompt"
              />
              <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                <ModelPicker value={model} onChange={setModel} />
                <View style={{ flex: 1 }} />
                <Button testID="home-build" title="Build" busy={busy} disabled={!canSend} onPress={start} style={{ minHeight: 40 }} />
              </View>
            </View>
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
              {SUGGESTIONS.map((s) => (
                <Pressable key={s} accessibilityRole="button" onPress={() => setPrompt(`Build ${s.charAt(0).toLowerCase()}${s.slice(1)}`)} style={[styles.suggestion, { borderColor: t.line }]}>
                  <Text tone="body" style={{ fontSize: 13 }}>{s}</Text>
                </Pressable>
              ))}
            </View>
            {me.plan === "FREE" ? (
              <Text tone="muted" style={{ fontSize: 13 }}>
                Free plan: chat with Codaq to plan your app. The agent that writes the code is on Pay as you go and paid plans.
              </Text>
            ) : null}
            <Text style={{ fontSize: 17, fontWeight: "600", marginTop: 8 }}>Your projects</Text>
          </View>
        }
        ListEmptyComponent={<Text tone="muted">No projects yet. Describe an app above to start.</Text>}
        renderItem={({ item }) => <ProjectRow p={item} onDelete={confirmDelete} />}
      />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  balance: { borderWidth: 1, borderRadius: radius.pill, paddingHorizontal: 12, paddingVertical: 6 },
  prompt: { borderWidth: 1, borderRadius: radius.card, padding: 12, gap: 10 },
  suggestion: { borderWidth: 1, borderRadius: radius.pill, paddingHorizontal: 12, paddingVertical: 7 },
  row: { flexDirection: "row", alignItems: "center", gap: 12, borderWidth: 1, borderRadius: radius.card, padding: 12 },
  thumb: { width: 44, height: 44, borderRadius: 12, alignItems: "center", justifyContent: "center" },
});

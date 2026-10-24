import { Stack, router, useLocalSearchParams } from "expo-router";
import * as WebBrowser from "expo-web-browser";
import { useEffect, useRef, useState } from "react";
import { Alert as RNAlert, Pressable, Share, StyleSheet, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { buildApp, previewDocument } from "@codaq/core/preview";
import { Chat } from "@/components/chat";
import { Preview } from "@/components/preview";
import { Button, Center, Spinner, Text } from "@/components/ui";
import { projectsApi } from "@/lib/api";
import { config } from "@/lib/config";
import { useModelChoice } from "@/lib/model-choice";
import { useMe, useSession } from "@/lib/session";
import { useTheme } from "@/lib/theme";
import { useAgent } from "@/lib/use-agent";

type Pane = "chat" | "preview";

export default function ProjectScreen() {
  const t = useTheme();
  const params = useLocalSearchParams<{ id: string; prompt?: string }>();
  const projectId = params.id;
  const me = useMe();
  const { refreshProjects } = useSession();
  const [model, setModel] = useModelChoice();
  const agent = useAgent(projectId, model);
  const [pane, setPane] = useState<Pane>("chat");
  const [publishing, setPublishing] = useState(false);
  const autostarted = useRef(false);
  const { load, send, setLoadError } = agent;

  // Initial load, then start the first prompt typed on the home screen (once).
  useEffect(() => {
    load()
      .then(() => {
        if (params.prompt && !autostarted.current) {
          autostarted.current = true;
          router.setParams({ prompt: undefined });
          void send(params.prompt);
        }
      })
      .catch((e: Error) => setLoadError(e.message));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- load once per project
  }, [projectId]);

  const publish = async () => {
    setPublishing(true);
    try {
      const build = buildApp(agent.files, "publish");
      const first = build.errors[0];
      if (first) throw new Error(`Fix build errors first: ${first.file}: ${first.message}`);
      const { url } = await projectsApi.publish(projectId, previewDocument(build, { reportErrors: false }));
      agent.setProject((p) => (p ? { ...p, publishedUrl: url } : p));
      void refreshProjects();
      RNAlert.alert("Your app is live", url, [
        { text: "Share", onPress: () => void Share.share({ message: url, url }) },
        { text: "Open", onPress: () => void WebBrowser.openBrowserAsync(url) },
        { text: "Done", style: "cancel" },
      ]);
    } catch (e) {
      RNAlert.alert("Couldn't publish", (e as Error).message);
    } finally {
      setPublishing(false);
    }
  };

  // When the agent finishes building, show the result.
  const wasBusy = useRef(false);
  const lastGeneration = agent.generations[agent.generations.length - 1];
  useEffect(() => {
    const isBusy = Boolean(agent.stream);
    if (wasBusy.current && !isBusy && lastGeneration?.mode === "agent" && lastGeneration.files?.length) setPane("preview");
    wasBusy.current = isBusy;
  }, [agent.stream, lastGeneration]);

  if (agent.loadError) {
    return (
      <Center>
        <Text tone="muted" style={{ textAlign: "center" }}>{agent.loadError}</Text>
        <Button title="Back" variant="outline" onPress={() => router.back()} />
      </Center>
    );
  }
  if (!agent.project) {
    return (
      <Center>
        <Spinner />
      </Center>
    );
  }

  const busy = Boolean(agent.stream);
  const hasFiles = Object.keys(agent.files).length > 0;
  const fix = (problems: string[]) => {
    setPane("chat");
    void send("Fix these problems so the app runs. Find the root cause and don't change unrelated code.", { fixError: problems.slice(0, 8).join("\n") });
  };

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: t.bg }} edges={["bottom"]}>
      <Stack.Screen
        options={{
          title: agent.project.name,
          headerRight: () =>
            hasFiles ? (
              <View style={{ flexDirection: "row", gap: 16, alignItems: "center" }}>
                {agent.project?.publishedUrl ? (
                  <Pressable accessibilityRole="link" hitSlop={8} onPress={() => void WebBrowser.openBrowserAsync(agent.project!.publishedUrl!)}>
                    <Text tone="body" style={{ fontWeight: "600" }}>Open</Text>
                  </Pressable>
                ) : null}
                <Pressable accessibilityRole="button" hitSlop={8} disabled={busy || publishing} onPress={publish} style={{ opacity: busy || publishing ? 0.4 : 1 }}>
                  <Text tone="pink" style={{ fontWeight: "700" }}>{publishing ? "Publishing…" : agent.project?.publishedUrl ? "Update" : "Publish"}</Text>
                </Pressable>
              </View>
            ) : null,
        }}
      />
      {/* Markers for the device tests in mobile/devicefarm (invisible). */}
      <View
        testID={busy ? "task-busy" : "task-idle"}
        accessible
        accessibilityLabel={`${busy ? "task-busy" : "task-idle"} turns-${agent.generations.length}`}
        style={{ height: 1 }}
      />
      {config.diagnostics ? (
        <Pressable testID="diag-drop" accessibilityLabel="diag-drop" onPress={agent.simulateDrop} style={{ alignSelf: "flex-end", paddingHorizontal: 12 }}>
          <Text tone="muted" style={{ fontSize: 12 }}>Simulate connection loss</Text>
        </Pressable>
      ) : null}
      <View style={[styles.tabs, { backgroundColor: t.card, borderColor: t.line }]} accessibilityRole="tablist">
        {(["chat", "preview"] as const).map((p) => (
          <Pressable
            key={p}
            accessibilityRole="tab"
            accessibilityState={{ selected: pane === p }}
            onPress={() => setPane(p)}
            style={[styles.tab, pane === p && { backgroundColor: t.card2 }]}
          >
            <Text tone={pane === p ? "text" : "muted"} style={{ fontWeight: "600", fontSize: 14 }}>
              {p === "chat" ? "Chat" : busy && agent.stream?.mode === "agent" ? "Preview •" : "Preview"}
            </Text>
          </Pressable>
        ))}
      </View>
      <View style={{ flex: 1, display: pane === "chat" ? "flex" : "none" }}>
        <Chat
          generations={agent.generations}
          stream={agent.stream}
          steers={agent.steers}
          notice={agent.notice}
          permission={agent.permission}
          question={agent.question}
          secret={agent.secret}
          onSecret={agent.answerSecret}
          canBuild={me.limits?.agent ?? me.plan !== "FREE"}
          disabled={me.status !== "ACTIVE"}
          model={model}
          onModelChange={setModel}
          onSend={(p) => void send(p)}
          onSteer={agent.steer}
          onStop={agent.stop}
          onDecide={agent.decide}
        />
      </View>
      {/* Mounted only when visible: a WebView per rebuild is expensive while hidden. */}
      {pane === "preview" ? (
        <View style={{ flex: 1 }}>
          <Preview files={agent.files} streaming={busy} onProblems={agent.onPreviewProblems} onFix={fix} />
        </View>
      ) : null}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  tabs: { flexDirection: "row", margin: 12, marginBottom: 0, borderWidth: 1, borderRadius: 12, padding: 3 },
  tab: { flex: 1, alignItems: "center", paddingVertical: 8, borderRadius: 9 },
});

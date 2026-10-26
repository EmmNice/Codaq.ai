import { router } from "expo-router";
import { ArrowUp, CalendarDays, ChevronRight, GitPullRequest, LayoutDashboard, ShieldCheck, ShoppingBag, Table2, Zap } from "lucide-react-native";
import { useState } from "react";
import { ActivityIndicator, KeyboardAvoidingView, Pressable, RefreshControl, ScrollView, TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import Svg, { Defs, LinearGradient, Rect, Stop } from "react-native-svg";
import { projectNameFromPrompt } from "@codaq/core";
import { ModelPicker } from "@/components/model-picker";
import { RepoPicker } from "@/components/repo-picker";
import { VoiceButton } from "@/components/voice-button";
import { AppHeader } from "@/components/sidebar";
import { Alert, Button, Center, Text } from "@/components/ui";
import { projectsApi, type Project } from "@/lib/api";
import { useDeviceLayout } from "@/lib/device";
import { userMessage } from "@/lib/errors";
import { useAutonomy, useModelChoice } from "@/lib/prefs";
import { useSession } from "@/lib/session";
import { fonts, radius, useTheme } from "@/lib/theme";
import { timeAgo } from "@/lib/time";

/** Port of apps/web/src/app/(app)/home/page.tsx. */
const SUGGESTIONS = [
  { icon: LayoutDashboard, text: "Build a sales dashboard with charts and filters" },
  { icon: CalendarDays, text: "Create a booking page for appointments" },
  { icon: ShoppingBag, text: "Make an online store with a cart and checkout" },
  { icon: Table2, text: "Turn my spreadsheet into a simple internal tool" },
];

/** Two overlapping tiles that stand in for project thumbnails (same gradients as the web). */
function Tile({ from, to, style }: { from: string; to: string; style: object }) {
  return (
    <View style={[{ position: "absolute", width: "52%", height: 160, borderRadius: radius.xl, overflow: "hidden", shadowColor: "#000", shadowOpacity: 0.25, shadowRadius: 12, elevation: 6 }, style]}>
      <Svg width="100%" height="100%">
        <Defs>
          <LinearGradient id={`g${from}`} x1="0" y1="0" x2="1" y2="1">
            <Stop offset="0" stopColor={from} />
            <Stop offset="1" stopColor={to} />
          </LinearGradient>
        </Defs>
        <Rect width="100%" height="100%" fill={`url(#g${from})`} />
      </Svg>
    </View>
  );
}

function JumpBackIn({ project }: { project: Project }) {
  const t = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`Jump back in: ${project.name}`}
      onPress={() => router.push({ pathname: "/project/[id]", params: { id: project.projectId } })}
      style={({ pressed }) => ({ overflow: "hidden", borderRadius: radius["2xl"], borderWidth: 1, borderColor: pressed ? `${t.slate}80` : t.line, backgroundColor: t.charcoal })}
    >
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 20, paddingTop: 16 }}>
        <Text tone="white" style={{ fontSize: 15 }}>Jump back in</Text>
        <ChevronRight size={20} color={t.slate} />
      </View>
      <View style={{ marginTop: 12, height: 144, overflow: "hidden" }}>
        <Tile from="#e6dcff" to="#c9b8ff" style={{ top: 24, left: "8%", transform: [{ rotate: "-3deg" }] }} />
        <Tile from="#fff1e6" to="#ffd9c2" style={{ top: 12, right: "6%", transform: [{ rotate: "2deg" }] }} />
        <Svg style={{ position: "absolute", left: 0, right: 0, bottom: 0, height: 90 }} width="100%" height={90}>
          <Defs>
            <LinearGradient id="fade" x1="0" y1="0" x2="0" y2="1">
              <Stop offset="0" stopColor={t.charcoal} stopOpacity="0" />
              <Stop offset="0.5" stopColor={t.charcoal} stopOpacity="0.8" />
              <Stop offset="1" stopColor={t.charcoal} stopOpacity="1" />
            </LinearGradient>
          </Defs>
          <Rect width="100%" height="100%" fill="url(#fade)" />
        </Svg>
        <View style={{ position: "absolute", left: 20, right: 20, bottom: 12 }}>
          <Text tone="white" weight="500" numberOfLines={1} style={{ fontSize: 14 }}>{project.name}</Text>
          <Text tone="slate" style={{ fontSize: 12 }}>Edited {timeAgo(project.updatedAt)}</Text>
        </View>
      </View>
    </Pressable>
  );
}

export default function Home() {
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const d = useDeviceLayout();
  const { me, projects, error, refresh, refreshProjects, workspace, workspaceId } = useSession();
  const [model, setModel] = useModelChoice();
  const [prompt, setPrompt] = useState("");
  const [busy, setBusy] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [startError, setStartError] = useState<string | null>(null);
  const [repoPicker, setRepoPicker] = useState(false);
  const [autonomy, setAutonomy] = useAutonomy();

  if (!me) {
    return (
      <Center>
        <Text tone="slate" style={{ textAlign: "center" }}>{error ?? "Couldn't load your account."}</Text>
        <Button title="Try again" variant="outline" onPress={() => void refresh()} />
      </Center>
    );
  }

  const firstName = (me.firstName || me.name || me.email.split("@")[0] || "").split(" ")[0] ?? "";
  const greetingName = firstName ? firstName.charAt(0).toUpperCase() + firstName.slice(1) : "";
  const canSend = prompt.trim().length >= 3 && !busy && me.status === "ACTIVE";

  const start = async () => {
    if (!canSend) return;
    setBusy(true);
    setStartError(null);
    try {
      const text = prompt.trim();
      const { project } = await projectsApi.create(projectNameFromPrompt(text), text.slice(0, 500), workspace?.role === "owner" ? workspaceId : undefined);
      setPrompt("");
      void refreshProjects();
      router.push({ pathname: "/project/[id]", params: { id: project.projectId, prompt: text, name: project.name } });
    } catch (e) {
      setStartError(userMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <View style={{ flex: 1, backgroundColor: t.obsidian }}>
      <AppHeader />
      <KeyboardAvoidingView style={{ flex: 1 }} behavior="padding">
        <ScrollView
          style={{ flex: 1 }}
          contentContainerStyle={{ paddingHorizontal: d.gutter, paddingTop: d.large ? 64 : d.small ? 28 : 40, paddingBottom: 16, gap: 12, width: "100%", maxWidth: d.contentWidth, alignSelf: "center" }}
          keyboardShouldPersistTaps="handled"
          refreshControl={
            <RefreshControl
              tintColor={t.pink}
              colors={[t.pink]}
              refreshing={refreshing}
              onRefresh={async () => {
                setRefreshing(true);
                await Promise.all([refresh(), refreshProjects()]).catch(() => undefined);
                setRefreshing(false);
              }}
            />
          }
        >
          <Text tone="white" weight="600" accessibilityRole="header" style={{ fontSize: d.small ? 26 : 32, lineHeight: d.small ? 32 : 38, letterSpacing: -0.8, marginBottom: 20 }}>
            {greetingName ? `${greetingName}, what` : "What"} are we working on today?
          </Text>
          {me.status !== "ACTIVE" ? <Alert>Your account is paused. Contact support for help.</Alert> : null}
          {me.balanceMicro < 100_000 && me.status === "ACTIVE" ? <Alert kind="info">You&apos;re out of credit.</Alert> : null}
          {error ? <Alert>{error}</Alert> : null}
          {startError ? <Alert>{startError}</Alert> : null}
          {projects[0] ? <JumpBackIn project={projects[0]} /> : null}
          {SUGGESTIONS.map(({ icon: Icon, text }) => (
            <Pressable
              key={text}
              accessibilityRole="button"
              onPress={() => setPrompt(text)}
              style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", gap: 12, borderRadius: radius.xl, borderWidth: 1, borderColor: pressed ? `${t.slate}80` : t.line, backgroundColor: t.charcoal, paddingHorizontal: 16, paddingVertical: 14 })}
            >
              <Icon size={18} strokeWidth={1.75} color={t.slate} />
              <Text style={{ fontSize: 15, flex: 1 }}>{text}</Text>
            </Pressable>
          ))}
        </ScrollView>
        {/* Composer: sticky at the bottom like the web's. */}
        <View style={{ paddingHorizontal: d.gutter, paddingBottom: 16 + insets.bottom, paddingTop: 4, width: "100%", maxWidth: d.contentWidth, alignSelf: "center" }}>
          <View style={{ borderRadius: radius["2xl"], borderWidth: 1, borderColor: t.line, backgroundColor: t.charcoal, padding: 12, shadowColor: "#000", shadowOpacity: 0.3, shadowRadius: 20, elevation: 8 }}>
            <TextInput
              testID="home-prompt"
              value={prompt}
              onChangeText={setPrompt}
              multiline
              maxLength={8000}
              placeholder="Start chatting or describe an app…"
              placeholderTextColor={t.slate}
              selectionColor={t.pink}
              accessibilityLabel="Describe what you want to build"
              style={{ minHeight: 48, maxHeight: 140, paddingHorizontal: 8, paddingVertical: 4, color: t.white, fontFamily: fonts.regular, fontSize: 16, textAlignVertical: "top" }}
            />
            <View style={{ marginTop: 8, flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
                <VoiceButton onText={(t) => setPrompt((v) => (v.trim() ? `${v.trim()} ${t}` : t))} />
                <Pressable testID="pick-repo" accessibilityRole="button" accessibilityLabel="Work on a GitHub or GitLab repository" onPress={() => setRepoPicker(true)} hitSlop={6} style={{ flexDirection: "row", alignItems: "center", gap: 6, padding: 8 }}>
                  <GitPullRequest size={18} color={t.slate2} />
                  <Text tone="slate2" style={{ fontSize: 12 }}>Repository</Text>
                </Pressable>
                <Pressable
                  testID="home-autonomy"
                  accessibilityRole="switch"
                  accessibilityState={{ checked: autonomy === "auto" }}
                  accessibilityHint={autonomy === "auto" ? "Codaq does sensitive steps without asking. Tap to make it ask first." : "Codaq asks before sensitive steps. Tap to let it work without asking."}
                  onPress={() => setAutonomy(autonomy === "auto" ? "ask" : "auto")}
                  hitSlop={6}
                  style={{ flexDirection: "row", alignItems: "center", gap: 4, borderRadius: radius.full, paddingHorizontal: 10, paddingVertical: 5, backgroundColor: autonomy === "auto" ? `${t.pink}33` : t.fill, borderWidth: autonomy === "auto" ? 1 : 0, borderColor: `${t.pink}66` }}
                >
                  {autonomy === "auto" ? <Zap size={14} color={t.white} /> : <ShieldCheck size={14} color={t.slate2} />}
                  <Text tone={autonomy === "auto" ? "white" : "slate2"} style={{ fontSize: 12 }}>{autonomy === "auto" ? "Autonomous" : "Ask first"}</Text>
                </Pressable>
              </View>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                <ModelPicker value={model} onChange={setModel} />
                <Pressable
                  testID="home-build"
                  accessibilityRole="button"
                  accessibilityLabel="Start"
                  disabled={!canSend}
                  onPress={() => void start()}
                  style={{ width: 36, height: 36, borderRadius: 18, alignItems: "center", justifyContent: "center", backgroundColor: canSend ? t.pink : t.fill }}
                >
                  {busy ? <ActivityIndicator size="small" color="#fff" /> : <ArrowUp size={16} color={canSend ? "#fff" : t.slate} />}
                </Pressable>
              </View>
            </View>
          </View>
        </View>
      </KeyboardAvoidingView>
      <RepoPicker
        open={repoPicker}
        onClose={() => setRepoPicker(false)}
        onLinked={async (id) => {
          void refreshProjects();
          router.push({ pathname: "/project/[id]", params: { id } });
        }}
      />
    </View>
  );
}

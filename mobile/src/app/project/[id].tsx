import { can, listSpecs, ROLE_LABELS } from "@codaq/core";
import { Stack, router, useLocalSearchParams } from "expo-router";
import { CloudSheet } from "@/components/cloud-sheet";
import * as WebBrowser from "expo-web-browser";
import { ArrowLeft, Check, Cloud, Code2, Eye, FileCode2, GitPullRequest, Globe, MessageSquare, Rocket, Stethoscope, UploadCloud } from "lucide-react-native";
import { ProjectCheck } from "@/components/project-check";
import { useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, Pressable, ScrollView, Share, View } from "react-native";
import { SafeAreaView, useSafeAreaInsets } from "react-native-safe-area-context";
import { buildApp, previewDocument } from "@codaq/core/preview";
import { Chat } from "@/components/chat";
import { RepoPicker } from "@/components/repo-picker";
import { validChoice } from "@/components/model-picker";
import { useByokKeys } from "@/lib/byok";
import { OfflineBanner } from "@/components/offline-banner";
import { GitHostIcon } from "@/components/git-icons";
import { Preview } from "@/components/preview";
import { Button, Center, Spinner, Text } from "@/components/ui";
import { projectsApi, type Project } from "@/lib/api";
import { importApi } from "@/lib/integrations";
import { config } from "@/lib/config";
import { useAppConfig } from "@/lib/app-config";
import { useDeviceLayout } from "@/lib/device";
import { userMessage } from "@/lib/errors";
import { useAutonomy, useAutonomyChosen, useAutoPreview, useModelChoice, usePlanDefault, useSendBehavior } from "@/lib/prefs";
import { useMe, useSession } from "@/lib/session";
import { radius, useTheme } from "@/lib/theme";
import { useAgent } from "@/lib/use-agent";
import { chooseAutonomy, showDialog } from "@/components/dialog";

/**
 * Port of apps/web/src/app/(app)/workspace/page.tsx. Phones: Chat / Preview / Code tabs at the
 * bottom (web phone layout). Wide windows (tablet, open foldable, landscape ≥ 900dp): chat on the
 * left and preview or code on the right, like the web's desktop workspace.
 */
type Pane = "chat" | "preview" | "code";
const TABS: { id: Pane; label: string; icon: typeof Eye }[] = [
  { id: "chat", label: "Chat", icon: MessageSquare },
  { id: "preview", label: "Preview", icon: Eye },
  { id: "code", label: "Code", icon: Code2 },
];

function CodePane({ files, active, onOpen }: { files: Record<string, string>; active: string | null; onOpen: (f: string | null) => void }) {
  const t = useTheme();
  const paths = useMemo(() => Object.keys(files).sort(), [files]);
  if (!paths.length)
    return (
      <Center>
        <Text tone="slate" style={{ fontSize: 14 }}>No files yet.</Text>
      </Center>
    );
  if (active && active in files)
    return (
      <View style={{ flex: 1, backgroundColor: t.obsidian }}>
        <Pressable accessibilityRole="button" onPress={() => onOpen(null)} style={{ flexDirection: "row", alignItems: "center", gap: 8, borderBottomWidth: 1, borderBottomColor: t.lineSoft, paddingHorizontal: 12, paddingVertical: 10 }}>
          <ArrowLeft size={14} color={t.slate2} />
          <Text mono numberOfLines={1} style={{ flex: 1, fontSize: 12 }}>{active}</Text>
        </Pressable>
        <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: 12 }}>
          <ScrollView horizontal>
            <Text mono selectable style={{ fontSize: 12, lineHeight: 18 }}>{files[active]}</Text>
          </ScrollView>
        </ScrollView>
        <Text tone="slate" style={{ borderTopWidth: 1, borderTopColor: t.lineSoft, padding: 10, fontSize: 12, textAlign: "center" }}>Read-only here. Ask Codaq for changes, or edit on the web.</Text>
      </View>
    );
  return (
    <ScrollView style={{ flex: 1, backgroundColor: t.obsidian }} contentContainerStyle={{ paddingVertical: 6 }}>
      {paths.map((p) => (
        <Pressable key={p} accessibilityRole="button" onPress={() => onOpen(p)} style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 14, paddingVertical: 10, backgroundColor: pressed ? t.fill : "transparent" })}>
          <FileCode2 size={14} color={t.slate} />
          <Text mono numberOfLines={1} style={{ fontSize: 13 }}>{p}</Text>
        </Pressable>
      ))}
    </ScrollView>
  );
}

export default function ProjectScreen() {
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const params = useLocalSearchParams<{ id: string; prompt?: string; name?: string }>();
  const projectId = params.id;
  const me = useMe();
  const { refreshProjects } = useSession();
  const [model, setModel] = useModelChoice();
  const [autonomy, setAutonomy] = useAutonomy();
  // Ask first / Autonomous and Plan mode are paid features (the server enforces it too).
  const paid = me.plan !== "FREE";
  const autonomyChosen = useAutonomyChosen();
  const [planDefault] = usePlanDefault();
  const [sendBehavior] = useSendBehavior();
  const [autoPreview] = useAutoPreview();
  const [checkOpen, setCheckOpen] = useState(false);
  const [cloudOpen, setCloudOpen] = useState(false);
  const byokKeys = useByokKeys(me.plan !== "FREE");
  const agent = useAgent(projectId, validChoice(me, model, byokKeys), autonomy);
  const [pane, setPane] = useState<Pane>("chat");
  const { wide, width } = useDeviceLayout();
  const appCfg = useAppConfig();
  const [openFile, setOpenFile] = useState<string | null>(null);
  const specs = useMemo(() => listSpecs(agent.files), [agent.files]);
  const [publishing, setPublishing] = useState(false);
  const [repoPicker, setRepoPicker] = useState(false);
  const [pushing, setPushing] = useState(false);
  const autostarted = useRef(false);
  const { load, send: sendNow, setLoadError } = agent;
  // A paid user's first message asks once how Codaq should work (saved; Settings changes it).
  const send: typeof sendNow = async (prompt, opts = {}) => {
    if (paid && !autonomyChosen && !opts.fixError && !opts.securityFix && !opts.auto) {
      const pick = await chooseAutonomy();
      setAutonomy(pick);
      return sendNow(prompt, { ...opts, autonomy: pick });
    }
    return sendNow(prompt, opts);
  };

  // Initial load, then start the first prompt typed on the home screen (once).
  useEffect(() => {
    load()
      .then(() => {
        if (params.prompt && !autostarted.current) {
          autostarted.current = true;
          router.setParams({ prompt: undefined });
          void send(params.prompt, paid && planDefault ? { plan: true } : {});
        }
      })
      .catch((e: unknown) => setLoadError(userMessage(e)));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- load once per project
  }, [projectId]);

  // Like the web: on tablets (chat beside the preview) the preview comes forward as soon as a task
  // starts; on phones the chat stays up while Codaq works and Preview opens when the build lands.
  const wasBusy = useRef(false);
  const lastGeneration = agent.generations[agent.generations.length - 1];
  useEffect(() => {
    const isBusy = Boolean(agent.stream);
    if (autoPreview && !wasBusy.current && isBusy && wide) setPane("preview");
    if (autoPreview && wasBusy.current && !isBusy && lastGeneration?.mode === "agent" && lastGeneration.files?.length) setPane("preview");
    wasBusy.current = isBusy;
  }, [agent.stream, lastGeneration, wide, autoPreview]);

  const publish = async () => {
    // Staff can switch publishing off from the console (maintenance); say why instead of failing.
    if (!appCfg.features.publish) return showDialog("Publishing is paused", appCfg.maintenanceMessage);
    setPublishing(true);
    try {
      const build = buildApp(agent.files, "publish");
      const first = build.errors[0];
      if (first) throw new Error(`Fix build errors first: ${first.file}: ${first.message}`);
      const { url } = await projectsApi.publish(projectId, previewDocument(build, { reportErrors: false }));
      agent.setProject((p) => (p ? { ...p, publishedUrl: url } : p));
      void refreshProjects();
      showDialog("Your app is live", url, [
        { text: "Share", onPress: () => void Share.share({ message: url, url }) },
        { text: "Open", onPress: () => void WebBrowser.openBrowserAsync(url) },
        { text: "Done", style: "cancel" },
      ]);
    } catch (e) {
      showDialog("Couldn't publish", userMessage(e));
    } finally {
      setPublishing(false);
    }
  };

  const push = async () => {
    setPushing(true);
    agent.setNotice(null);
    try {
      const r = await importApi.push(projectId);
      const kind = r.host === "gitlab" ? "merge" : "pull";
      const n = r.changed + r.removed;
      agent.setNotice({ kind: "info", text: n ? `Pushed ${n} file${n === 1 ? "" : "s"} to ${r.branch}. ${r.createdPullRequest ? "Opened" : "Updated"} the ${kind} request: ${r.pullRequestUrl}` : `Nothing new to push. The ${kind} request: ${r.pullRequestUrl}` });
      await agent.load();
    } catch (e) {
      agent.setNotice({ kind: "error", text: userMessage(e) });
    } finally {
      setPushing(false);
    }
  };

  if (agent.loadError) {
    return (
      <Center>
        <Text tone="slate" style={{ textAlign: "center", fontSize: 14 }}>{agent.loadError}</Text>
        <Button title="Back to dashboard" variant="outline" onPress={() => (router.canGoBack() ? router.back() : router.replace("/"))} />
      </Center>
    );
  }
  // Coming from Home with a first prompt: show the workspace with that prompt straight away
  // instead of a blank spinner screen while the new (empty) project loads.
  const starting: Project | null = params.prompt ? { projectId, name: params.name || "New project", version: 0, fileCount: 0, createdAt: "", updatedAt: "" } : null;
  if (!agent.project && !starting) {
    return (
      <Center>
        <Spinner size="large" />
      </Center>
    );
  }

  const busy = Boolean(agent.stream);
  const hasFiles = Object.keys(agent.files).length > 0;
  const project = agent.project ?? starting!;
  // Your role on a shared project decides what's offered; the server enforces it too.
  const role = project.role ?? "owner";
  const canEdit = can(role, "edit");
  const canPublish = can(role, "publish");
  const fix = (problems: string[]) => {
    if (!wide) setPane("chat");
    void send("Fix these problems so the app runs. Find the root cause and don't change unrelated code.", { fixError: problems.slice(0, 8).join("\n") });
  };

  return (
    <View style={{ flex: 1, backgroundColor: t.obsidian }}>
      <Stack.Screen options={{ headerShown: false }} />
      {/* Header: back, name + save status, publish (web workspace header) */}
      <View style={{ paddingTop: insets.top, borderBottomWidth: 1, borderBottomColor: t.lineSoft, backgroundColor: t.obsidian }}>
        <View style={{ height: 56, flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 8 }}>
          <Pressable accessibilityRole="button" accessibilityLabel="Back" onPress={() => (router.canGoBack() ? router.back() : router.replace("/"))} style={{ padding: 8 }}>
            <ArrowLeft size={16} color={t.slate2} />
          </Pressable>
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text tone="white" weight="500" numberOfLines={1} style={{ fontSize: 14 }}>{project.name}</Text>
            {busy ? (
              <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                <ActivityIndicator size={10} color={t.pink} />
                <Text tone="pink" style={{ fontSize: 11 }}>Building</Text>
              </View>
            ) : (
              <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
                <Check size={12} color={t.slate} />
                <Text tone="slate" style={{ fontSize: 11 }}>Saved · version {project.version}</Text>
              </View>
            )}
          </View>
          <Pressable accessibilityRole="button" accessibilityLabel="Codaq Cloud: keys, monitoring and domains" onPress={() => setCloudOpen(true)} style={{ padding: 8 }}>
            <Cloud size={18} color={t.slate2} />
          </Pressable>
          <Pressable accessibilityRole="button" accessibilityLabel="Check project for problems" disabled={!canEdit} onPress={() => setCheckOpen(true)} style={{ padding: 8, opacity: canEdit ? 1 : 0.4 }}>
            <Stethoscope size={18} color={t.slate2} />
          </Pressable>
          {project.publishedUrl ? (
            <Pressable accessibilityRole="link" accessibilityLabel="Open live app" onPress={() => void WebBrowser.openBrowserAsync(project.publishedUrl!)} style={{ padding: 8 }}>
              <Globe size={16} color={t.success} />
            </Pressable>
          ) : null}
          {!canPublish ? (
            <View accessibilityLabel={`Shared with you as ${ROLE_LABELS[role]}`} style={{ borderRadius: radius.full, backgroundColor: t.fill, paddingHorizontal: 10, paddingVertical: 4 }}>
              <Text style={{ fontSize: 12 }}>{ROLE_LABELS[role]}</Text>
            </View>
          ) : (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={project.publishedUrl ? "Update the live app" : "Publish"}
              disabled={!hasFiles || busy || publishing}
              onPress={() => void publish()}
              style={{ width: 40, height: 36, borderRadius: radius.xl, backgroundColor: t.pink, alignItems: "center", justifyContent: "center", opacity: !hasFiles || busy || publishing ? 0.5 : 1, shadowColor: t.pink, shadowOpacity: 0.45, shadowRadius: 10, elevation: 3 }}
            >
              {publishing ? <ActivityIndicator size="small" color="#fff" /> : <Rocket size={16} color="#fff" />}
            </Pressable>
          )}
        </View>
        <OfflineBanner />
        {project.importedFrom?.repo ? (
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8, borderTopWidth: 1, borderTopColor: t.lineSoft, paddingHorizontal: 12, paddingVertical: 6 }}>
            <GitHostIcon host={project.importedFrom.host} size={14} color={t.slate2} />
            <Pressable accessibilityRole="link" accessibilityLabel={`Linked repository ${project.importedFrom.repo}`} disabled={!project.importedFrom.url} onPress={() => project.importedFrom?.url && void WebBrowser.openBrowserAsync(project.importedFrom.url)} style={{ flexShrink: 1 }}>
              <Text mono numberOfLines={1} style={{ fontSize: 11 }}>{project.importedFrom.repo}</Text>
            </Pressable>
            {project.importedFrom.pullRequestUrl ? (
              <Pressable
                accessibilityRole="link"
                accessibilityLabel={`Codaq's ${project.importedFrom.host === "gitlab" ? "merge" : "pull"} request`}
                onPress={() => void WebBrowser.openBrowserAsync(project.importedFrom!.pullRequestUrl!)}
                style={{ flexDirection: "row", alignItems: "center", gap: 4, borderRadius: radius.full, backgroundColor: t.pinkTint, paddingHorizontal: 8, paddingVertical: 2 }}
              >
                <GitPullRequest size={11} color={t.pink} />
                <Text tone="pink" style={{ fontSize: 11 }}>{project.importedFrom.host === "gitlab" ? "MR" : "PR"} #{project.importedFrom.pullRequestNumber}</Text>
              </Pressable>
            ) : null}
            <View style={{ flex: 1 }} />
            {canEdit ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`Push to ${project.importedFrom.repo}`}
                disabled={pushing || busy}
                onPress={() => void push()}
                style={{ flexDirection: "row", alignItems: "center", gap: 6, borderRadius: radius.lg, paddingHorizontal: 10, paddingVertical: 4, opacity: pushing || busy ? 0.5 : 1 }}
              >
                {pushing ? <ActivityIndicator size={12} color={t.slate2} /> : <UploadCloud size={14} color={t.slate2} />}
                <Text style={{ fontSize: 12 }}>Push</Text>
              </Pressable>
            ) : null}
          </View>
        ) : null}
      </View>

      <View testID={busy ? "task-busy" : "task-idle"} accessible accessibilityLabel={`${busy ? "task-busy" : "task-idle"} turns-${agent.generations.length}`} style={{ height: 1 }} />
      {config.diagnostics ? <View testID="diag-recoveries" accessible accessibilityLabel={`diag-recoveries-${agent.recoveries}`} style={{ width: 1, height: 1 }} /> : null}
      {config.diagnostics ? (
        <Pressable testID="diag-drop" accessibilityLabel="diag-drop" onPress={agent.simulateDrop} style={{ alignSelf: "flex-end", paddingHorizontal: 12, paddingVertical: 2 }}>
          <Text tone="slate" style={{ fontSize: 11 }}>Simulate connection loss</Text>
        </Pressable>
      ) : null}

      <View style={{ flex: 1, flexDirection: wide ? "row" : "column" }}>
        <View style={{ display: wide || pane === "chat" ? "flex" : "none", flex: wide ? undefined : 1, width: wide ? Math.min(440, Math.round(width * 0.4)) : undefined, backgroundColor: t.charcoal, borderRightWidth: wide ? 1 : 0, borderRightColor: t.lineSoft }}>
          <Chat
            generations={agent.generations}
            stream={agent.stream}
            steers={agent.steers}
            notice={agent.notice}
            permission={agent.permission}
            question={agent.question}
            secret={agent.secret}
            canBuild={me.limits?.agent !== false}
            disabled={me.status !== "ACTIVE" || !canEdit}
            disabledReason={canEdit ? undefined : "Viewers can't use the AI on this project."}
            model={model}
            onModelChange={setModel}
            paid={paid}
            planDefault={planDefault}
            onSend={(p, plan, attachments, spec) => void send(p, { ...(spec ? { spec: true } : plan ? { plan: true } : {}), ...(attachments ? { attachments } : {}) })}
            specs={specs}
            onRunSpec={(prompt) => void send(prompt, { specTask: true })}
            // The server reads the approved plan by its id: the chat shows only "Build this plan."
            onPhaseStart={(run, mode) => void send(`Build Phase ${run}`, { phase: { run, mode } })}
            onPhaseMode={agent.phaseMode}
            onBuildPlan={(plan, steps) => void send("Build this plan.", { planFrom: plan.generationId, ...(steps?.length ? { planSteps: steps } : {}) })}
            board={
              agent.board
                ? {
                    onControl: agent.boardControl,
                    onRevert: (checkpointId, live) => {
                      if (live) return agent.boardControl({ op: "revert", checkpointId });
                      void projectsApi
                        .restoreCheckpoint(projectId, checkpointId)
                        .then(() => agent.load())
                        .catch(() => agent.setNotice({ kind: "error", text: "Couldn't revert to that checkpoint. It may have expired (checkpoints are kept for 30 days)." }));
                    },
                    onRejectEdit: (eventId, path, live, g) => {
                      if (live) return agent.boardControl({ op: "reject_edit", eventId });
                      if (!g?.version) return;
                      void projectsApi
                        .revertFile(projectId, path, g.version)
                        .then(() => agent.load())
                        .catch(() => agent.setNotice({ kind: "error", text: `Couldn't undo the change to ${path}.` }));
                    },
                  }
                : undefined
            }
            onPreview={() => setPane("preview")}
            onRestore={
              canEdit
                ? (g) =>
                    showDialog("Restore this version?", "Your project goes back to how it was at this point. Nothing is lost: later versions stay in the history and you can restore them too.", [
                      { text: "Cancel", style: "cancel" },
                      {
                        text: "Restore",
                        onPress: () =>
                          projectsApi
                            .restore(projectId, g.version!)
                            .then(() => agent.load())
                            .catch(() => agent.setNotice({ kind: "error", text: "Couldn't restore that version. Try again." })),
                      },
                    ])
                : undefined
            }
            onPublish={can(role, "publish") ? () => void publish() : undefined}
            projectId={projectId}
            onStillBroken={(g) => void send(`It's still broken after your last fix ("${g.prompt.slice(0, 200)}"). Don't guess: reproduce it again, add temporary logging around the suspect code, read the values, find the real cause, then make the smallest fix and check it.`)}
            onSteer={(text) => agent.steer(text, { queue: sendBehavior === "queue" && !agent.question })}
            onStop={agent.stop}
            onDecide={agent.decide}
          onUseCodaqModels={() => {
            setModel("auto");
            agent.setNotice(null);
            const last = agent.lastPrompt();
            if (last) void send(last, { model: "auto" });
          }}
            onSecret={agent.answerSecret}
            pendingPrompt={params.prompt}
            onPickRepo={role === "owner" && !project.importedFrom?.repo && !params.prompt ? () => setRepoPicker(true) : undefined}
            onOpenFile={(f) => {
              setOpenFile(f);
              setPane("code");
            }}
          />
        </View>
        {wide ? (
          <View style={{ flex: 1 }}>
            <View accessibilityRole="tablist" style={{ flexDirection: "row", gap: 4, padding: 6, borderBottomWidth: 1, borderBottomColor: t.lineSoft }}>
              {TABS.filter((x) => x.id !== "chat").map(({ id, label, icon: Icon }) => {
                const active = (pane === "chat" ? "preview" : pane) === id;
                return (
                  <Pressable key={id} accessibilityRole="tab" accessibilityLabel={label} accessibilityState={{ selected: active }} onPress={() => setPane(id)} style={{ flexDirection: "row", alignItems: "center", gap: 6, borderRadius: radius.lg, paddingHorizontal: 12, paddingVertical: 6, backgroundColor: active ? t.fillActive : "transparent" }}>
                    <Icon size={16} strokeWidth={1.75} color={active ? t.pink : t.slate} />
                    <Text style={{ fontSize: 13, color: active ? t.white : t.slate }}>{label}</Text>
                  </Pressable>
                );
              })}
            </View>
            {pane === "code" ? <CodePane files={agent.files} active={openFile} onOpen={setOpenFile} /> : <Preview files={agent.files} streaming={busy} onProblems={agent.onPreviewProblems} onFix={fix} badge={!(me.limits?.removeBadge && project.hideBadge === true)} />}
          </View>
        ) : (
          <>
            {/* Mounted only when visible: a WebView per rebuild is expensive while hidden. */}
            {pane === "preview" ? <Preview files={agent.files} streaming={busy} onProblems={agent.onPreviewProblems} onFix={fix} badge={!(me.limits?.removeBadge && project.hideBadge === true)} /> : null}
            {pane === "code" ? <CodePane files={agent.files} active={openFile} onOpen={setOpenFile} /> : null}
          </>
        )}
      </View>

      {/* An empty project takes the repository; one with files starts a new project from it. */}
      <CloudSheet
        projectId={project.projectId}
        published={Boolean(project.publishedUrl)}
        owner={canPublish}
        canKeys={can(role, "secrets")}
        rules={project.rules}
        open={cloudOpen}
        onClose={() => setCloudOpen(false)}
        onAsk={(prompt) => {
          setCloudOpen(false);
          setPane("chat");
          void send(prompt);
        }}
        onRulesSaved={() => void load()}
        publishedUrl={project.publishedUrl}
        publishing={publishing}
        onPublish={() => void publish()}
        onUnpublished={() => void load()}
      />
      <ProjectCheck
        projectId={projectId}
        open={checkOpen}
        onClose={() => setCheckOpen(false)}
        onFix={(problems, securityOnly) => {
          setCheckOpen(false);
          if (securityOnly) void send("Fix the security problems found by the security check.", { securityFix: true, model: "auto" });
          else void send("Fix these problems found by the project check. Find the root cause of each and don't change unrelated code.", { fixError: problems.slice(0, 20).join("\n") });
        }}
      />
      <RepoPicker
        projectId={hasFiles ? undefined : projectId}
        open={repoPicker}
        onClose={() => setRepoPicker(false)}
        onLinked={async (id) => {
          void refreshProjects();
          if (id === projectId) await agent.load();
          else router.replace({ pathname: "/project/[id]", params: { id } });
        }}
      />
      {/* Phone tab bar (web: grid-cols-4 nav; Console stays on the web) */}
      {wide ? <SafeAreaView edges={["bottom"]} /> : <SafeAreaView edges={["bottom"]} style={{ borderTopWidth: 1, borderTopColor: t.lineSoft, backgroundColor: t.charcoal }}>
        <View accessibilityRole="tablist" style={{ flexDirection: "row" }}>
          {TABS.map(({ id, label, icon: Icon }) => {
            const active = pane === id;
            return (
              <Pressable key={id} accessibilityRole="tab" accessibilityLabel={label} accessibilityState={{ selected: active }} onPress={() => setPane(id)} style={{ flex: 1, alignItems: "center", gap: 2, paddingVertical: 8 }}>
                <View>
                  <Icon size={20} strokeWidth={1.75} color={active ? t.pink : t.slate} />
                  {id === "preview" && busy && agent.stream?.mode === "agent" ? <View style={{ position: "absolute", top: -1, right: -3, width: 7, height: 7, borderRadius: 4, backgroundColor: t.pink }} /> : null}
                </View>
                <Text style={{ fontSize: 11, color: active ? t.white : t.slate }}>{label}</Text>
              </Pressable>
            );
          })}
        </View>
      </SafeAreaView>}
    </View>
  );
}

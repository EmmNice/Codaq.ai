import { Lock, Search, X } from "lucide-react-native";
import { useEffect, useState } from "react";
import { KeyboardAvoidingView, Modal, Pressable, ScrollView, TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useAppConfig } from "@/lib/app-config";
import { userMessage } from "@/lib/errors";
import { importApi, integrationsApi, signInWithGit, type Connected, type GitHost, type RepoSummary } from "@/lib/integrations";
import { fonts, radius, useTheme } from "@/lib/theme";
import { GitHostIcon } from "./git-icons";
import { Tabs } from "./page";
import { Alert, Button, Spinner, Text } from "./ui";

/**
 * Pick the GitHub/GitLab repository the agent works on, from the chat (like Kiro). The repository
 * is brought in and stays linked; the agent pushes to its own branch and opens a pull/merge request.
 *  - with `projectId` (an empty project): the repository goes into that project;
 *  - without (Home, or a project that already has files): it becomes a new project.
 * `onLinked` gets the project the repository is now in.
 */
export function RepoPicker({ projectId, open, onClose, onLinked }: { projectId?: string; open: boolean; onClose: () => void; onLinked: (projectId: string) => Promise<void> }) {
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const { providers } = useAppConfig();
  const [host, setHost] = useState<GitHost>("github");
  const [connected, setConnected] = useState<Connected[] | null>(null);
  const [repos, setRepos] = useState<RepoSummary[] | null>(null);
  const [needsInstall, setNeedsInstall] = useState(false);
  const [filter, setFilter] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    if (!open) return;
    let alive = true;
    integrationsApi
      .list()
      .then((r) => alive && setConnected(r.connected))
      .catch((e: unknown) => alive && setError(userMessage(e)));
    return () => {
      alive = false;
    };
  }, [open, reload]);
  const account = connected?.find((c) => c.provider === host);
  const canPush = account?.authType === "oauth";

  useEffect(() => {
    if (!open || !canPush) return;
    let alive = true;
    importApi
      .repos(host)
      .then((r) => {
        if (!alive) return;
        setRepos(r.repos);
        setNeedsInstall(Boolean(r.needsInstall));
      })
      .catch((e: unknown) => alive && setError(userMessage(e)));
    return () => {
      alive = false;
    };
  }, [open, canPush, host, reload]);

  const signIn = async (install?: boolean) => {
    setError(null);
    setBusy("signin");
    try {
      await signInWithGit(host, { install });
      setRepos(null);
      setReload((n) => n + 1);
    } catch (e) {
      setError(userMessage(e));
    } finally {
      setBusy(null);
    }
  };

  const pick = async (r: RepoSummary) => {
    setBusy(r.fullName);
    setError(null);
    try {
      const res = await importApi.fromGit({ provider: host, repo: r.fullName, ref: r.defaultBranch, ...(projectId ? { projectId } : {}) });
      await onLinked(res.project.projectId);
      onClose();
    } catch (e) {
      setError(userMessage(e));
    } finally {
      setBusy(null);
    }
  };

  const label = providers.git[host]?.label ?? host;
  const request = host === "gitlab" ? "merge" : "pull";
  const shown = (repos ?? []).filter((r) => r.fullName.toLowerCase().includes(filter.trim().toLowerCase()));

  return (
    <Modal visible={open} transparent animationType="slide" onRequestClose={onClose} statusBarTranslucent>
      <Pressable style={{ flex: 1, backgroundColor: t.scrim }} onPress={onClose} accessibilityLabel="Close" />
      <KeyboardAvoidingView behavior="padding">
        <View accessibilityViewIsModal style={{ maxHeight: "85%", flexShrink: 1, backgroundColor: t.charcoal, borderTopLeftRadius: radius["2xl"], borderTopRightRadius: radius["2xl"], borderWidth: 1, borderColor: t.line, paddingBottom: 12 + insets.bottom }}>
          <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 12, borderBottomWidth: 1, borderBottomColor: t.lineSoft, padding: 20 }}>
            <View style={{ flex: 1 }}>
              <Text tone="white" weight="600" accessibilityRole="header" style={{ fontSize: 17 }}>Work on a repository</Text>
              <Text tone="slate" style={{ marginTop: 4, fontSize: 13, lineHeight: 18 }}>Codaq pushes to its own branch and opens a {request} request. Nothing is merged without you.</Text>
            </View>
            <Pressable accessibilityRole="button" accessibilityLabel="Close" onPress={onClose} hitSlop={8} style={{ padding: 4 }}>
              <X size={18} color={t.slate2} />
            </Pressable>
          </View>
          <View style={{ paddingHorizontal: 20, paddingTop: 16 }}>
            <Tabs
              label="Git provider"
              value={host}
              onChange={(h) => (setHost(h), setFilter(""), setError(null), setRepos(null))}
              options={(["github", "gitlab"] as const).map((h) => ({ id: h, label: providers.git[h]?.label ?? h, icon: <GitHostIcon host={h} color={h === host ? t.white : t.slate} /> }))}
            />
          </View>
          {/* flexShrink: the list scrolls inside the sheet instead of cutting off what's below it. */}
          <ScrollView style={{ flexGrow: 0, flexShrink: 1 }} contentContainerStyle={{ padding: 20, paddingBottom: 28, gap: 12 }} keyboardShouldPersistTaps="handled">
            {error ? <Alert>{error}</Alert> : null}
            {connected === null ? (
              <View style={{ paddingVertical: 24, alignItems: "center" }}>
                <Spinner />
              </View>
            ) : !canPush ? (
              <View style={{ gap: 12 }}>
                <Text tone="slate" style={{ fontSize: 14, lineHeight: 20 }}>
                  {account ? `Your ${label} account is connected with a token, which can't push. Sign in to let Codaq work on your repositories.` : providers.git[host]?.tokenHelp}
                </Text>
                <Button title={`${account ? "Sign in with" : "Connect"} ${label}`} icon={<GitHostIcon host={host} color="#fff" />} busy={busy === "signin"} onPress={() => void signIn(host === "github")} style={{ alignSelf: "stretch", minHeight: 48 }} />
              </View>
            ) : repos === null ? (
              <View style={{ paddingVertical: 24, alignItems: "center" }}>
                <Spinner />
              </View>
            ) : repos.length === 0 ? (
              <View style={{ alignItems: "center", gap: 12, paddingVertical: 12 }}>
                <Text tone="slate" style={{ textAlign: "center", fontSize: 14 }}>{needsInstall ? "Choose which repositories Codaq can work on." : "No repositories you can push to."}</Text>
                {host === "github" ? <Button title="Choose repositories on GitHub" icon={<GitHostIcon host="github" color="#fff" />} busy={busy === "signin"} onPress={() => void signIn(true)} /> : null}
              </View>
            ) : (
              <>
                <View style={{ justifyContent: "center" }}>
                  <View pointerEvents="none" style={{ position: "absolute", left: 12, zIndex: 1 }}>
                    <Search size={16} color={t.slate} />
                  </View>
                  <TextInput
                    value={filter}
                    onChangeText={setFilter}
                    placeholder="Search repositories"
                    placeholderTextColor={t.slate}
                    selectionColor={t.pink}
                    autoCapitalize="none"
                    autoCorrect={false}
                    accessibilityLabel="Search repositories"
                    style={{ borderRadius: radius.xl, borderWidth: 1, borderColor: t.line, backgroundColor: t.obsidian, paddingVertical: 10, paddingLeft: 36, paddingRight: 12, color: t.white, fontFamily: fonts.regular, fontSize: 16 }}
                  />
                </View>
                <View style={{ overflow: "hidden", borderRadius: radius.xl, borderWidth: 1, borderColor: t.lineSoft }}>
                  {shown.map((r, i) => (
                    <Pressable
                      key={r.fullName}
                      accessibilityRole="button"
                      accessibilityLabel={`Use ${r.fullName}`}
                      disabled={busy !== null}
                      onPress={() => void pick(r)}
                      style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 14, paddingVertical: 12, borderTopWidth: i ? 1 : 0, borderTopColor: t.lineSoft, backgroundColor: pressed ? t.fill : "transparent", opacity: busy && busy !== r.fullName ? 0.6 : 1 })}
                    >
                      <View style={{ flex: 1, minWidth: 0 }}>
                        <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                          {r.private ? <Lock size={12} color={t.slate} /> : null}
                          <Text tone="white" weight="500" numberOfLines={1} style={{ fontSize: 14, flexShrink: 1 }}>{r.fullName}</Text>
                        </View>
                        <Text tone="slate" numberOfLines={1} style={{ fontSize: 12 }}>{r.description || `Branch ${r.defaultBranch}`}</Text>
                      </View>
                      {busy === r.fullName ? <Spinner /> : <Text tone="pink" style={{ fontSize: 13 }}>Use</Text>}
                    </Pressable>
                  ))}
                  {shown.length === 0 ? <Text tone="slate" style={{ padding: 20, textAlign: "center", fontSize: 14 }}>No repositories match “{filter}”.</Text> : null}
                </View>
                {host === "github" ? (
                  <Pressable accessibilityRole="button" disabled={busy !== null} onPress={() => void signIn(true)} style={{ alignSelf: "flex-start" }}>
                    <Text tone="pink" style={{ fontSize: 13 }}>Add or remove repositories on GitHub</Text>
                  </Pressable>
                ) : null}
              </>
            )}
          </ScrollView>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

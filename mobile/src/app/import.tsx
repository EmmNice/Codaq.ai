import * as DocumentPicker from "expo-document-picker";
import { File } from "expo-file-system";
import { router, useLocalSearchParams } from "expo-router";
import { unzipSync } from "fflate";
import { FileArchive, Globe, Lock, Search, Upload } from "lucide-react-native";
import { useCallback, useEffect, useMemo, useState } from "react";
import { ScrollView, TextInput, View } from "react-native";
import { describeSkipped, parseRepoRef, selectImportFiles, type AppConfig, type ImportEntry, type ImportResult } from "@codaq/core";
import { useAppConfig } from "@/lib/app-config";
import { GitHostIcon } from "@/components/git-icons";
import { TokenConnect } from "@/components/git-connect";
import { Page, Tabs } from "@/components/page";
import { Alert, Button, Card, Input, Spinner, Text } from "@/components/ui";
import { projectsApi } from "@/lib/api";
import { userMessage } from "@/lib/errors";
import { importApi, integrationsApi, signInWithGit, type Connected, type GitHost, type RepoSummary } from "@/lib/integrations";
import { useSession } from "@/lib/session";
import { fonts, radius, useTheme } from "@/lib/theme";
import { timeAgo } from "@/lib/time";

/** Port of apps/web/src/app/(app)/import/page.tsx (GitHub, GitLab, upload a zip or files). */
type Source = GitHost | "upload";
const HEAVY = /(^|\/)(node_modules|\.git|dist|build|\.next|vendor|__pycache__|\.venv|target)\//;
/** Same per-file cap the web reads with; bigger files are reported as too large without reading them. */
const MAX_READ = 1_000_000;

function useFinish() {
  const { refreshProjects } = useSession();
  return useCallback(
    async (projectId: string) => {
      await refreshProjects().catch(() => undefined);
      // replace: Back from the new project returns to where the user was before Import.
      router.replace({ pathname: "/project/[id]", params: { id: projectId } });
    },
    [refreshProjects],
  );
}

export default function ImportScreen() {
  const t = useTheme();
  const { providers } = useAppConfig();
  const params = useLocalSearchParams<{ from?: string }>();
  const [source, setSource] = useState<Source>(params.from === "gitlab" || params.from === "upload" ? params.from : "github");
  const [connected, setConnected] = useState<Connected[] | null>(null);
  const loadConnections = useCallback(async () => {
    setConnected((await integrationsApi.list().catch(() => ({ connected: [] as Connected[] }))).connected);
  }, []);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- state is only set after the request resolves
    void loadConnections();
  }, [loadConnections]);

  return (
    <Page title="Import a project" subtitle="Bring existing code into Codaq from GitHub, GitLab or your phone, then keep building it with the agent.">
      <Tabs
        label="Import from"
        value={source}
        onChange={setSource}
        options={[
          { id: "github", label: providers.git.github?.label ?? "GitHub", icon: <GitHostIcon host="github" color={source === "github" ? t.white : t.slate} /> },
          { id: "gitlab", label: providers.git.gitlab?.label ?? "GitLab", icon: <GitHostIcon host="gitlab" color={source === "gitlab" ? t.white : t.slate} /> },
          { id: "upload", label: "Upload", icon: <Upload size={16} color={source === "upload" ? t.white : t.slate} /> },
        ]}
      />
      {source === "upload" ? (
        <UploadImport />
      ) : connected === null ? (
        <View style={{ paddingVertical: 48, alignItems: "center" }}>
          <Spinner />
        </View>
      ) : (
        <GitImport key={source} host={source} connected={connected.find((c) => c.provider === source)} onConnectionChange={loadConnections} />
      )}
    </Page>
  );
}

function GitImport({ host, connected, onConnectionChange }: { host: GitHost; connected?: Connected; onConnectionChange: () => Promise<void> }) {
  const t = useTheme();
  const { providers } = useAppConfig();
  const GIT_INFO = providers.git;
  const info = GIT_INFO[host];
  const finish = useFinish();
  const [repos, setRepos] = useState<RepoSummary[] | null>(null);
  const [needsInstall, setNeedsInstall] = useState(false);
  const [repoError, setRepoError] = useState<string | null>(null);
  const [filter, setFilter] = useState("");
  const [url, setUrl] = useState("");
  const [branch, setBranch] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!connected) return;
    let alive = true;
    importApi
      .repos(host)
      .then((r) => {
        if (!alive) return;
        setRepos(r.repos);
        setNeedsInstall(Boolean(r.needsInstall));
      })
      .catch((e: unknown) => alive && setRepoError(userMessage(e)));
    return () => {
      alive = false;
    };
  }, [connected, host, attempt]);
  const loadRepos = () => {
    setRepoError(null);
    setRepos(null);
    setAttempt((n) => n + 1);
  };

  const run = async (repo: string, ref?: string) => {
    setBusy(repo);
    setError(null);
    setDone(null);
    try {
      const r = await importApi.fromGit({ provider: host, repo, ref: ref || undefined });
      setDone(`Imported ${r.imported} files from ${r.source.repo}${r.skippedCount ? `. Skipped ${r.skippedSummary}.` : "."} Opening the project…`);
      await finish(r.project.projectId);
    } catch (e) {
      setError(userMessage(e));
      setBusy(null);
    }
  };

  const parsed = url.trim() ? parseRepoRef(url, host) : null;
  const wrongHost = parsed && parsed.host !== host ? parsed.host : null;
  const branchOk = !branch.trim() || /^[\w./-]{1,200}$/.test(branch.trim());
  const shown = (repos ?? []).filter((r) => r.fullName.toLowerCase().includes(filter.trim().toLowerCase()));

  return (
    <View style={{ gap: 16 }}>
      {error ? <Alert>{error}</Alert> : null}
      {done ? <Alert kind="success">{done}</Alert> : null}

      <Card style={{ padding: 20, gap: 12 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <GitHostIcon host={host} size={20} color={t.white} />
          <Text tone="white" weight="600" style={{ fontSize: 16 }}>Your {info.label} repositories</Text>
        </View>
        <Text tone="slate" style={{ fontSize: 14, lineHeight: 20 }}>{info.summary}</Text>
        <TokenConnect provider={host} readOnlyNote method={info.connect} label={info.label} tokenUrl={info.tokenUrl} tokenHelp={info.tokenHelp} connected={connected} onChange={onConnectionChange} icon={<GitHostIcon host={host} color={t.white} />} />
        {connected ? (
          repoError ? (
            <View style={{ gap: 8 }}>
              <Alert>{repoError}</Alert>
              <Button title="Try again" variant="outline" onPress={loadRepos} style={{ alignSelf: "flex-start" }} />
            </View>
          ) : repos === null ? (
            <View style={{ paddingVertical: 24, alignItems: "center" }}>
              <Spinner />
            </View>
          ) : repos.length === 0 ? (
            <View style={{ alignItems: "center", gap: 12, paddingVertical: 16 }}>
              <Text tone="slate" style={{ textAlign: "center", fontSize: 14 }}>{needsInstall ? "Choose which repositories Codaq can work on." : "No repositories found for this account."}</Text>
              {host === "github" && connected?.authType === "oauth" ? (
                <Button
                  title="Choose repositories on GitHub"
                  icon={<GitHostIcon host="github" color="#fff" />}
                  onPress={() => void signInWithGit("github", { install: true }).then(() => loadRepos(), (e: unknown) => setRepoError(userMessage(e)))}
                />
              ) : null}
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
              {/* Nested scroll keeps a long repo list from pushing "Import by URL" off screen (web: max-h-[26rem]). */}
              <ScrollView nestedScrollEnabled style={{ maxHeight: 416, borderRadius: radius.xl, borderWidth: 1, borderColor: t.lineSoft }}>
                {shown.map((r, i) => (
                  <View key={r.fullName} style={{ flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 14, paddingVertical: 12, backgroundColor: t.charcoal, borderTopWidth: i ? 1 : 0, borderTopColor: t.lineSoft }}>
                    {r.private ? <Lock size={16} color={t.slate} accessibilityLabel="Private" /> : <Globe size={16} color={t.slate} accessibilityLabel="Public" />}
                    <View style={{ flex: 1, minWidth: 0 }}>
                      <Text tone="white" weight="500" numberOfLines={1} style={{ fontSize: 14 }}>{r.fullName}</Text>
                      <Text tone="slate" numberOfLines={1} style={{ fontSize: 12 }}>
                        {r.defaultBranch} · updated {timeAgo(r.updatedAt)}
                        {r.description ? ` · ${r.description}` : ""}
                      </Text>
                    </View>
                    <Button title="Import" variant="outline" busy={busy === r.fullName} disabled={busy !== null} onPress={() => void run(r.fullName)} style={{ minHeight: 34, paddingHorizontal: 12, paddingVertical: 6 }} textStyle={{ fontSize: 12 }} />
                  </View>
                ))}
                {shown.length === 0 ? <Text tone="slate" style={{ padding: 20, textAlign: "center", fontSize: 14 }}>No repositories match “{filter}”.</Text> : null}
              </ScrollView>
            </>
          )
        ) : null}
      </Card>

      <Card style={{ padding: 20, gap: 12 }}>
        <Text tone="white" weight="600" style={{ fontSize: 16 }}>Import by URL</Text>
        <Text tone="slate" style={{ fontSize: 14, lineHeight: 20 }}>Any public repository works without connecting. Private ones need {info.label} connected above.</Text>
        <Input
          label="Repository"
          placeholder={host === "github" ? "github.com/owner/repo or owner/repo" : "gitlab.com/group/project"}
          value={url}
          onChangeText={setUrl}
          autoCapitalize="none"
          autoCorrect={false}
          keyboardType="url"
          maxLength={300}
          hint={url.trim() && !parsed ? "That doesn't look like a repository address." : wrongHost ? `That's a ${GIT_INFO[wrongHost].label} address — switch to the ${GIT_INFO[wrongHost].label} tab.` : undefined}
        />
        <Input label="Branch or tag (optional)" placeholder="Default branch" value={branch} onChangeText={setBranch} autoCapitalize="none" autoCorrect={false} maxLength={200} hint={branchOk ? undefined : "Use letters, numbers, . / - and _ only."} />
        <Button
          title="Import repository"
          icon={<GitHostIcon host={host} color="#fff" />}
          busy={Boolean(busy && busy === parsed?.path)}
          disabled={!parsed || Boolean(wrongHost) || !branchOk || busy !== null}
          onPress={() => parsed && void run(parsed.path, branch.trim() || parsed.ref)}
          style={{ alignSelf: "flex-start" }}
        />
        <ImportRules />
      </Card>
    </View>
  );
}

const mb = (bytes: number) => `${Math.round(bytes / 100_000) / 10} MB`;
const kb = (bytes: number) => `${Math.round(bytes / 1000)} KB`;

function ImportRules() {
  const { importLimits: l } = useAppConfig();
  return (
    <Text tone="slate" style={{ fontSize: 12, lineHeight: 18 }}>
      Codaq imports source and text files (up to {l.maxFiles} files, {mb(l.maxProjectBytes)} in total, {kb(l.maxFileBytes)} each). Dependencies and build output (node_modules, dist…), images and other binary files, and secret files such as .env are skipped. Install dependencies again from the workspace.
    </Text>
  );
}

async function readAssets(assets: DocumentPicker.DocumentPickerAsset[], limits: AppConfig["importLimits"]): Promise<{ entries: ImportEntry[]; name: string }> {
  const tooBig = `That zip is larger than ${mb(limits.maxArchiveBytes)}. Remove dependencies (node_modules) and build output, then try again.`;
  const first = assets[0];
  if (!first) throw new Error("No files selected.");
  if (assets.length === 1 && (/\.zip$/i.test(first.name) || first.mimeType === "application/zip")) {
    if ((first.size ?? 0) > limits.maxArchiveBytes) throw new Error(tooBig);
    const data = new Uint8Array(await new File(first.uri).arrayBuffer());
    if (data.byteLength > limits.maxArchiveBytes) throw new Error(tooBig);
    let out: Record<string, Uint8Array>;
    try {
      // Skips dependency folders and big files without inflating them (zip-bomb safe: sizes come from the directory).
      out = unzipSync(data, { filter: (f) => !f.name.endsWith("/") && !HEAVY.test(f.name) && f.originalSize <= MAX_READ });
    } catch {
      throw new Error("That file isn't a valid zip archive.");
    }
    return { entries: Object.entries(out).map(([path, bytes]) => ({ path, bytes })), name: first.name.replace(/\.zip$/i, "") };
  }
  const entries: ImportEntry[] = [];
  for (const a of assets) {
    // Too big to import: report it as too large without reading it into memory.
    if ((a.size ?? 0) > MAX_READ) {
      entries.push({ path: a.name, bytes: new Uint8Array(300_001).fill(32) });
      continue;
    }
    entries.push({ path: a.name, bytes: new Uint8Array(await new File(a.uri).arrayBuffer()) });
  }
  return { entries, name: assets.length === 1 ? first.name.replace(/\.[^.]+$/, "") : "Imported project" };
}

function UploadImport() {
  const t = useTheme();
  const finish = useFinish();
  const { workspace, workspaceId } = useSession();
  const { importLimits } = useAppConfig();
  const [result, setResult] = useState<ImportResult | null>(null);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState<"reading" | "saving" | null>(null);
  const [error, setError] = useState<string | null>(null);

  const pick = async (zip: boolean) => {
    setError(null);
    let picked: DocumentPicker.DocumentPickerResult;
    try {
      picked = await DocumentPicker.getDocumentAsync({ type: zip ? ["application/zip", "application/x-zip-compressed"] : "*/*", multiple: !zip, copyToCacheDirectory: true });
    } catch (e) {
      return setError(userMessage(e));
    }
    if (picked.canceled || !picked.assets.length) return;
    setBusy("reading");
    setResult(null);
    // Let the "Reading files…" state paint before the synchronous unzip.
    await new Promise((r) => setTimeout(r, 30));
    try {
      const { entries, name: suggested } = await readAssets(picked.assets, importLimits);
      const r = selectImportFiles(entries, importLimits);
      if (Object.keys(r.files).length === 0) throw new Error(`There are no text source files to import${r.skipped.length ? ` (skipped ${describeSkipped(r.skipped)})` : ""}.`);
      setResult(r);
      setName(suggested.slice(0, 80));
    } catch (e) {
      setError(userMessage(e));
    } finally {
      setBusy(null);
      // The picker copied the files into the cache; don't leave customer code lying around.
      for (const a of picked.assets) {
        try {
          new File(a.uri).delete();
        } catch {
          /* already gone */
        }
      }
    }
  };

  const create = async () => {
    if (!result) return;
    setBusy("saving");
    setError(null);
    try {
      const { project } = await projectsApi.create(name.trim() || "Imported project", undefined, workspace?.role === "owner" ? workspaceId : undefined);
      await projectsApi.putFiles(project.projectId, result.files);
      await finish(project.projectId);
    } catch (e) {
      setError(userMessage(e));
      setBusy(null);
    }
  };

  const paths = useMemo(() => (result ? Object.keys(result.files).sort() : []), [result]);

  return (
    <View style={{ gap: 16 }}>
      {error ? <Alert>{error}</Alert> : null}
      <View style={{ alignItems: "center", borderRadius: radius["2xl"], borderWidth: 2, borderStyle: "dashed", borderColor: t.line, backgroundColor: `${t.charcoal}99`, padding: 28 }}>
        {busy === "reading" ? (
          <View style={{ alignItems: "center", gap: 12, paddingVertical: 16 }}>
            <Spinner />
            <Text tone="slate" style={{ fontSize: 14 }}>Reading files…</Text>
          </View>
        ) : (
          <>
            <Upload size={32} color={t.pink} />
            <Text tone="white" weight="500" style={{ marginTop: 12, fontSize: 16, textAlign: "center" }}>Choose a .zip or files</Text>
            <Text tone="slate" style={{ marginTop: 4, fontSize: 14, textAlign: "center" }}>from your phone, Drive or another files app</Text>
            <View style={{ marginTop: 20, flexDirection: "row", flexWrap: "wrap", justifyContent: "center", gap: 8 }}>
              <Button title="Zip file" variant="outline" icon={<FileArchive size={16} color={t.white} />} disabled={busy !== null} onPress={() => void pick(true)} />
              <Button title="Files" variant="outline" icon={<Upload size={16} color={t.white} />} disabled={busy !== null} onPress={() => void pick(false)} />
            </View>
          </>
        )}
      </View>

      {result ? (
        <Card style={{ padding: 20, gap: 14 }}>
          <View>
            <Text tone="white" weight="600" style={{ fontSize: 16 }}>Ready to import {paths.length} files</Text>
            <Text tone="slate" style={{ marginTop: 4, fontSize: 14 }}>
              {(result.totalBytes / 1024).toFixed(0)} KB of source.{result.skipped.length ? ` Skipped ${describeSkipped(result.skipped)}.` : ""}
            </Text>
          </View>
          <ScrollView nestedScrollEnabled style={{ maxHeight: 224, borderRadius: radius.xl, borderWidth: 1, borderColor: t.lineSoft, backgroundColor: t.obsidian }} contentContainerStyle={{ padding: 12 }}>
            {paths.slice(0, 300).map((p) => (
              <Text key={p} mono numberOfLines={1} style={{ fontSize: 12, paddingVertical: 2 }}>{p}</Text>
            ))}
          </ScrollView>
          <Input label="Project name" maxLength={80} value={name} onChangeText={setName} />
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
            <Button title="Create project" busy={busy === "saving"} disabled={busy !== null} onPress={() => void create()} />
            <Button title="Choose different files" variant="ghost" disabled={busy !== null} onPress={() => setResult(null)} />
          </View>
        </Card>
      ) : null}
      <ImportRules />
    </View>
  );
}


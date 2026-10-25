import * as DocumentPicker from "expo-document-picker";
import { File } from "expo-file-system";
import { router } from "expo-router";
import { unzipSync } from "fflate";
import { FileArchive, Upload } from "lucide-react-native";
import { useCallback, useMemo, useState } from "react";
import { Pressable, ScrollView, View } from "react-native";
import { describeSkipped, selectImportFiles, type AppConfig, type ImportEntry, type ImportResult } from "@codaq/core";
import { useAppConfig } from "@/lib/app-config";
import { GitHostIcon } from "@/components/git-icons";
import { Page } from "@/components/page";
import { Alert, Button, Card, Input, Spinner, Text } from "@/components/ui";
import { projectsApi } from "@/lib/api";
import { userMessage } from "@/lib/errors";
import { useSession } from "@/lib/session";
import { radius, useTheme } from "@/lib/theme";

/** Import by upload (a zip or files). Repositories are chosen in the chat (components/repo-picker.tsx). */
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
  return (
    <Page title="Import a project" subtitle="Bring existing code into Codaq from your phone, then keep building it with the agent.">
      <UploadImport />
      {/* GitHub / GitLab repositories are picked from the chat, once connected in Integrations. */}
      <Pressable accessibilityRole="link" onPress={() => router.push("/integrations")} style={{ flexDirection: "row", alignItems: "center", gap: 10, borderRadius: radius.xl, borderWidth: 1, borderColor: t.lineSoft, padding: 14 }}>
        <GitHostIcon host="github" color={t.slate2} />
        <Text style={{ flex: 1, fontSize: 13, lineHeight: 19 }}>
          Working on a GitHub or GitLab repository? Connect it in <Text tone="pink" style={{ fontSize: 13 }}>Integrations</Text>, then choose it from the chat.
        </Text>
      </Pressable>
    </Page>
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


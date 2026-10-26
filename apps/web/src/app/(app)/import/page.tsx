"use client";

import { useRouter } from "next/navigation";
import { useCallback, useMemo, useRef, useState } from "react";
import { FileArchive, FolderOpen, Loader2, Upload } from "lucide-react";
import { unzipSync } from "fflate";
import { describeSkipped, MAX_IMPORT_ARCHIVE_BYTES, selectImportFiles, type ImportEntry, type ImportResult } from "@codaq/core";
import { Alert, cn, Input, Spinner } from "@codaq/ui";
import { useSession } from "@/components/app/session";
import { createProject } from "@/components/app/new-project";
import { api } from "@/lib/api";

export default function ImportPage() {
  return (
    <div className="mx-auto max-w-3xl px-5 pt-8 pb-16 lg:pt-12">
      <h1 className="text-2xl font-bold text-white">Import a project</h1>
      <p className="mt-1 text-sm text-slate">Upload a zip or a folder from your computer, then keep building it with the agent.</p>
      <p className="mt-1 text-xs text-slate">Working on a GitHub or GitLab repository? Pick it from the chat box on the home page or inside a project.</p>
      <div className="mt-6">
        <UploadImport />
      </div>
    </div>
  );
}

function useFinish() {
  const { refreshProjects } = useSession();
  const router = useRouter();
  return useCallback(
    async (projectId: string) => {
      await refreshProjects();
      // replace: Back from the new project returns to where the user was before Import.
      router.replace(`/workspace?p=${projectId}`);
    },
    [refreshProjects, router],
  );
}

function ImportRules() {
  return (
    <p className="mt-4 text-xs leading-relaxed text-slate">
      Codaq imports source and text files (up to 200 files, 2 MB in total, 200 KB each). Dependencies and build output (node_modules, dist…), images and other
      binary files, and secret files such as <code className="font-mono">.env</code> are skipped. Install dependencies again from the workspace.
    </p>
  );
}

async function readEntries(list: FileList | File[]): Promise<{ entries: ImportEntry[]; name: string }> {
  const files = Array.from(list);
  if (files.length === 1 && /\.zip$/i.test(files[0]!.name)) {
    const zip = files[0]!;
    if (zip.size > MAX_IMPORT_ARCHIVE_BYTES) throw new Error("That zip is larger than 30 MB. Remove dependencies (node_modules) and build output, then try again.");
    const data = new Uint8Array(await zip.arrayBuffer());
    let out: Record<string, Uint8Array>;
    try {
      out = unzipSync(data, {
        filter: (f) => !f.name.endsWith("/") && !/(^|\/)(node_modules|\.git|dist|build|\.next|vendor|__pycache__|\.venv|target)\//.test(f.name) && f.originalSize <= 1_000_000,
      });
    } catch {
      throw new Error("That file isn't a valid zip archive.");
    }
    return { entries: Object.entries(out).map(([path, bytes]) => ({ path, bytes })), name: zip.name.replace(/\.zip$/i, "") };
  }
  const total = files.reduce((n, f) => n + f.size, 0);
  const skipHeavy = (p: string) => /(^|\/)(node_modules|\.git|dist|build|\.next|vendor|__pycache__|\.venv|target)\//.test(p);
  const entries: ImportEntry[] = [];
  for (const f of files) {
    const path = (f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name;
    // Don't read dependency folders or huge files into memory at all.
    if (skipHeavy(path) || f.size > 1_000_000) {
      entries.push({ path, bytes: f.size > 1_000_000 ? new Uint8Array(300_001).fill(32) : new Uint8Array(0) });
      continue;
    }
    entries.push({ path, bytes: new Uint8Array(await f.arrayBuffer()) });
  }
  if (total === 0 && entries.length === 0) throw new Error("No files selected.");
  const first = entries[0]?.path ?? "";
  return { entries, name: first.includes("/") ? first.slice(0, first.indexOf("/")) : "Imported project" };
}

function UploadImport() {
  const finish = useFinish();
  const { workspace, workspaceId } = useSession();
  const [result, setResult] = useState<ImportResult | null>(null);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState<"reading" | "saving" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [drag, setDrag] = useState(false);
  const zipInput = useRef<HTMLInputElement>(null);
  const folderInput = useRef<HTMLInputElement>(null);
  const filesInput = useRef<HTMLInputElement>(null);

  const handle = async (list: FileList | File[] | null) => {
    if (!list || list.length === 0) return;
    setBusy("reading");
    setError(null);
    setResult(null);
    try {
      const { entries, name: suggested } = await readEntries(list);
      const r = selectImportFiles(entries);
      if (Object.keys(r.files).length === 0) throw new Error(`There are no text source files to import${r.skipped.length ? ` (skipped ${describeSkipped(r.skipped)})` : ""}.`);
      setResult(r);
      setName(suggested.slice(0, 80));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const create = async () => {
    if (!result) return;
    setBusy("saving");
    setError(null);
    try {
      const p = await createProject(name.trim() || "Imported project", undefined, workspace?.role === "owner" ? workspaceId : undefined);
      await api(`/projects/${p.projectId}/files`, { method: "PUT", body: { files: result.files, baseVersion: 0 } });
      await finish(p.projectId);
    } catch (e) {
      setError((e as Error).message);
      setBusy(null);
    }
  };

  const paths = useMemo(() => (result ? Object.keys(result.files).sort() : []), [result]);

  return (
    <div className="space-y-4">
      {error && <Alert>{error}</Alert>}
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setDrag(true);
        }}
        onDragLeave={() => setDrag(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDrag(false);
          void handle(e.dataTransfer.files);
        }}
        className={cn("rounded-2xl border-2 border-dashed p-8 text-center transition", drag ? "border-pink bg-pink/[0.05]" : "border-line bg-charcoal/60")}
      >
        {busy === "reading" ? (
          <div className="flex flex-col items-center gap-3 py-4 text-sm text-slate">
            <Spinner /> Reading files…
          </div>
        ) : (
          <>
            <Upload className="mx-auto size-8 text-pink" />
            <p className="mt-3 font-medium text-white">Drop a .zip, a folder or files here</p>
            <p className="mt-1 text-sm text-slate">or choose them from your device</p>
            <div className="mt-5 flex flex-wrap justify-center gap-2">
              <button type="button" className="btn-outline px-4 py-2" onClick={() => zipInput.current?.click()}>
                <FileArchive className="size-4" /> Zip file
              </button>
              <button type="button" className="btn-outline px-4 py-2" onClick={() => folderInput.current?.click()}>
                <FolderOpen className="size-4" /> Folder
              </button>
              <button type="button" className="btn-outline px-4 py-2" onClick={() => filesInput.current?.click()}>
                <Upload className="size-4" /> Files
              </button>
            </div>
          </>
        )}
        <input ref={zipInput} type="file" accept=".zip,application/zip" hidden onChange={(e) => void handle(e.target.files)} />
        <input ref={folderInput} type="file" hidden multiple {...({ webkitdirectory: "", directory: "" } as Record<string, string>)} onChange={(e) => void handle(e.target.files)} />
        <input ref={filesInput} type="file" hidden multiple onChange={(e) => void handle(e.target.files)} />
      </div>

      {result && (
        <section className="card space-y-4 p-5">
          <div>
            <h2 className="font-semibold text-white">Ready to import {paths.length} files</h2>
            <p className="mt-1 text-sm text-slate">
              {(result.totalBytes / 1024).toFixed(0)} KB of source.{result.skipped.length ? ` Skipped ${describeSkipped(result.skipped)}.` : ""}
            </p>
          </div>
          <ul className="max-h-56 overflow-y-auto rounded-xl border border-line-soft bg-obsidian p-3 font-mono text-xs text-slate-2">
            {paths.slice(0, 300).map((p) => (
              <li key={p} className="truncate py-0.5">
                {p}
              </li>
            ))}
          </ul>
          <Input label="Project name" maxLength={80} value={name} onChange={(e) => setName(e.target.value)} />
          <div className="flex flex-wrap gap-2">
            <button type="button" disabled={busy !== null} onClick={() => void create()} className="btn-primary px-5 py-2.5">
              {busy === "saving" && <Loader2 className="size-4 animate-spin" />} Create project
            </button>
            <button type="button" disabled={busy !== null} onClick={() => setResult(null)} className="btn-ghost px-4 py-2.5">
              Choose different files
            </button>
          </div>
        </section>
      )}
      <ImportRules />
    </div>
  );
}

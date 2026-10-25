"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { FileArchive, FolderOpen, Globe, Loader2, Lock, Search, Upload } from "lucide-react";
import { unzipSync } from "fflate";
import { describeSkipped, MAX_IMPORT_ARCHIVE_BYTES, parseRepoRef, selectImportFiles, type ImportEntry, type ImportResult } from "@codaq/core";
import { Alert, cn, Input, Spinner } from "@codaq/ui";
import { useSession } from "@/components/app/session";
import { createProject } from "@/components/app/new-project";
import { GitConnect } from "@/components/app/git-connect";
import { GitHostIcon } from "@/components/app/git-icons";
import { api } from "@/lib/api";
import { GIT_INFO, importApi, integrationsApi, startGitSignIn, type Connected, type GitHost, type RepoSummary } from "@/lib/integrations";
import { timeAgo } from "@/lib/time";

type Source = GitHost | "upload";
const SOURCES: { id: Source; label: string }[] = [
  { id: "github", label: "GitHub" },
  { id: "gitlab", label: "GitLab" },
  { id: "upload", label: "Upload files" },
];

export default function ImportPage() {
  const params = useSearchParams();
  const router = useRouter();
  const source = (SOURCES.some((s) => s.id === params.get("from")) ? params.get("from") : "github") as Source;
  const [connected, setConnected] = useState<Connected[] | null>(null);

  const loadConnections = useCallback(async () => {
    setConnected((await integrationsApi.list().catch(() => ({ connected: [] as Connected[] }))).connected);
  }, []);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void loadConnections();
  }, [loadConnections]);

  return (
    <div className="mx-auto max-w-3xl px-5 pt-8 pb-16 lg:pt-12">
      <h1 className="text-2xl font-bold text-white">Import a project</h1>
      <p className="mt-1 text-sm text-slate">Bring existing code into Codaq from GitHub, GitLab or your computer, then keep building it with the agent.</p>

      <div role="tablist" aria-label="Import from" className="mt-6 flex gap-1 rounded-xl border border-line bg-charcoal p-1">
        {SOURCES.map((s) => (
          <button
            key={s.id}
            role="tab"
            type="button"
            aria-selected={source === s.id}
            onClick={() => router.replace(`/import?from=${s.id}`)}
            className={cn(
              "flex flex-1 items-center justify-center gap-2 rounded-lg px-3 py-2 text-sm font-medium transition",
              source === s.id ? "bg-white/[0.09] text-white" : "text-slate hover:text-white",
            )}
          >
            {s.id === "upload" ? <Upload className="size-4" /> : <GitHostIcon host={s.id} className="size-4" />}
            <span className={s.id === "upload" ? "hidden sm:inline" : ""}>{s.label}</span>
            {s.id === "upload" && <span className="sm:hidden">Upload</span>}
          </button>
        ))}
      </div>

      <div className="mt-6">
        {source === "upload" ? (
          <UploadImport />
        ) : connected === null ? (
          <div className="flex justify-center py-12">
            <Spinner />
          </div>
        ) : (
          <GitImport key={source} host={source} connected={connected.find((c) => c.provider === source)} onConnectionChange={loadConnections} />
        )}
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

function GitImport({ host, connected, onConnectionChange }: { host: GitHost; connected?: Connected; onConnectionChange: () => Promise<void> }) {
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
      .catch((e) => alive && setRepoError((e as Error).message));
    return () => {
      alive = false;
    };
  }, [connected, host]);

  const run = async (repo: string, ref?: string) => {
    setBusy(repo);
    setError(null);
    setDone(null);
    try {
      const r = await importApi.fromGit({ provider: host, repo, ref: ref || undefined });
      setDone(`Imported ${r.imported} files from ${r.source.repo}${r.skippedCount ? `. Skipped ${r.skippedSummary}.` : "."} Opening the project…`);
      await finish(r.project.projectId);
    } catch (e) {
      setError((e as Error).message);
      setBusy(null);
    }
  };

  const parsed = url.trim() ? parseRepoRef(url, host) : null;
  const wrongHost = parsed && parsed.host !== host;
  const shown = (repos ?? []).filter((r) => r.fullName.toLowerCase().includes(filter.toLowerCase()));

  return (
    <div className="space-y-6">
      {error && <Alert>{error}</Alert>}
      {done && <Alert kind="success">{done}</Alert>}

      <section className="card p-5">
        <h2 className="flex items-center gap-2 font-semibold text-white">
          <GitHostIcon host={host} className="size-5" /> Your {info.label} repositories
        </h2>
        <p className="mt-1 text-sm text-slate">{info.summary}</p>
        <div className="mt-4">
          <GitConnect host={host} connected={connected} onChange={onConnectionChange} />
        </div>
        {connected && (
          <div className="mt-4">
            {repoError ? (
              <Alert>{repoError}</Alert>
            ) : repos === null ? (
              <div className="flex justify-center py-8">
                <Spinner />
              </div>
            ) : repos.length === 0 ? (
              <div className="py-6 text-center text-sm text-slate">
                <p>{needsInstall ? "Choose which repositories Codaq can work on." : "No repositories found for this account."}</p>
                {host === "github" && connected?.authType === "oauth" && (
                  <button type="button" className="btn-primary mt-3 px-4 py-2" onClick={() => void startGitSignIn("github", { install: true })}>
                    <GitHostIcon host="github" className="size-4" /> Choose repositories on GitHub
                  </button>
                )}
              </div>
            ) : (
              <>
                <div className="relative">
                  <Search className="absolute top-1/2 left-3 size-4 -translate-y-1/2 text-slate" />
                  <input
                    value={filter}
                    onChange={(e) => setFilter(e.target.value)}
                    placeholder="Search repositories"
                    aria-label="Search repositories"
                    className="w-full rounded-xl border border-line bg-obsidian py-2.5 pr-3 pl-9 text-base text-white outline-none focus:border-pink/60 sm:text-sm"
                  />
                </div>
                <ul className="mt-3 max-h-[26rem] divide-y divide-line-soft overflow-y-auto rounded-xl border border-line-soft">
                  {shown.map((r) => (
                    <li key={r.fullName} className="flex items-center gap-3 bg-charcoal px-4 py-3">
                      {r.private ? <Lock className="size-4 shrink-0 text-slate" aria-label="Private" /> : <Globe className="size-4 shrink-0 text-slate" aria-label="Public" />}
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-medium text-white">{r.fullName}</p>
                        <p className="truncate text-xs text-slate">
                          {r.defaultBranch} · updated {timeAgo(r.updatedAt)}
                          {r.description ? ` · ${r.description}` : ""}
                        </p>
                      </div>
                      <button type="button" disabled={busy !== null} onClick={() => void run(r.fullName)} className="btn-outline shrink-0 px-3 py-1.5 text-xs">
                        {busy === r.fullName ? <Loader2 className="size-3.5 animate-spin" /> : null} Import
                      </button>
                    </li>
                  ))}
                  {shown.length === 0 && <li className="px-4 py-6 text-center text-sm text-slate">No repositories match “{filter}”.</li>}
                </ul>
              </>
            )}
          </div>
        )}
      </section>

      <section className="card p-5">
        <h2 className="font-semibold text-white">Import by URL</h2>
        <p className="mt-1 text-sm text-slate">Any public repository works without connecting. Private ones need {info.label} connected above.</p>
        <form
          className="mt-4 space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (parsed && !wrongHost) void run(parsed.path, branch.trim() || parsed.ref);
          }}
        >
          <Input
            label="Repository"
            placeholder={host === "github" ? "https://github.com/owner/repo or owner/repo" : "https://gitlab.com/group/project"}
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            hint={url.trim() && !parsed ? "That doesn't look like a repository address." : wrongHost ? `That's a ${GIT_INFO[parsed!.host].label} address — switch to the ${GIT_INFO[parsed!.host].label} tab.` : undefined}
          />
          <Input label="Branch or tag (optional)" placeholder="Default branch" value={branch} onChange={(e) => setBranch(e.target.value)} autoCapitalize="off" spellCheck={false} />
          <button type="submit" disabled={!parsed || Boolean(wrongHost) || busy !== null} className="btn-primary px-5 py-2.5">
            {busy && busy === parsed?.path ? <Loader2 className="size-4 animate-spin" /> : <GitHostIcon host={host} className="size-4" />} Import repository
          </button>
        </form>
        <ImportRules />
      </section>
    </div>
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

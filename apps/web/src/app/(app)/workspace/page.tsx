"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  Check,
  Cloud,
  Code2,
  Columns2,
  Download,
  Eye,
  FolderTree,
  GitBranch as Github,
  Loader2,
  MessageSquare,
  Rocket,
} from "lucide-react";
import { zipSync, strToU8 } from "fflate";
import { LogoMark } from "@codaq/ui";
import { CreditBadge } from "@/components/app/credit-badge";
import { useSession } from "@/components/app/session";
import { Spinner } from "@codaq/ui";
import { AgentPanel, type Notice, type StreamState } from "@/components/workspace/agent-panel";
import { CloudTools } from "@/components/workspace/cloud-tools";
import { CodeEditor } from "@/components/workspace/code-editor";
import { FileTree } from "@/components/workspace/file-tree";
import { Preview } from "@/components/workspace/preview";
import type { ModelChoice } from "@/components/prompt/model-picker";
import { api, type Generation, type Project } from "@/lib/api";
import { takeAutostart } from "@/lib/autostart";
import { cn } from "@codaq/ui";
import { liveParse } from "@/lib/live-parse";
import { buildApp } from "@/lib/preview/build";
import { previewDocument } from "@/lib/preview/html";
import { CodaqSocket, type ServerMessage } from "@/lib/ws-client";

type FileMap = Record<string, string>;
type View = "split" | "code" | "preview";

const ERROR_MESSAGES: Record<string, Notice["kind"]> = {
  INSUFFICIENT_BALANCE: "upgrade",
  FREE_CAPACITY: "upgrade",
};

function pickDefaultFile(paths: string[]) {
  return ["src/App.jsx", "src/App.tsx", "src/main.jsx", "index.html"].find((p) => paths.includes(p)) ?? paths[0] ?? null;
}

function Workspace() {
  const params = useSearchParams();
  const router = useRouter();
  const projectId = params.get("p") ?? "";
  const { me, setBalance, refreshProjects } = useSession();

  const [project, setProject] = useState<Project | null>(null);
  const [files, setFiles] = useState<FileMap>({});
  const [generations, setGenerations] = useState<Generation[]>([]);
  const [activeFile, setActiveFile] = useState<string | null>(null);
  const [leftTab, setLeftTab] = useState<"agent" | "files">("agent");
  const [view, setView] = useState<View>("split");
  const [stream, setStream] = useState<StreamState | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saveState, setSaveState] = useState<"saved" | "saving" | "dirty">("saved");
  const [cloudOpen, setCloudOpen] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [publishError, setPublishError] = useState<string | null>(null);
  const [changed, setChanged] = useState<Set<string>>(new Set());

  const socket = useRef<CodaqSocket | null>(null);
  const streamText = useRef("");
  const streamRef = useRef<StreamState | null>(null);
  const baseFiles = useRef<FileMap>({});
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** One automatic self-healing attempt per user request (the server's loop breaker caps repeats). */
  const autoFixUsed = useRef(false);
  const sendRef = useRef<((prompt: string, model: ModelChoice, fixError?: string, auto?: boolean) => Promise<void>) | null>(null);
  // Keep a ref in sync so socket callbacks always see the latest stream state.
  const updateStream = useCallback((s: StreamState | null) => {
    streamRef.current = s;
    setStream(s);
  }, []);

  const load = useCallback(async () => {
    const [p, g] = await Promise.all([
      api<{ project: Project; files: FileMap }>(`/projects/${projectId}`),
      api<{ generations: Generation[] }>(`/projects/${projectId}/generations`),
    ]);
    setProject(p.project);
    setFiles(p.files);
    baseFiles.current = p.files;
    setGenerations(g.generations);
    setActiveFile((cur) => (cur && cur in p.files ? cur : pickDefaultFile(Object.keys(p.files))));
    return p;
  }, [projectId]);

  // ── Live stream handling ─────────────────────────────────────────────
  const onServerMessage = useCallback(
    async (m: ServerMessage) => {
      const cur = streamRef.current;
      if (!cur) return;
      if (cur.generationId && m.type !== "error" && m.generationId !== cur.generationId) return;

      if (m.type === "status") {
        updateStream({ ...cur, generationId: m.generationId, stage: m.stage, modelLabel: m.modelLabel ?? cur.modelLabel });
        return;
      }
      if (m.type === "delta") {
        streamText.current += m.text;
        const parsed = liveParse(streamText.current);
        // Show files as they are written: base files + streamed versions.
        const merged = { ...baseFiles.current, ...parsed.files };
        for (const d of parsed.deletes) delete merged[d];
        setFiles(merged);
        if (parsed.writing) setActiveFile(parsed.writing);
        setChanged(new Set(Object.keys(parsed.files)));
        updateStream({
          ...cur,
          generationId: m.generationId,
          stage: "generating",
          message: parsed.message,
          writing: parsed.writing,
          filesWritten: Object.keys(parsed.files).filter((f) => f !== parsed.writing),
          costMicro: m.costMicro,
        });
        // Live credit counter: what you had minus what this generation has cost so far.
        return;
      }
      if (m.type === "done") {
        setBalance(m.balanceMicro);
        updateStream(null);
        streamText.current = "";
        if (m.stopped === "balance") {
          setNotice({ kind: "upgrade", text: "Generation paused: balance depleted. Upgrade your plan to resume." });
        } else if (m.stopped === "limit") {
          setNotice({ kind: "info", text: "The response hit its length limit. Ask Codaq to continue to finish the remaining files." });
        }
        const fresh = await load();
        void refreshProjects();
        if (m.stopped) return;
        // Self-healing: verify the build and the security scan; fix once automatically.
        const problems = [
          ...buildApp(fresh.files).errors.map((e) => `${e.file}: ${e.message}`),
          ...(m.security?.findings ?? []).filter((f) => f.severity === "HIGH").map((f) => `${f.file}:${f.line} [security] ${f.message}`),
        ];
        if (problems.length && !autoFixUsed.current) {
          autoFixUsed.current = true;
          setNotice({ kind: "info", text: `Found ${problems.length} issue${problems.length > 1 ? "s" : ""} after the build. Fixing automatically…` });
          void sendRef.current?.("Fix these build and security issues. Find the root cause; do not change unrelated code.", "auto", problems.slice(0, 8).join("\n"), true);
        }
        return;
      }
      if (m.type === "error") {
        if (m.balanceMicro !== undefined) setBalance(m.balanceMicro);
        updateStream(null);
        streamText.current = "";
        setFiles(baseFiles.current);
        setNotice({ kind: ERROR_MESSAGES[m.code] ?? "error", text: m.message });
      }
    },
    [load, refreshProjects, setBalance, updateStream],
  );

  useEffect(() => {
    const s = new CodaqSocket();
    socket.current = s;
    const off = s.onMessage((m) => void onServerMessage(m));
    return () => {
      off();
      s.close();
    };
  }, [onServerMessage]);

  const send = useCallback(
    async (prompt: string, model: ModelChoice, fixError?: string, auto = false) => {
      if (streamRef.current) return;
      if (!auto) {
        autoFixUsed.current = false;
        setNotice(null);
      }
      if (me.balanceMicro < 100_000) {
        setNotice({ kind: "upgrade", text: "You're out of credits. Upgrade your plan to keep building." });
        return;
      }
      streamText.current = "";
      // An automatic fix starts from the freshly loaded files (load() already set them).
      if (!auto) baseFiles.current = files;
      const s: StreamState = { generationId: null, stage: "connecting", message: "", writing: null, filesWritten: [], costMicro: 0, prompt };
      updateStream(s);
      setLeftTab("agent");
      try {
        await socket.current!.send({ action: "generate", projectId, prompt, model, fixError });
      } catch (e) {
        updateStream(null);
        setNotice({ kind: "error", text: (e as Error).message });
      }
    },
    [files, me.balanceMicro, projectId, updateStream],
  );
  useEffect(() => {
    sendRef.current = send;
  }, [send]);

  // ── Initial load + autostart from dashboard ──────────────────────────
  useEffect(() => {
    if (!projectId) {
      router.replace("/home");
      return;
    }
    let started = false;
    // State updates happen after the request resolves (not synchronously).
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load()
      .then(() => {
        const auto = takeAutostart(projectId);
        if (auto && !started) {
          started = true;
          void send(auto.prompt, auto.model as ModelChoice);
        }
      })
      .catch((e) => setLoadError((e as Error).message));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId]);

  // ── Manual edits: debounced autosave ─────────────────────────────────
  const onEdit = (value: string) => {
    if (!activeFile || stream) return;
    const next = { ...files, [activeFile]: value };
    setFiles(next);
    setSaveState("dirty");
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(async () => {
      setSaveState("saving");
      try {
        await api(`/projects/${projectId}/files`, { method: "PUT", body: { files: next } });
        baseFiles.current = next;
        setSaveState("saved");
      } catch (e) {
        setSaveState("dirty");
        setNotice({ kind: "error", text: `Couldn't save: ${(e as Error).message}` });
      }
    }, 1200);
  };

  const download = () => {
    const zip = zipSync(Object.fromEntries(Object.entries(files).map(([p, c]) => [p, strToU8(c)])), { level: 6 });
    const url = URL.createObjectURL(new Blob([zip as BlobPart], { type: "application/zip" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `${(project?.name ?? "codaq-app").replace(/[^\w-]+/g, "-").toLowerCase()}.zip`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const publish = async () => {
    setPublishing(true);
    setPublishError(null);
    try {
      const build = buildApp(files);
      if (build.errors.length) throw new Error(`Fix build errors first: ${build.errors[0]!.file}: ${build.errors[0]!.message}`);
      const html = previewDocument(build, { reportErrors: false });
      const r = await api<{ url: string }>(`/projects/${projectId}/publish`, { body: { html } });
      setProject((p) => (p ? { ...p, publishedUrl: r.url } : p));
      void refreshProjects();
    } catch (e) {
      setPublishError((e as Error).message);
    } finally {
      setPublishing(false);
    }
  };

  const restore = async (index: number) => {
    const g = generations[index];
    if (!g?.version || stream) return;
    if (!confirm("Restore the project to this point? Later changes stay in history and can be restored again.")) return;
    await api(`/projects/${projectId}/restore/${g.version}`, { method: "POST" });
    await load();
  };

  const paths = useMemo(() => Object.keys(files).sort(), [files]);
  const liveBalance = Math.max(0, me.balanceMicro - (stream?.costMicro ?? 0));

  if (loadError) {
    return (
      <div className="flex h-dvh flex-col items-center justify-center gap-4 text-center">
        <p className="text-sm text-slate">{loadError}</p>
        <Link href="/home" className="btn-outline">
          Back to dashboard
        </Link>
      </div>
    );
  }
  if (!project) {
    return (
      <div className="flex h-dvh items-center justify-center">
        <Spinner className="size-7" />
      </div>
    );
  }

  return (
    <div className="flex h-dvh flex-col bg-obsidian">
      {/* Top bar */}
      <header className="flex h-12 shrink-0 items-center gap-2 border-b border-line-soft bg-charcoal px-2 sm:px-3">
        <Link href="/home" className="btn-ghost p-1.5" aria-label="Back to dashboard">
          <ArrowLeft className="size-4" />
        </Link>
        <LogoMark className="hidden size-6 sm:block" glow={false} />
        <h1 className="max-w-[30vw] truncate text-sm font-medium text-white">{project.name}</h1>
        <span className="hidden text-xs text-slate md:inline">
          {stream ? (
            <span className="inline-flex items-center gap-1 text-pink">
              <Loader2 className="size-3 animate-spin" /> Generating
            </span>
          ) : saveState === "saved" ? (
            <span className="inline-flex items-center gap-1">
              <Check className="size-3" /> Saved · v{project.version}
            </span>
          ) : saveState === "saving" ? (
            "Saving…"
          ) : (
            "Unsaved changes"
          )}
        </span>

        <div className="mx-auto hidden items-center rounded-lg border border-line-soft bg-obsidian p-0.5 md:flex" role="tablist" aria-label="Layout">
          {([
            ["code", Code2, "Code"],
            ["split", Columns2, "Split"],
            ["preview", Eye, "Preview"],
          ] as const).map(([v, Icon, label]) => (
            <button
              key={v}
              type="button"
              role="tab"
              aria-selected={view === v}
              onClick={() => setView(v)}
              className={cn("flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs transition", view === v ? "bg-white/[0.08] text-white" : "text-slate hover:text-white")}
            >
              <Icon className="size-3.5" /> {label}
            </button>
          ))}
        </div>

        <div className="ml-auto flex items-center gap-1.5">
          <CreditBadge balanceMicro={liveBalance} totalMicro={me.periodCreditsMicro} live={Boolean(stream)} className="hidden sm:inline-flex" />
          <button type="button" className="btn-ghost hidden p-2 lg:inline-flex" disabled title="GitHub sync is coming soon" aria-label="Push to GitHub (coming soon)">
            <Github className="size-4" />
          </button>
          <button type="button" onClick={download} disabled={paths.length === 0} className="btn-ghost p-2" title="Download ZIP" aria-label="Download ZIP">
            <Download className="size-4" />
          </button>
          <button type="button" onClick={() => setCloudOpen(true)} className="btn-outline hidden px-3 py-1.5 text-xs sm:inline-flex">
            <Cloud className="size-3.5" /> Cloud
          </button>
          <button type="button" onClick={() => setCloudOpen(true)} disabled={paths.length === 0} className="btn-primary px-3 py-1.5 text-xs">
            <Rocket className="size-3.5" /> Publish
          </button>
        </div>
      </header>

      <div className="flex min-h-0 flex-1">
        {/* Left panel */}
        <aside className="flex w-[300px] shrink-0 flex-col border-r border-line-soft bg-charcoal xl:w-[340px]">
          <div className="flex border-b border-line-soft p-1">
            {([
              ["agent", MessageSquare, "Agent"],
              ["files", FolderTree, `Files (${paths.length})`],
            ] as const).map(([t, Icon, label]) => (
              <button
                key={t}
                type="button"
                onClick={() => setLeftTab(t)}
                className={cn("flex flex-1 items-center justify-center gap-1.5 rounded-md py-1.5 text-xs transition", leftTab === t ? "bg-white/[0.06] text-white" : "text-slate hover:text-white")}
              >
                <Icon className={cn("size-3.5", leftTab === t && "text-pink")} /> {label}
              </button>
            ))}
          </div>
          <div className="min-h-0 flex-1">
            {leftTab === "agent" ? (
              <AgentPanel
                generations={generations}
                stream={stream}
                notice={notice}
                disabled={me.status !== "ACTIVE"}
                onSend={(p, m) => void send(p, m)}
                onStop={() => {
                  const id = streamRef.current?.generationId;
                  if (id) void socket.current?.send({ action: "stop", generationId: id });
                }}
                onRestore={(i) => void restore(i)}
              />
            ) : (
              <div className="h-full overflow-y-auto">
                <FileTree paths={paths} active={activeFile} onOpen={(p) => { setActiveFile(p); if (view === "preview") setView("split"); }} changed={changed} writing={stream?.writing ?? null} />
              </div>
            )}
          </div>
        </aside>

        {/* Editor */}
        {view !== "preview" && (
          <section className={cn("flex min-w-0 flex-col border-r border-line-soft", view === "split" ? "flex-1" : "flex-[2]")}>
            <div className="flex h-9 shrink-0 items-center gap-2 border-b border-line-soft px-3 text-xs">
              <span className="truncate font-mono text-slate-2">{activeFile ?? "No file selected"}</span>
              {stream?.writing === activeFile && activeFile && <span className="text-pink">writing…</span>}
            </div>
            <div className="min-h-0 flex-1">
              {activeFile ? (
                <CodeEditor path={activeFile} value={files[activeFile] ?? ""} onChange={onEdit} readOnly={Boolean(stream)} />
              ) : (
                <div className="flex h-full items-center justify-center text-sm text-slate">Select a file to view its code.</div>
              )}
            </div>
          </section>
        )}

        {/* Preview */}
        {view !== "code" && (
          <section className="min-w-0 flex-1">
            <Preview
              files={files}
              paused={Boolean(stream)}
              onFix={(err) => void send("Fix the errors shown in the preview so the app runs correctly.", "auto", err)}
            />
          </section>
        )}
      </div>

      <CloudTools
        open={cloudOpen}
        onClose={() => setCloudOpen(false)}
        project={project}
        generations={generations}
        publishing={publishing}
        publishError={publishError}
        onPublish={() => void publish()}
      />
    </div>
  );
}

export default function WorkspacePage() {
  return (
    <Suspense
      fallback={
        <div className="flex h-dvh items-center justify-center">
          <Spinner className="size-7" />
        </div>
      }
    >
      <Workspace />
    </Suspense>
  );
}

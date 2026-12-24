"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, Bug, Check, Code2, Download, Eye, Frame, GitPullRequest, Loader2, MessageSquare, MousePointer2, Redo2, Rocket, Stethoscope, TerminalSquare, Undo2, UploadCloud, Wrench } from "lucide-react";
import { agentRequestFor, applyVisualPatches, findNode, parseNodeId, VisualHistory, type PreviewSelection, type VisualPatch } from "@codaq/core/visual";
import { VisualInspector, type InspectorEdit } from "@/components/workspace/visual-inspector";
import { FigmaImportDialog } from "@/components/workspace/figma-import";
import { DraftsBanner } from "@/components/workspace/drafts-banner";
import { ProjectCheck } from "@/components/workspace/project-check";
import { RepoPicker } from "@/components/workspace/repo-picker";
import { importApi } from "@/lib/integrations";
import { desktopNotify, playChime } from "@/lib/notify-prefs";
import { zipSync, strToU8 } from "fflate";
import { cn, LogoMark, Select, Spinner } from "@codaq/ui";
import { CreditBadge } from "@/components/app/credit-badge";
import { useSession } from "@/components/app/session";
import { AgentPanel, type Notice, type PendingDetails, type PendingPermission, type PendingQuestion, type PendingSecret, type SteerItem, type StreamState } from "@/components/workspace/agent-panel";
import { BusinessBanner } from "@/components/workspace/business-banner";
import { useAutonomy, useAutonomyChosen, useAutoPreview, useModelChoice, usePlanDefault, useSendBehavior } from "@/lib/agent-prefs";
import { chooseAutonomy } from "@/components/app/autonomy-choice";
import dynamic from "next/dynamic";
// Loaded when first opened: keeps the editor's first load small on slow networks.
const CodeEditor = dynamic(() => import("@/components/workspace/code-editor").then((m) => m.CodeEditor), { ssr: false });
const CloudTools = dynamic(() => import("@/components/workspace/cloud-tools").then((m) => m.CloudTools), { ssr: false });
import { FileTree } from "@/components/workspace/file-tree";
import { Preview } from "@/components/workspace/preview";
import { RunConsole } from "@/components/workspace/run-console";
import type { ModelChoice } from "@/components/prompt/model-picker";
import { api, ApiError, drafts as draftsApi, type DraftMeta, type Generation, type Project, type SecurityBlockedDetails } from "@/lib/api";
import { takeAutostart } from "@/lib/autostart";
import { liveParse } from "@/lib/live-parse";
import { useBack } from "@/lib/nav";
import { buildApp } from "@/lib/preview/build";
import { previewDocument } from "@/lib/preview/html";
import { CodaqSocket, type ServerMessage } from "@/lib/ws-client";
import { confirmDialog } from "@/components/app/confirm";
import { TaskDetails } from "@/components/workspace/task-details";
import { can, maskChatSecrets, onlySecrets, ROLE_DESCRIPTIONS, ROLE_LABELS, SECRET_REMOVED_MESSAGE } from "@codaq/core";
import { applyStep, isStopRequest, listSpecs } from "@codaq/core";

type FileMap = Record<string, string>;
/** What a message asks for: a build (false), a plan (true), a spec, or running a spec's task(s). */
type SendKind = boolean | "spec" | "specTask";
/** safeDrafts: "Keep fixing" a draft (the task starts from its files). */
type SendOpts = { draftId?: string; /** "Build this plan" with the steps the user edited. */ planSteps?: string[]; phase?: { run: number; mode: "auto" | "ask" } };
type Tab = "preview" | "code" | "console";
/** On phones only one panel is visible at a time; "chat" is the agent conversation. */
type MobilePane = "chat" | Tab;

const ERROR_MESSAGES: Record<string, Notice["kind"]> = {
  INSUFFICIENT_BALANCE: "upgrade",
  FREE_CAPACITY: "upgrade",
  AGENT_NOT_IN_PLAN: "upgrade",
  MODE_NOT_IN_PLAN: "upgrade",
  MODEL_NOT_IN_PLAN: "upgrade",
  SPENDING_CAP: "upgrade",
  NOTHING_TO_FIX: "info",
  TASK_RUNNING: "info",
  SECRET_REMOVED: "info",
};

/** What GET /projects/{id} says about a task running on the project right now. */
interface ActiveTask {
  generationId: string;
  prompt: string;
  startedAt: string;
}

const emptyStream = (prompt: string, generationId: string | null = null): StreamState => ({
  generationId,
  stage: generationId ? "generating" : "connecting",
  prompt,
  plan: [],
  message: "",
  writing: null,
  filesWritten: [],
  created: [],
  summarizing: false,
  costMicro: 0,
  timeline: [],
});

function pickDefaultFile(paths: string[]) {
  return ["src/App.jsx", "src/App.tsx", "src/main.jsx", "index.html"].find((p) => paths.includes(p)) ?? paths[0] ?? null;
}

function Workspace() {
  const params = useSearchParams();
  const router = useRouter();
  const goBack = useBack("/home");
  const projectId = params.get("p") ?? "";
  const { me, setBalance, refresh, refreshProjects } = useSession();

  const [project, setProject] = useState<Project | null>(null);
  const [files, setFiles] = useState<FileMap>({});
  const filesRef = useRef<FileMap>({});
  useEffect(() => {
    filesRef.current = files;
  }, [files]);
  const projectVersion = useRef<number | undefined>(undefined);
  const [generations, setGenerations] = useState<Generation[]>([]);
  const [activeFile, setActiveFile] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>("preview");
  const [mobilePane, setMobilePane] = useState<MobilePane>("chat");
  /** Switches the visible panel on both layouts (desktop tabs and the phone tab bar). */
  const show = useCallback((pane: MobilePane) => {
    setMobilePane(pane);
    if (pane !== "chat") setTab(pane);
  }, []);
  const [stream, setStream] = useState<StreamState | null>(null);
  // Talking to the running task: messages sent mid-task, and what it's waiting on.
  const [steers, setSteers] = useState<SteerItem[]>([]);
  const steersRef = useRef<SteerItem[]>([]);
  const [permission, setPermission] = useState<PendingPermission | null>(null);
  const [question, setQuestion] = useState<PendingQuestion | null>(null);
  const [bizDetails, setBizDetails] = useState<PendingDetails | null>(null);
  const [secret, setSecret] = useState<PendingSecret | null>(null);
  const [autonomy, setAutonomy] = useAutonomy();
  const autonomyRef = useRef(autonomy);
  // Ask first / Autonomous and Plan mode are paid features (the server enforces it too).
  const paid = me.plan !== "FREE";
  const autonomyChosen = useAutonomyChosen();
  const [planDefault, setPlanDefault] = usePlanDefault();
  const [sendBehavior] = useSendBehavior();
  const [autoPreview] = useAutoPreview();
  const [model, setModel] = useModelChoice();
  const modelRef = useRef(model);
  useEffect(() => {
    autonomyRef.current = autonomy;
    modelRef.current = model;
  }, [autonomy, model]);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [repoPicker, setRepoPicker] = useState(false);
  const [checkOpen, setCheckOpen] = useState(false);
  const byokNoticeRef = useRef(false);
  const [pushing, setPushing] = useState(false);
  /** The dashboard's first message while the project loads, so the chat never flashes empty. */
  const [starting, setStarting] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saveState, setSaveState] = useState<"saved" | "saving" | "dirty">("saved");
  const [cloudOpen, setCloudOpen] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [publishError, setPublishError] = useState<string | null>(null);
  /** Publish refused by the security gate: the findings that block it. */
  const [publishBlocked, setPublishBlocked] = useState<SecurityBlockedDetails | null>(null);
  const [changed, setChanged] = useState<Set<string>>(new Set());
  /** Files as they were when the current generation started (render-safe copy of baseFiles). */
  const [streamBase, setStreamBase] = useState<FileMap>({});

  const socket = useRef<CodaqSocket | null>(null);
  const streamText = useRef("");
  const streamRef = useRef<StreamState | null>(null);
  const baseFiles = useRef<FileMap>({});
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** One automatic self-healing attempt per user request (the server's loop breaker caps repeats). */
  const autoFixUsed = useRef(false);
  /** True between a finished build and the preview reporting whether it runs. */
  const awaitingCheck = useRef(false);
  const autoFixRef = useRef<((problems: string[]) => void) | null>(null);
  const sendRef = useRef<((prompt: string, model: ModelChoice, fixError?: string, auto?: boolean, securityFix?: boolean, plan?: SendKind, attachments?: string[], planFrom?: string, opts?: SendOpts) => Promise<void>) | null>(null);
  /** Plan mode: the next message gets a plan to approve instead of a build. */
  const [planMode, setPlanModeRaw] = useState(() => paid && planDefault);
  /** Spec mode: the next message gets a spec (requirements, design, tasks) instead of a build. */
  const [specMode, setSpecModeRaw] = useState(false);
  // One or the other: a spec already contains its plan.
  const setPlanMode = useCallback((on: boolean) => {
    setPlanModeRaw(on);
    if (on) setSpecModeRaw(false);
  }, []);
  const setSpecMode = useCallback((on: boolean) => {
    setSpecModeRaw(on);
    if (on) setPlanModeRaw(false);
  }, []);
  /** The finished task whose Details are open. */
  const [details, setDetails] = useState<Generation | null>(null);
  // Keep a ref in sync so socket callbacks always see the latest stream state.
  const updateSteers = useCallback((next: SteerItem[]) => {
    steersRef.current = next;
    setSteers(next);
  }, []);
  /** Sends queued mid-task messages once the task is known to be an agent task with an id. */
  const flushSteers = useCallback(
    (generationId: string) => {
      const queued = steersRef.current.filter((m) => m.status === "queued");
      if (!queued.length) return;
      for (const m of queued) void socket.current?.send({ action: "steer", generationId, clientId: m.id, text: m.text });
      updateSteers(steersRef.current.map((m) => (m.status === "queued" ? { ...m, status: "sent" } : m)));
    },
    [updateSteers],
  );

  const updateStream = useCallback((s: StreamState | null) => {
    streamRef.current = s;
    setStream(s);
  }, []);

  /** When the last event of the running task arrived (the watchdog checks on silent tasks). */
  const lastEvent = useRef(0);
  useEffect(() => {
    projectVersion.current = project?.version;
  }, [project?.version]);

  // ── Visual editing (capability visualEditor) ────────────────────────
  const [visualMode, setVisualMode] = useState(false);
  /** The selected element (data-codaq-loc) and the exact files the preview was built from. */
  const [selection, setSelection] = useState<{ id: string; chain: string[]; builtFrom: FileMap } | null>(null);
  const visualHistory = useRef(new VisualHistory(50));
  const [historyState, setHistoryState] = useState({ canUndo: false, canRedo: false });
  const syncHistory = () => setHistoryState({ canUndo: visualHistory.current.canUndo, canRedo: visualHistory.current.canRedo });
  const [figmaOpen, setFigmaOpen] = useState(false);

  // ── Drafts, live edits and the live preview (capabilities safeDrafts, liveEdits, livePreview) ──
  const caps = me.capabilities ?? {};
  const capsRef = useRef(caps);
  useEffect(() => {
    capsRef.current = caps;
  });
  /** Work kept aside instead of replacing the current version. */
  const [draftList, setDraftList] = useState<DraftMeta[]>([]);
  /** The draft whose files the preview shows instead of the current version. */
  const [draftView, setDraftView] = useState<{ draftId: string; files: FileMap } | null>(null);
  const [draftBusy, setDraftBusy] = useState<string | null>(null);
  /** The running task's latest checkpoint that builds (the preview follows it while the task works). */
  const [liveFiles, setLiveFiles] = useState<FileMap | null>(null);
  const liveSeq = useRef(0);
  /** Files the user edited while a task runs, and what each was before their first edit. */
  const userEdits = useRef<FileMap>({});
  const userEditBase = useRef<Record<string, string | undefined>>({});
  /** Saves a pending editor change at once (before loading what a task saved, so it's never lost). */
  const flushRef = useRef<() => Promise<void>>(async () => undefined);
  const refreshDrafts = useCallback(async () => {
    if (!capsRef.current.safeDrafts) return;
    const r = await draftsApi.list(projectId).catch(() => null);
    if (r) setDraftList(r.drafts);
  }, [projectId]);

  const load = useCallback(async () => {
    const [p, g] = await Promise.all([
      api<{ project: Project; files: FileMap; active?: ActiveTask }>(`/projects/${projectId}`),
      api<{ generations: Generation[] }>(`/projects/${projectId}/generations`),
    ]);
    setProject(p.project);
    setFiles(p.files);
    baseFiles.current = p.files;
    setGenerations(g.generations);
    setActiveFile((cur) => (cur && cur in p.files ? cur : pickDefaultFile(Object.keys(p.files))));
    void refreshDrafts();
    return p;
  }, [projectId, refreshDrafts]);

  // ── Live stream handling ─────────────────────────────────────────────
  /** Rebuilds the live view from the server's snapshot of a task that is still running. */
  const resumeFrom = useCallback(
    (m: Extract<ServerMessage, { type: "resume" }>) => {
      const cur = streamRef.current;
      if (cur?.generationId && cur.generationId !== m.generationId) return; // this tab runs another task
      if (!cur) {
        baseFiles.current = filesRef.current;
        setStreamBase(baseFiles.current);
      }
      // The snapshot is the whole feed so far: it replaces what this tab had (it may have missed some).
      if (m.transcript.length >= streamText.current.length || !cur) streamText.current = m.transcript;
      const mode = m.mode ?? cur?.mode;
      const base = cur ?? emptyStream(m.prompt, m.generationId);
      if (mode === "chat") {
        updateStream({ ...base, prompt: m.prompt || base.prompt, generationId: m.generationId, stage: "generating", mode, modelLabel: m.modelLabel ?? base.modelLabel, message: streamText.current });
      } else {
        const parsed = liveParse(streamText.current);
        updateStream({ ...base, prompt: m.prompt || base.prompt, generationId: m.generationId, stage: m.stage === "routing" ? "routing" : "generating", mode, modelLabel: m.modelLabel ?? base.modelLabel, plan: parsed.plan, message: parsed.message, summarizing: parsed.summarizing, timeline: m.timeline && m.timeline.length >= (base.timeline?.length ?? 0) ? m.timeline : (base.timeline ?? []) });
      }
      for (const r of m.pending) {
        if (r.type === "permission_request") setPermission({ requestId: String(r.requestId), kind: String(r.kind), title: String(r.title), detail: String(r.detail), expiresAt: String(r.expiresAt) });
        if (r.type === "question") setQuestion({ requestId: String(r.requestId), question: String(r.question), options: (r.options as string[]) ?? [], expiresAt: String(r.expiresAt) });
        if (r.type === "details_request") setBizDetails({ requestId: String(r.requestId), fields: (r.fields as PendingDetails["fields"]) ?? [], seconds: Number(r.seconds) || 15, expiresAt: String(r.expiresAt) });
        if (r.type === "secret_request") setSecret({ requestId: String(r.requestId), name: String(r.name), description: String(r.description), link: r.link as string | undefined, expiresAt: String(r.expiresAt) });
      }
      setStarting(null);
    },
    [updateStream],
  );

  /** A task ended: its live preview and the user's live edits (saved by now) are done with. */
  const endLiveTask = useCallback(() => {
    setLiveFiles(null);
    liveSeq.current = 0;
    userEdits.current = {};
    userEditBase.current = {};
  }, []);

  /** The task ended while this tab wasn't listening: show the saved result. */
  const settleMissed = useCallback(async () => {
    const cur = streamRef.current;
    if (!cur?.generationId) return;
    try {
      await flushRef.current();
      await load();
    } finally {
      if (streamRef.current?.generationId === cur.generationId) {
        endLiveTask();
        updateStream(null);
        streamText.current = "";
        setPermission(null);
        setQuestion(null);
        setBizDetails(null);
        setSecret(null);
        updateSteers([]);
      }
      void refreshProjects();
      void refresh();
    }
  }, [load, refresh, refreshProjects, updateStream, updateSteers, endLiveTask]);

  const onServerMessage = useCallback(
    async (m: ServerMessage) => {
      if (m.type === "resume") {
        if (m.projectId === projectId) resumeFrom(m);
        return;
      }
      if (m.type === "idle") {
        // Nothing runs on the project. If this tab still shows a task that had started, it ended.
        if (m.projectId === projectId && streamRef.current?.generationId) void settleMissed();
        return;
      }
      const cur = streamRef.current;
      if (!cur) return;
      lastEvent.current = Date.now();
      if (cur.generationId && m.type !== "error" && m.generationId !== cur.generationId) return;

      if (m.type === "notice" && m.requestId) {
        // About the key box (expired, couldn't save…): shown in the box, so the user can retry.
        const { requestId, message } = m;
        setSecret((s) => (s && s.requestId === requestId ? { ...s, sending: false, error: message } : s));
        return;
      }
      if (m.type === "notice") {
        setNotice({ kind: "info", text: m.message });
        return;
      }
      if (m.type === "status") {
        const mode = m.mode ?? cur.mode;
        updateStream({ ...cur, generationId: m.generationId, stage: m.stage, mode, modelLabel: m.modelLabel ?? cur.modelLabel });
        // Stop pressed before the task had an id: send it now.
        if (cur.stopping && !cur.generationId) void socket.current?.send({ action: "stop", generationId: m.generationId }).catch(() => undefined);
        if (mode === "agent") flushSteers(m.generationId);
        return;
      }
      if (m.type === "step") {
        if (m.generationId === cur.generationId || !cur.generationId) updateStream({ ...cur, generationId: m.generationId, stage: "generating", timeline: applyStep(cur.timeline ?? [], m.step) });
        return;
      }
      if (m.type === "stop_ack") {
        if (m.generationId === cur.generationId) updateStream({ ...cur, stopping: true });
        return;
      }
      if (m.type === "steer_ack") {
        updateSteers(steersRef.current.map((x) => (m.ids.includes(x.id) ? { ...x, status: "applied" } : x)));
        return;
      }
      // The agent needs the person: a chime (if on) and a browser notification when the tab is hidden.
      if (m.type === "permission_request" || m.type === "question" || m.type === "secret_request" || m.type === "details_request") {
        playChime();
        desktopNotify(
          m.type === "question" ? "Codaq has a question" : m.type === "secret_request" ? "Codaq needs a key" : m.type === "details_request" ? "Codaq needs your business details" : "Codaq needs your permission",
          "Open Codaq to answer so the agent can keep working.",
          `${location.pathname}${location.search}`,
        );
      }
      if (m.type === "done") desktopNotify("Codaq finished", (m.message || "Your changes are ready to look at.").replace(/<\/?summary>/g, "").trim(), `${location.pathname}${location.search}`);
      // The customer's own API key was refused (out of credit, revoked): offer Codaq's models right here.
      if (m.type === "byok_problem") {
        byokNoticeRef.current = true;
        const prompt = streamRef.current?.prompt;
        setNotice({
          kind: "error",
          text: m.message,
          action: {
            label: prompt ? "Use Codaq's models and try again" : "Use Codaq's models",
            onClick: () => {
              setModel("auto");
              setNotice(null);
              if (prompt) setTimeout(() => void sendRef.current?.(prompt, "auto"), 0);
            },
          },
        });
        return;
      }
      if (m.type === "permission_request") {
        setPermission({ requestId: m.requestId, kind: m.kind, title: m.title, detail: m.detail, expiresAt: m.expiresAt });
        return;
      }
      if (m.type === "permission_resolved") {
        setPermission((p) => (p?.requestId === m.requestId ? null : p));
        return;
      }
      if (m.type === "secret_request") {
        setSecret({ requestId: m.requestId, name: m.name, description: m.description, link: m.link, expiresAt: m.expiresAt });
        return;
      }
      if (m.type === "secret_resolved") {
        setSecret((s) => (s?.requestId === m.requestId ? null : s));
        return;
      }
      if (m.type === "details_request") {
        setBizDetails({ requestId: m.requestId, fields: m.fields, seconds: m.seconds, expiresAt: m.expiresAt });
        return;
      }
      if (m.type === "details_resolved") {
        setBizDetails((d) => (d?.requestId === m.requestId ? null : d));
        return;
      }
      if (m.type === "question") {
        setQuestion({ requestId: m.requestId, question: m.question, options: m.options, expiresAt: m.expiresAt });
        return;
      }
      if (m.type === "question_resolved") {
        setQuestion((q) => (q?.requestId === m.requestId ? null : q));
        return;
      }
      if (m.type === "preview_ready") {
        // The task's work so far builds: show it (fetched over HTTP; WebSocket frames are too small).
        if (!capsRef.current.livePreview || m.seq <= liveSeq.current) return;
        liveSeq.current = m.seq;
        const { seq, generationId } = m;
        void draftsApi
          .get(projectId, m.draftId)
          .then((r) => {
            if (streamRef.current?.generationId !== generationId || seq < liveSeq.current) return;
            setLiveFiles({ ...r.draft.files, ...userEdits.current });
          })
          .catch(() => undefined);
        return;
      }
      if (m.type === "delta") {
        streamText.current += m.text;
        if (cur.mode === "chat") {
          // Plain answer: stream the text, never touch files.
          updateStream({ ...cur, generationId: m.generationId, stage: "generating", message: streamText.current, costMicro: m.costMicro });
          return;
        }
        const parsed = liveParse(streamText.current);
        // Show files as they are written: base files + streamed versions.
        const merged = { ...baseFiles.current, ...parsed.files };
        for (const d of parsed.deletes) delete merged[d];
        // What the user typed while the task works stays in the editor (the task takes it in).
        Object.assign(merged, userEdits.current);
        setFiles(merged);
        if (parsed.writing) setActiveFile(parsed.writing);
        setChanged(new Set(Object.keys(parsed.files)));
        updateStream({
          ...cur,
          generationId: m.generationId,
          stage: "generating",
          plan: parsed.plan,
          message: parsed.message,
          writing: parsed.writing,
          filesWritten: Object.keys(parsed.files).filter((f) => f !== parsed.writing),
          created: Object.keys(parsed.files).filter((f) => !(f in baseFiles.current)),
          summarizing: parsed.summarizing,
          costMicro: m.costMicro,
        });
        return;
      }
      if (m.type === "done" && m.continues) {
        // A long task carries on in a new part: follow it at once (its resume fills it in), and
        // show this part's saved turn. Unread messages were handed to the next part by the server.
        setBalance(m.balanceMicro);
        setPermission(null);
        setQuestion(null);
        setBizDetails(null);
        setSecret(null);
        updateSteers([]);
        streamText.current = "";
        lastEvent.current = Date.now();
        updateStream(emptyStream(cur.prompt, m.continues.generationId));
        // The next part has its own checkpoints; the last live preview stays until its first one.
        liveSeq.current = 0;
        await flushRef.current();
        await load().catch(() => undefined);
        return;
      }
      if (m.type === "done") {
        setBalance(m.balanceMicro);
        setPermission(null);
        setQuestion(null);
        setBizDetails(null);
        setSecret(null);
        // Messages the task didn't get to (it finished first, or it was a chat reply) become the next request.
        // Only messages that never reached the task: one it received ("sent") was read at its next step,
        // even when the acknowledgement didn't arrive (re-sending it would start an unwanted task).
        const unapplied = m.stopped === "user" ? [] : steersRef.current.filter((x) => x.status === "queued" || x.status === "waiting");
        if (m.stopped === "balance") {
          setNotice({ kind: "upgrade", text: "Generation paused: balance depleted. Upgrade your plan to resume." });
        } else if (m.stopped === "limit") {
          setNotice({ kind: "info", text: "The response hit its length limit. Ask Codaq to continue to finish the remaining files." });
        }
        // The saved turn replaces the live one (the panel hides the live copy once it is there),
        // so the message never disappears in between. An edit still waiting to save goes first.
        await flushRef.current();
        await load().catch(() => undefined);
        if (streamRef.current?.generationId === m.generationId || !streamRef.current?.generationId) {
          endLiveTask();
          updateStream(null);
          streamText.current = "";
          updateSteers([]);
        }
        void refreshProjects();
        if (unapplied.length) {
          void sendRef.current?.(unapplied.map((x) => x.text).join("\n\n"), modelRef.current);
          return;
        }
        if (m.stopped || m.mode === "chat" || m.files.length === 0) return;
        // Held as a draft: the current version still works, so there is nothing to auto-fix in it.
        if (m.checks?.draft) return;
        // Self-healing: the preview reports build/runtime errors (see onProblems) and build errors
        // are fixed here, one automatic attempt per user request. Security findings are not: the
        // server already fixed what it could inside the task, for free; the rest is shown with a
        // "Fix with Codaq (free)" button instead of a surprise paid task.
        awaitingCheck.current = true;
        // Runtime errors show up within seconds of the preview loading; after that, a later
        // error belongs to the user's own testing and shouldn't trigger a surprise fix.
        window.setTimeout(() => (awaitingCheck.current = false), 20_000);
        const build = m.checks?.build.status === "failed" ? m.checks.build.errors : [];
        if (build.length) autoFixRef.current?.(build);
        return;
      }
      if (m.type === "error") {
        if (m.balanceMicro !== undefined) setBalance(m.balanceMicro);
        updateStream(null);
        setPermission(null);
        setQuestion(null);
        setBizDetails(null);
        setSecret(null);
        updateSteers([]);
        streamText.current = "";
        await flushRef.current();
        endLiveTask();
        setFiles(baseFiles.current);
        void refreshDrafts();
        // A task that crashed keeps what it wrote before (a draft, or a saved version): show it.
        if (m.code === "AGENT_ERROR") void load().catch(() => undefined);
        // A refused own key was already explained, with the switch button: keep that message.
        if (!byokNoticeRef.current) setNotice({ kind: ERROR_MESSAGES[m.code] ?? "error", text: m.message });
      }
    },
    [load, refreshProjects, setBalance, setModel, updateStream, updateSteers, flushSteers, projectId, resumeFrom, settleMissed, endLiveTask, refreshDrafts],
  );
  const onServerMessageRef = useRef(onServerMessage);
  useEffect(() => {
    onServerMessageRef.current = onServerMessage;
  }, [onServerMessage]);

  // One socket per open project, for as long as the page is open. It follows the project, so a
  // task that's running (started here, in another tab, or before the phone slept) shows up live.
  useEffect(() => {
    if (!projectId) return;
    const s = new CodaqSocket();
    socket.current = s;
    const off = s.onMessage((m) => void onServerMessageRef.current(m));
    s.watch(projectId);
    return () => {
      off();
      s.close();
    };
  }, [projectId]);

  // Watchdog: a task that has gone quiet for a while may have ended while the socket was down.
  useEffect(() => {
    const t = window.setInterval(() => {
      const cur = streamRef.current;
      if (!cur?.generationId || Date.now() - lastEvent.current < 45_000) return;
      lastEvent.current = Date.now();
      void api<{ active?: ActiveTask }>(`/projects/${projectId}`)
        .then((r) => {
          if (!r.active || r.active.generationId !== cur.generationId) void settleMissed();
          else void socket.current?.ensure();
        })
        .catch(() => undefined);
    }, 15_000);
    return () => window.clearInterval(t);
  }, [projectId, settleMissed]);

  const send = useCallback(
    async (rawPrompt: string, model: ModelChoice, fixError?: string, auto = false, securityFix = false, plan: SendKind = false, attachments?: string[], planFrom?: string, opts: SendOpts = {}) => {
      if (streamRef.current) return;
      // A pasted key never leaves the browser (the server checks again).
      if (onlySecrets(rawPrompt)) {
        setNotice({ kind: "info", text: SECRET_REMOVED_MESSAGE });
        return;
      }
      const prompt = maskChatSecrets(rawPrompt).text;
      // A paid user's first message: ask once how Codaq should work (saved; Settings changes it).
      if (paid && !autonomyChosen && !auto && !fixError && !securityFix) {
        const pick = await chooseAutonomy();
        setAutonomy(pick ?? "ask");
        autonomyRef.current = pick ?? "ask";
      }
      if (!auto) {
        autoFixUsed.current = false;
        byokNoticeRef.current = false;
        setNotice(null);
      }
      // Security fixes are free, so they run even without credit.
      if (me.balanceMicro < 100_000 && !securityFix) {
        setNotice({ kind: "upgrade", text: "You're out of credits. Upgrade your plan to keep building." });
        return;
      }
      streamText.current = "";
      endLiveTask();
      setDraftView(null);
      // An automatic fix starts from the freshly loaded files (load() already set them).
      if (!auto) baseFiles.current = files;
      setStreamBase(baseFiles.current);
      const s = emptyStream(prompt);
      lastEvent.current = Date.now();
      updateSteers([]);
      setPermission(null);
      setQuestion(null);
        setBizDetails(null);
      setSecret(null);
      updateStream(s);
      if (autoPreview) setTab("preview");
      setMobilePane("chat");
      try {
        await socket.current!.send({ action: "generate", projectId, prompt, model, fixError, autonomy: autonomyRef.current, ...(securityFix ? { securityFix: true } : {}), ...(plan === "spec" ? { spec: true } : plan === "specTask" ? { specTask: true } : plan ? { plan: true } : {}), ...(attachments?.length ? { attachments } : {}), ...(planFrom ? { planFrom } : {}), ...(planFrom && opts.planSteps?.length ? { planSteps: opts.planSteps } : {}), ...(opts.draftId ? { draftId: opts.draftId } : {}), ...(caps.buildBoard ? { board: true } : {}), ...(opts.phase ? { phase: opts.phase } : {}) });
      } catch (e) {
        updateStream(null);
        setNotice({ kind: "error", text: (e as Error).message });
      }
    },
    [files, me.balanceMicro, projectId, updateStream, updateSteers, paid, autonomyChosen, setAutonomy, autoPreview, endLiveTask, caps.buildBoard],
  );
  useEffect(() => {
    sendRef.current = send;
  }, [send]);

  /** "Fix with Codaq (free)": a server-side security-fix task that charges nothing. */
  const fixSecurity = useCallback(() => {
    setCloudOpen(false);
    setPublishBlocked(null);
    void sendRef.current?.("Fix the security problems found by the security check.", "auto", undefined, false, true);
  }, []);

  const autoFix = useCallback((problems: string[]) => {
    if (autoFixUsed.current || streamRef.current) return;
    autoFixUsed.current = true;
    awaitingCheck.current = false;
    setNotice({ kind: "info", text: `Found ${problems.length} problem${problems.length > 1 ? "s" : ""} when running the app. Fixing it automatically…` });
    void sendRef.current?.("Fix these problems so the app runs. Find the root cause and don't change unrelated code.", "auto", problems.slice(0, 8).join("\n"), true);
  }, []);
  useEffect(() => {
    autoFixRef.current = autoFix;
  }, [autoFix]);
  /** The preview's latest runtime problems: evidence for "Still broken". */
  const lastProblems = useRef<string[]>([]);
  const onPreviewProblems = useCallback(
    (problems: string[]) => {
      lastProblems.current = problems.slice(0, 8);
      if (awaitingCheck.current) autoFix(problems);
    },
    [autoFix],
  );

  // ── Initial load + autostart from dashboard ──────────────────────────
  useEffect(() => {
    if (!projectId) {
      router.replace("/home");
      return;
    }
    let started = false;
    // Read the hand-over first, so the message shows straight away while the project loads.
    const auto = takeAutostart(projectId);
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (auto) setStarting(auto.prompt);
    load()
      .then((p) => {
        // A task is already running here (left and came back, another tab): show it at once;
        // the socket's resume fills in what it has done so far.
        if (p.active && !streamRef.current) {
          baseFiles.current = p.files;
          setStreamBase(p.files);
          lastEvent.current = Date.now();
          updateStream(emptyStream(p.active.prompt, p.active.generationId));
          setStarting(null);
          return;
        }
        if (auto && !started) {
          started = true;
          void send(auto.prompt, auto.model as ModelChoice, undefined, false, false, paid && planDefault).finally(() => setStarting(null));
        }
      })
      .catch((e) => {
        setStarting(null);
        setLoadError((e as Error).message);
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId]);

  // ── Manual edits: debounced autosave ─────────────────────────────────
  /**
   * Saves the whole file map, guarded by the version it was based on: the server refuses to
   * overwrite a newer save (another tab, a Codaq task). `onConflict` handles that refusal.
   */
  const pendingSave = useRef<(() => Promise<void>) | null>(null);
  const inflightSave = useRef<Promise<void> | null>(null);
  const queueSave = (next: FileMap, delayMs: number, onConflict?: () => void | Promise<void>) => {
    setSaveState("dirty");
    if (saveTimer.current) clearTimeout(saveTimer.current);
    const run = async () => {
      pendingSave.current = null;
      saveTimer.current = null;
      setSaveState("saving");
      try {
        const r = await api<{ version: number }>(`/projects/${projectId}/files`, { method: "PUT", body: { files: next, baseVersion: projectVersion.current } });
        baseFiles.current = next;
        projectVersion.current = r.version;
        setProject((p) => (p ? { ...p, version: r.version } : p));
        setSaveState("saved");
      } catch (e) {
        setSaveState("dirty");
        if (onConflict && e instanceof ApiError && e.code === "VERSION_CONFLICT") await onConflict();
        else setNotice({ kind: "error", text: `Couldn't save: ${(e as Error).message}` });
      }
    };
    const start = () => {
      const p = run().finally(() => {
        if (inflightSave.current === p) inflightSave.current = null;
      });
      inflightSave.current = p;
    };
    pendingSave.current = run;
    saveTimer.current = setTimeout(start, delayMs);
    flushRef.current = async () => {
      if (pendingSave.current === run) {
        if (saveTimer.current) clearTimeout(saveTimer.current);
        start();
      }
      await inflightSave.current?.catch(() => undefined);
    };
  };

  /**
   * liveEdits: Codaq saved its work while the user's edit was waiting, so the save was refused.
   * Their edits go on top of Codaq's version (the user's version of a file wins, as on the server).
   */
  const rebaseLiveEdits = async () => {
    const mine = { ...userEdits.current };
    try {
      const r = await api<{ project: Project; files: FileMap }>(`/projects/${projectId}`);
      const both = Object.keys(mine).filter((p) => r.files[p] !== userEditBase.current[p] && r.files[p] !== mine[p]);
      const next = { ...r.files, ...mine };
      const s = await api<{ version: number }>(`/projects/${projectId}/files`, { method: "PUT", body: { files: next, baseVersion: r.project.version } });
      baseFiles.current = next;
      projectVersion.current = s.version;
      setProject((p) => (p ? { ...p, version: s.version } : p));
      setSaveState("saved");
      if (both.length) setNotice({ kind: "info", text: `You and Codaq both changed ${both.join(", ")}. Your version was kept; ask Codaq again if its change there is still needed.` });
    } catch (e) {
      setSaveState("dirty");
      setNotice({ kind: "error", text: `Couldn't save: ${(e as Error).message}` });
    }
  };

  /** liveEdits: the user keeps editing while an agent task works; it takes the edits in at its next step. */
  const liveEditable = Boolean(caps.liveEdits) && Boolean(stream) && stream?.mode !== "chat";
  const onEdit = (value: string) => {
    if (!activeFile) return;
    if (stream) {
      if (!liveEditable) return;
      // Saved onto the version the task started from, never with the task's unsaved work in it.
      if (!(activeFile in userEditBase.current)) userEditBase.current[activeFile] = baseFiles.current[activeFile];
      userEdits.current = { ...userEdits.current, [activeFile]: value };
      setFiles((f) => ({ ...f, [activeFile]: value }));
      setLiveFiles((f) => (f ? { ...f, [activeFile]: value } : f));
      queueSave({ ...baseFiles.current, ...userEdits.current }, 1200, rebaseLiveEdits);
      return;
    }
    const next = { ...files, [activeFile]: value };
    setFiles(next);
    queueSave(next, 1200);
  };

  /** A visual change was refused by the server: the project moved on. Never overwrite it. */
  const visualConflict = () => {
    visualHistory.current.clear();
    syncHistory();
    setSelection(null);
    setNotice({ kind: "error", text: "This project changed somewhere else (Codaq or another tab), so your last visual change wasn't saved. The latest version is loaded; make the change again." });
    void load();
  };

  const commitVisual = (next: FileMap) => {
    setFiles(next);
    setSelection((sel) => (sel ? { ...sel, builtFrom: next } : sel));
    syncHistory();
    queueSave(next, 800, visualConflict);
  };

  const canVisualEdit = Boolean(me.capabilities?.visualEditor) && can(project?.role ?? "owner", "edit");
  const selected = useMemo(() => {
    if (!selection) return { node: null, hash: "", problem: null as string | null };
    const file = parseNodeId(selection.id)?.file ?? "";
    const found = findNode(files, selection.id);
    if (!found) return { node: null, hash: "", problem: "That element isn't in the code any more. Click it again in the preview." };
    const stale = selection.builtFrom[file] !== files[file];
    return { node: found.node, hash: found.hash, problem: stale ? `${file} changed since the preview loaded. Wait for the preview to refresh, then click the element again.` : null };
  }, [selection, files]);

  const applyVisual = (edit: InspectorEdit) => {
    const node = selected.node;
    if (!node || stream) return;
    if (selected.problem) {
      setNotice({ kind: "info", text: selected.problem });
      return;
    }
    const target = { file: node.file, start: node.start, hash: selected.hash };
    const patch: VisualPatch = edit.op === "style" ? { op: "style", target, set: edit.set, variant: edit.variant || undefined } : edit.op === "text" ? { op: "text", target, text: edit.text } : { op: "classes", target, className: edit.className };
    const r = applyVisualPatches(files, [patch]);
    const res = r.results[0];
    if (!res || !res.ok) {
      setNotice({ kind: res && res.code === "UNSAFE_VALUE" ? "error" : "info", text: res?.message ?? "That change couldn't be applied." });
      return;
    }
    if (!r.changed.length) return;
    const label = edit.op === "text" ? "Edit text" : edit.op === "classes" ? "Edit classes" : `Change ${Object.keys(edit.set).join(", ")}`;
    visualHistory.current.push(label, files, r.files);
    commitVisual(r.files);
  };

  const stepHistory = (dir: "undo" | "redo") => {
    if (stream) return;
    const r = dir === "undo" ? visualHistory.current.undo(filesRef.current) : visualHistory.current.redo(filesRef.current);
    if (r.ok) commitVisual(r.files);
    else if ("conflict" in r) setNotice({ kind: "info", text: `Can't ${dir}: ${r.conflict.join(", ")} changed after that edit (a code edit or Codaq). Nothing was overwritten.` });
  };
  const stepRef = useRef(stepHistory);
  useEffect(() => {
    stepRef.current = stepHistory;
  });
  useEffect(() => {
    if (!visualMode) return;
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== "z") return;
      const el = e.target as HTMLElement | null;
      if (el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.isContentEditable)) return;
      e.preventDefault();
      stepRef.current(e.shiftKey ? "redo" : "undo");
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [visualMode]);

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
    setPublishBlocked(null);
    try {
      const build = buildApp(files, "publish");
      if (build.errors.length) throw new Error(`Fix build errors first: ${build.errors[0]!.file}: ${build.errors[0]!.message}`);
      const html = previewDocument(build, { reportErrors: false });
      const startedAt = new Date().toISOString();
      try {
        const r = await api<{ url: string }>(`/projects/${projectId}/publish`, { body: { html } });
        setProject((p) => (p ? { ...p, publishedUrl: r.url } : p));
      } catch (e) {
        if (!(e instanceof ApiError && e.code === "NETWORK")) throw e;
        // The connection dropped mid-publish: it may have gone through anyway. Ask the server
        // instead of showing an error next to a "Live" link the user can't trust.
        const now = await api<{ project: Project }>(`/projects/${projectId}`).catch(() => null);
        if (!now?.project.publishedAt || now.project.publishedAt < startedAt) {
          throw new ApiError(0, "NETWORK", "Publishing didn't finish: the connection dropped before Codaq answered, and your live app is still the previous version. Check your internet and press Publish again.");
        }
        setProject((p) => (p ? { ...p, publishedUrl: now.project.publishedUrl, publishedAt: now.project.publishedAt } : p));
      }
      void refreshProjects();
    } catch (e) {
      if (e instanceof ApiError && e.code === "SECURITY_BLOCKED") setPublishBlocked(e.details as unknown as SecurityBlockedDetails);
      setPublishError((e as Error).message);
    } finally {
      setPublishing(false);
    }
  };

  const restore = async (index: number) => {
    const g = generations[index];
    if (!g?.version || stream) return;
    const ok = await confirmDialog({
      title: "Restore this version?",
      body: "Your project goes back to how it was at this point. Nothing is lost: later versions stay in the history and you can restore them too.",
      confirmLabel: "Restore",
    });
    if (!ok) return;
    await api(`/projects/${projectId}/restore/${g.version}`, { method: "POST" });
    await load();
  };

  // ── Drafts (safeDrafts) ──
  const previewDraft = async (draftId: string | null) => {
    if (!draftId) return setDraftView(null);
    try {
      const r = await draftsApi.get(projectId, draftId);
      setVisualMode(false);
      setSelection(null);
      setDraftView({ draftId, files: r.draft.files });
      show("preview");
    } catch (e) {
      setNotice({ kind: "error", text: (e as Error).message });
      void refreshDrafts();
    }
  };
  const keepFixingDraft = (d: DraftMeta) => {
    setDraftView(null);
    const ask = d.kind === "failed" ? "Keep fixing this draft until its checks pass." : "Carry on with this draft from where the task stopped.";
    void sendRef.current?.(`${ask}${d.prompt ? ` What was asked: ${d.prompt}` : ""}`, modelRef.current, undefined, false, false, false, undefined, undefined, { draftId: d.draftId });
  };
  const applyDraftNow = async (d: DraftMeta) => {
    setDraftBusy(d.draftId);
    try {
      await flushRef.current();
      const r = await draftsApi.apply(projectId, d.draftId);
      setDraftView(null);
      await load();
      setNotice({
        kind: "info",
        text: `Draft applied as version ${r.version}. It isn't published.${r.conflicts.length ? ` You had changed ${r.conflicts.join(", ")} since; your version was kept.` : ""}`,
      });
    } catch (e) {
      setNotice({ kind: "error", text: (e as Error).message });
    } finally {
      setDraftBusy(null);
      void refreshDrafts();
    }
  };
  const discardDraft = async (d: DraftMeta) => {
    setDraftBusy(d.draftId);
    try {
      await draftsApi.discard(projectId, d.draftId);
      setDraftView((v) => (v?.draftId === d.draftId ? null : v));
    } catch (e) {
      setNotice({ kind: "error", text: (e as Error).message });
    } finally {
      setDraftBusy(null);
      void refreshDrafts();
    }
  };

  const paths = useMemo(() => Object.keys(files).sort(), [files]);
  const specs = useMemo(() => listSpecs(files), [files]);
  // The preview only gets complete files: the one still being written keeps its previous version.
  const previewFiles = useMemo(() => {
    if (draftView && !stream) return draftView.files;
    if (stream && liveFiles) return liveFiles;
    const writing = stream?.writing;
    if (!writing) return files;
    const next = { ...files };
    if (writing in streamBase) next[writing] = streamBase[writing]!;
    else delete next[writing];
    return next;
  }, [files, stream, streamBase, liveFiles, draftView]);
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
    // Opening a project (or one just created from the dashboard): the chat appears at once with
    // the message being sent, rather than a blank screen.
    return (
      <div className="flex h-dvh flex-col bg-obsidian">
        <header className="flex h-14 shrink-0 items-center gap-2 border-b border-line-soft px-2 sm:px-3">
          <button type="button" onClick={goBack} className="btn-ghost p-2" aria-label="Back">
            <ArrowLeft className="size-4" />
          </button>
          <div className="min-w-0">
            <p className="truncate text-sm font-medium text-white">{starting ? "New project" : "Opening project"}</p>
            <p className="inline-flex items-center gap-1.5 text-[11px] text-slate">
              <Loader2 className="size-3 animate-spin" /> {starting ? "Starting…" : "Loading…"}
            </p>
          </div>
        </header>
        <div className="flex-1 space-y-4 overflow-hidden px-4 py-5 lg:max-w-[420px]">
          {starting ? (
            <>
              <div className="flex justify-end">
                <div className="max-w-[85%] rounded-xl border border-white/10 bg-white/[0.05] px-4 py-2.5 text-[15px] break-words whitespace-pre-wrap text-white">{starting}</div>
              </div>
              <p className="flex items-center gap-2 px-1 text-sm text-slate-2">
                <LogoMark className="size-5 animate-logo-pulse" glow={false} /> Getting your project ready…
              </p>
            </>
          ) : (
            <div className="flex justify-center pt-16">
              <Spinner className="size-6" />
            </div>
          )}
        </div>
      </div>
    );
  }

  const status = stream ? (
    <span className="inline-flex items-center gap-1.5 text-pink">
      <Loader2 className="size-3 animate-spin" /> Building
    </span>
  ) : saveState === "saved" ? (
    <span className="inline-flex items-center gap-1.5">
      <Check className="size-3" /> Saved · version {project.version}
    </span>
  ) : saveState === "saving" ? (
    "Saving…"
  ) : (
    "Unsaved changes"
  );

  // Your role on a shared project decides what the toolbar offers; the server enforces it too.
  const role = project.role ?? "owner";
  const canEdit = can(role, "edit");
  const canPublish = can(role, "publish");
  const TABS: { id: Tab; label: string; icon: typeof Eye }[] = [
    { id: "preview", label: "Preview", icon: Eye },
    { id: "code", label: "Code", icon: Code2 },
    { id: "console", label: "Console", icon: TerminalSquare },
  ];

  return (
    <div className="flex h-dvh flex-col overflow-hidden bg-obsidian">
      <header className="flex h-14 shrink-0 items-center gap-2 border-b border-line-soft px-2 sm:gap-3 sm:px-3">
        <button type="button" onClick={goBack} className="btn-ghost p-2" aria-label="Back" title="Back">
          <ArrowLeft className="size-4" />
        </button>
        <LogoMark className="hidden size-6 sm:block" glow={false} />
        <div className="min-w-0 flex-1 sm:flex-none">
          <h1 className="truncate text-sm font-medium text-white">{project.name}</h1>
          <p className="text-[11px] text-slate">{status}</p>
        </div>
        {project.importedFrom?.repo && (
          <div className="hidden min-w-0 items-center gap-1.5 md:flex">
            <a href={project.importedFrom.url} target="_blank" rel="noreferrer noopener" className="truncate rounded-full bg-white/[0.06] px-2.5 py-1 font-mono text-[11px] text-slate-2 hover:text-white" title="Linked repository">
              {project.importedFrom.repo}
            </a>
            {project.importedFrom.pullRequestUrl && (
              <a href={project.importedFrom.pullRequestUrl} target="_blank" rel="noreferrer noopener" className="inline-flex items-center gap-1 rounded-full bg-pink/10 px-2.5 py-1 text-[11px] text-pink hover:bg-pink/15" title="Codaq's pull request">
                <GitPullRequest className="size-3" /> {project.importedFrom.host === "gitlab" ? "MR" : "PR"} #{project.importedFrom.pullRequestNumber}
              </a>
            )}
          </div>
        )}
        <div className="ml-auto flex shrink-0 items-center gap-1 sm:gap-2">
          <CreditBadge balanceMicro={liveBalance} totalMicro={me.periodCreditsMicro} live={Boolean(stream)} className="hidden sm:inline-flex" />
          <button type="button" onClick={download} disabled={paths.length === 0} className="btn-ghost p-2" title="Download as ZIP" aria-label="Download as ZIP">
            <Download className="size-4" />
          </button>
          {me.capabilities?.figmaImport && canEdit && (
            <button type="button" onClick={() => setFigmaOpen(true)} disabled={Boolean(stream)} className="btn-ghost px-3 py-2 text-sm" title="Import a frame from Figma" aria-label="Import from Figma">
              <Frame className="size-4" /> <span className="hidden xl:inline">Figma</span>
            </button>
          )}
          <button type="button" onClick={() => setCheckOpen(true)} disabled={paths.length === 0 || !canEdit} className="btn-ghost px-3 py-2 text-sm" title="Check my project for errors and security problems" aria-label="Check project">
            <Stethoscope className="size-4" /> <span className="hidden xl:inline">Check</span>
          </button>
          <Link href={`/support?new=build&project=${encodeURIComponent(projectId ?? "")}`} className="btn-ghost px-3 py-2 text-sm" aria-label="Report a problem" title="Report a problem with this project">
            <Bug className="size-4" /> <span className="hidden xl:inline">Report</span>
          </Link>
          {!canPublish && (
            <span className="rounded-full bg-white/[0.06] px-2.5 py-1 text-xs text-slate-2" title={`Shared with you as ${ROLE_LABELS[role]}: ${ROLE_DESCRIPTIONS[role]}`}>
              {ROLE_LABELS[role]}
            </span>
          )}
          {canEdit && project.importedFrom?.repo && (
            <button
              type="button"
              disabled={pushing || Boolean(stream)}
              onClick={async () => {
                setPushing(true);
                setNotice(null);
                try {
                  const r = await importApi.push(projectId!);
                  setNotice({ kind: "info", text: r.changed || r.removed ? `Pushed ${r.changed + r.removed} file${r.changed + r.removed === 1 ? "" : "s"} to ${r.branch}. ${r.createdPullRequest ? "Opened" : "Updated"} the ${r.host === "gitlab" ? "merge" : "pull"} request: ${r.pullRequestUrl}` : `Nothing new to push. The ${r.host === "gitlab" ? "merge" : "pull"} request: ${r.pullRequestUrl}` });
                  await load();
                } catch (e) {
                  setNotice({ kind: "error", text: (e as Error).message });
                } finally {
                  setPushing(false);
                }
              }}
              className="btn-ghost px-3 py-2 text-sm"
              title={`Push to ${project.importedFrom.repo}`}
              aria-label="Push to repository"
            >
              {pushing ? <Loader2 className="size-4 animate-spin" /> : <UploadCloud className="size-4" />} <span className="hidden lg:inline">Push</span>
            </button>
          )}
          {canPublish && (
          <>
          <button type="button" onClick={() => setCloudOpen(true)} className="btn-ghost px-3 py-2 text-sm" aria-label="Tools">
            <Wrench className="size-4" /> <span className="hidden sm:inline">Tools</span>
          </button>
          <button type="button" onClick={() => setCloudOpen(true)} disabled={paths.length === 0} className="btn-primary px-3 py-2 text-sm sm:px-4" aria-label={project?.publishedUrl ? "Republish" : "Publish"}>
            <Rocket className="size-4" /> <span className="hidden sm:inline">{project?.publishedUrl ? "Republish" : "Publish"}</span>
          </button>
          </>
          )}
        </div>
      </header>
      {figmaOpen && projectId && (
        <FigmaImportDialog
          projectId={projectId}
          baseVersion={project?.version}
          onClose={() => setFigmaOpen(false)}
          onScreenshot={(ids) => {
            setFigmaOpen(false);
            void send(
              "Recreate the design in the attached screenshot as a React component with Tailwind classes. Use Flexbox and Grid that match the layout (no absolute positioning for page structure), the same text exactly as shown, and colours, spacing and font sizes as close to the image as you can. Put it in src/figma/ and show it in the app. Don't add content that isn't in the screenshot; use grey boxes where the photos are.",
              modelRef.current,
              undefined,
              false,
              false,
              false,
              ids,
            );
          }}
          onImported={(r) => {
            setFigmaOpen(false);
            visualHistory.current.clear();
            syncHistory();
            setSelection(null);
            void load().then(() => {
              setActiveFile(r.path);
              show("preview");
            });
            const photos = r.images?.copied ? ` ${r.images.copied} photo${r.images.copied === 1 ? "" : "s"} copied.` : "";
            const notes = `${photos}${r.warnings.length ? ` Notes: ${r.warnings.join(" ")}` : ""}`;
            setNotice({
              kind: "info",
              text: r.mode === "component" ? `Imported the design as ${r.path} (${r.stats.nodes} layers). Ask Codaq to place <${r.component} /> where it belongs, or import it yourself.${notes}` : `Imported the design as a new app (${r.stats.nodes} layers).${notes}`,
            });
          }}
        />
      )}
      {checkOpen && projectId && (
        <ProjectCheck
          projectId={projectId}
          onClose={() => setCheckOpen(false)}
          onFix={(problems, securityOnly) => {
            setCheckOpen(false);
            if (securityOnly) void sendRef.current?.("Fix the security problems found by the security check.", "auto", undefined, false, true);
            else void sendRef.current?.("Fix these problems found by the project check. Find the root cause of each and don't change unrelated code.", modelRef.current, problems.slice(0, 20).join("\n"));
          }}
        />
      )}
      {details && (
        <TaskDetails
          projectId={projectId}
          generation={details}
          onClose={() => setDetails(null)}
          onOpenFile={(f) => {
            setDetails(null);
            setActiveFile(f);
            show("code");
          }}
        />
      )}
      {repoPicker && projectId && <RepoPicker projectId={projectId} onClose={() => setRepoPicker(false)} onLinked={async () => void (await load())} />}

      <div className="flex min-h-0 flex-1">
        <aside
          className={cn(
            "min-w-0 flex-col border-line-soft bg-charcoal lg:flex lg:w-[380px] lg:shrink-0 lg:border-r xl:w-[420px]",
            mobilePane === "chat" ? "flex w-full" : "hidden",
          )}
        >
          <AgentPanel
            generations={generations}
            stream={stream}
            notice={notice}
            disabled={me.status !== "ACTIVE" || !canEdit}
            disabledReason={canEdit ? undefined : "Viewers can't use the AI on this project."}
            onSend={(p, m, a) => void send(p, m, undefined, false, false, paid && specMode ? "spec" : paid && planMode, a)}
            planMode={planMode}
            onDetails={setDetails}
            onStillBroken={(g) => {
              const evidence = lastProblems.current.length ? `\n\nWhat the preview reports now:\n${lastProblems.current.join("\n")}` : "";
              void send(
                `It's still broken after your last fix ("${g.prompt.slice(0, 200)}"). Don't guess: reproduce it again, add temporary logging around the suspect code, read the values, find the real cause, then make the smallest fix and check it.${evidence}`,
                modelRef.current,
              );
            }}
            onPlanModeChange={paid ? (on) => { setPlanMode(on); setPlanDefault(on); } : undefined}
            specMode={specMode}
            onSpecModeChange={paid ? setSpecMode : undefined}
            specs={specs}
            onRunSpec={(prompt) => {
              setSpecMode(false);
              setPlanMode(false);
              void send(prompt, modelRef.current, undefined, false, false, "specTask");
            }}
            onPhaseStart={(run, mode) => {
              setPlanMode(false);
              setSpecMode(false);
              void send(`Build Phase ${run}`, modelRef.current, undefined, false, false, false, undefined, undefined, { phase: { run, mode } });
            }}
            onPhaseMode={(mode) => void socket.current?.send({ action: "phase_mode", projectId, mode }).catch(() => undefined)}
            onBuildPlan={(plan, steps) => {
              setPlanMode(false);
              // The server reads the approved plan by its id: the chat shows only "Build this plan."
              void send("Build this plan.", modelRef.current, undefined, false, false, false, undefined, plan.generationId, steps?.length ? { planSteps: steps } : {});
            }}
            board={
              caps.buildBoard
                ? {
                    onControl: (control) => {
                      const id = streamRef.current?.generationId;
                      if (id) void socket.current?.send({ action: "board", generationId: id, clientId: `b${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`, control });
                    },
                    onRevert: (checkpointId, live) => {
                      const id = streamRef.current?.generationId;
                      if (live) {
                        if (id) void socket.current?.send({ action: "board", generationId: id, clientId: `b${Date.now().toString(36)}`, control: { op: "revert", checkpointId } });
                        return;
                      }
                      void api(`/projects/${projectId}/checkpoints/${checkpointId}/restore`, { method: "POST" })
                        .then(() => load())
                        .catch(() => setNotice({ kind: "error", text: "Couldn't revert to that checkpoint. It may have expired (checkpoints are kept for 30 days)." }));
                    },
                    onRejectEdit: (eventId, path, live, g) => {
                      const id = streamRef.current?.generationId;
                      if (live) {
                        if (id) void socket.current?.send({ action: "board", generationId: id, clientId: `b${Date.now().toString(36)}`, control: { op: "reject_edit", eventId } });
                        return;
                      }
                      if (!g?.version) return;
                      void api(`/projects/${projectId}/revert-file`, { body: { path, version: g.version } })
                        .then(() => load())
                        .catch(() => setNotice({ kind: "error", text: `Couldn't undo the change to ${path}.` }));
                    },
                    onPreview: () => show("preview"),
                    onPublish: can(role, "publish") ? () => setCloudOpen(true) : undefined,
                  }
                : undefined
            }
            starting={starting}
            onPickRepo={role === "owner" && paths.length === 0 && !project.importedFrom?.repo ? () => setRepoPicker(true) : undefined}
            onStop={() => {
              const cur = streamRef.current;
              if (!cur || cur.stopping) return;
              // Shown at once; before the task has an id, the Stop goes out with its first status.
              updateStream({ ...cur, stopping: true });
              if (cur.generationId)
                void socket.current?.send({ action: "stop", generationId: cur.generationId }).catch(() => {
                  if (streamRef.current) updateStream({ ...streamRef.current, stopping: false });
                  setNotice({ kind: "info", text: "Couldn't reach Codaq to stop the task. Check your connection and try again." });
                });
            }}
            onRestore={(i) => void restore(i)}
            onSecurityFix={fixSecurity}
            steers={steers}
            permission={permission}
            question={question}
            details={bizDetails}
            onBusinessDetails={(requestId, values) => {
              const id = streamRef.current?.generationId;
              if (!id) return;
              if (values === "hold") {
                void socket.current?.send({ action: "details", generationId: id, requestId, hold: true });
                return;
              }
              void socket.current?.send({ action: "details", generationId: id, requestId, ...(values ? { values } : { skip: true }) });
              setBizDetails((d) => (d?.requestId === requestId ? { ...d, sending: true } : d));
            }}
            secret={secret}
            onSecret={(requestId, value) => {
              const id = streamRef.current?.generationId;
              if (!id) return;
              // The value goes straight to the socket; it is never kept in React state.
              setSecret((s) => (s?.requestId === requestId ? { ...s, sending: true, error: undefined } : s));
              socket.current?.send({ action: "secret", generationId: id, requestId, value }).catch(() =>
                setSecret((s) => (s?.requestId === requestId ? { ...s, sending: false, error: "Couldn't reach Codaq. Try again." } : s)),
              );
            }}
            onSteer={(text) => {
              const cur = streamRef.current;
              if (!cur) return;
              // "stop" typed while it works means the Stop button, not a message to the agent.
              if (isStopRequest(text) && !question) {
                if (!cur.stopping) {
                  updateStream({ ...cur, stopping: true });
                  if (cur.generationId) void socket.current?.send({ action: "stop", generationId: cur.generationId }).catch(() => undefined);
                }
                return;
              }
              const id = `m${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
              // Queue (Settings → AI & agent): held back and run as the next task when this one ends.
              // Answers to Codaq's question always go to the running task.
              if (sendBehavior === "queue" && !question) {
                updateSteers([...steersRef.current, { id, text, status: "waiting" }]);
                return;
              }
              const canSend = Boolean(cur.generationId) && cur.mode === "agent";
              if (canSend) void socket.current?.send({ action: "steer", generationId: cur.generationId, clientId: id, text });
              updateSteers([...steersRef.current, { id, text, status: canSend ? "sent" : "queued" }]);
            }}
            onDecide={(requestId, decision, note) => {
              const id = streamRef.current?.generationId;
              if (id) void socket.current?.send({ action: "permission", generationId: id, requestId, decision, ...(note ? { note } : {}) });
              setPermission(null);
            }}
            onOpenFile={(f) => {
              setActiveFile(f);
              show("code");
            }}
          />
        </aside>

        <section className={cn("min-w-0 flex-1 flex-col lg:flex", mobilePane === "chat" ? "hidden" : "flex")}>
          <div className="hidden h-11 shrink-0 items-center gap-1 border-b border-line-soft px-2 lg:flex" role="tablist" aria-label="Workspace">
            {TABS.map(({ id, label, icon: Icon }) => (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={tab === id}
                onClick={() => show(id)}
                className={cn("flex items-center gap-2 rounded-lg px-3 py-1.5 text-sm transition", tab === id ? "bg-white/[0.08] text-white" : "text-slate hover:text-white")}
              >
                <Icon className="size-4" strokeWidth={1.75} /> {label}
                {id === "code" && stream?.writing && <span className="size-1.5 animate-pulse rounded-full bg-pink" />}
              </button>
            ))}
          </div>

          <div className="relative min-h-0 flex-1">
            <div className={cn("absolute inset-0", tab !== "preview" && "invisible")}>
              <div className="flex h-full">
                <div className="flex min-w-0 flex-1 flex-col">
                  <BusinessBanner files={files} disabled={Boolean(stream) || !can(project?.role ?? "owner", "edit")} onSave={(next) => commitVisual(next)} />
                  {caps.safeDrafts && (
                    <DraftsBanner
                      drafts={draftList}
                      previewing={draftView?.draftId ?? null}
                      busy={draftBusy}
                      disabled={Boolean(stream) || !canEdit}
                      onPreview={(id) => void previewDraft(id)}
                      onKeepFixing={keepFixingDraft}
                      onApply={(d) => void applyDraftNow(d)}
                      onDiscard={(d) => void discardDraft(d)}
                    />
                  )}
                  <div className="min-h-0 flex-1">
                  <Preview
                    files={previewFiles}
                    badge={!(me.limits.removeBadge && project?.hideBadge === true)}
                    streaming={Boolean(stream)}
                    // A draft's problems are the draft's: fixing them continues the draft, never a surprise fix of the current version.
                    onProblems={draftView ? undefined : onPreviewProblems}
                    onFix={(err) => {
                      const d = draftView && draftList.find((x) => x.draftId === draftView.draftId);
                      if (d) keepFixingDraft(d);
                      else void send("Fix the errors shown in the preview so the app runs correctly.", "auto", err);
                    }}
                    visualEdit={visualMode && canVisualEdit && !draftView}
                    highlight={visualMode ? (selection?.id ?? null) : null}
                    onSelect={(sel: PreviewSelection, builtFrom) => setSelection({ id: sel.loc, chain: sel.chain, builtFrom })}
                    toolbar={
                      canVisualEdit && paths.length > 0 ? (
                        <div className="hidden items-center gap-1 lg:flex">
                          {visualMode && (
                            <>
                              <button type="button" className="btn-ghost p-1.5" aria-label="Undo visual change" title="Undo (Ctrl/Cmd+Z)" disabled={!historyState.canUndo || Boolean(stream)} onClick={() => stepHistory("undo")}>
                                <Undo2 className="size-3.5" />
                              </button>
                              <button type="button" className="btn-ghost p-1.5" aria-label="Redo visual change" title="Redo (Shift+Ctrl/Cmd+Z)" disabled={!historyState.canRedo || Boolean(stream)} onClick={() => stepHistory("redo")}>
                                <Redo2 className="size-3.5" />
                              </button>
                            </>
                          )}
                          <button
                            type="button"
                            aria-pressed={visualMode}
                            disabled={Boolean(stream)}
                            title={stream ? "Visual editing is paused while Codaq works on this project" : "Click elements in the preview to edit them"}
                            onClick={() => {
                              setVisualMode((v) => !v);
                              setSelection(null);
                            }}
                            className={cn("flex items-center gap-1.5 rounded-md px-2 py-1 text-xs transition", visualMode ? "bg-pink/15 text-pink" : "text-slate hover:text-white")}
                          >
                            <MousePointer2 className="size-3.5" /> Edit visually
                          </button>
                        </div>
                      ) : null
                    }
                  />
                  </div>
                </div>
                {visualMode && canVisualEdit && !stream && (
                  <div className="hidden lg:flex">
                    <VisualInspector
                      node={selected.node}
                      problem={selected.problem}
                      canParent={Boolean(selection?.chain.length)}
                      onEdit={applyVisual}
                      onSelectParent={() => setSelection((sel) => (sel && sel.chain[0] ? { id: sel.chain[0], chain: sel.chain.slice(1), builtFrom: sel.builtFrom } : sel))}
                      onAsk={(change) => {
                        if (selected.node) void send(agentRequestFor(selected.node, change), modelRef.current);
                      }}
                      onClose={() => {
                        setVisualMode(false);
                        setSelection(null);
                      }}
                    />
                  </div>
                )}
              </div>
            </div>
            {tab === "code" && (
              <div className="absolute inset-0 flex">
                <div className="hidden w-60 shrink-0 overflow-y-auto border-r border-line-soft bg-charcoal md:block">
                  <p className="px-3 pt-3 pb-1 text-[11px] font-medium tracking-wider text-slate uppercase">Files</p>
                  <FileTree paths={paths} active={activeFile} onOpen={setActiveFile} changed={changed} writing={stream?.writing ?? null} />
                </div>
                <div className="flex min-w-0 flex-1 flex-col">
                  <div className="flex h-10 shrink-0 items-center gap-2 border-b border-line-soft px-3 text-xs">
                    <Select
                      id="file-select"
                      label="File"
                      hideLabel
                      size="sm"
                      className="min-w-0 flex-1 md:hidden"
                      buttonClassName="font-mono text-xs"
                      placeholder="Choose a file"
                      value={activeFile ?? ""}
                      onChange={setActiveFile}
                      options={paths.map((p) => ({ value: p, label: p }))}
                    />
                    <span className="hidden truncate font-mono text-slate-2 md:inline">{activeFile ?? "No file selected"}</span>
                    {stream?.writing === activeFile && activeFile && <span className="text-pink">writing…</span>}
                    {liveEditable && canEdit && <span className="hidden shrink-0 text-slate lg:inline">Codaq is working. Your edits save and it takes them in at its next step.</span>}
                  </div>
                  <div className="min-h-0 flex-1">
                    {activeFile ? (
                      <CodeEditor path={activeFile} value={files[activeFile] ?? ""} onChange={onEdit} readOnly={(Boolean(stream) && !liveEditable) || !canEdit} />
                    ) : (
                      <div className="flex h-full items-center justify-center text-sm text-slate">Select a file to view its code.</div>
                    )}
                  </div>
                </div>
              </div>
            )}
            {tab === "console" && (
              <div className="absolute inset-0">
                <RunConsole projectId={projectId} onBalanceChange={() => void refresh()} />
              </div>
            )}
          </div>
        </section>
      </div>

      {/* Phone tab bar */}
      <nav className="grid shrink-0 grid-cols-4 border-t border-line-soft bg-charcoal pb-[env(safe-area-inset-bottom)] lg:hidden" aria-label="Workspace panels">
        {([
          ["chat", "Chat", MessageSquare],
          ["preview", "Preview", Eye],
          ["code", "Code", Code2],
          ["console", "Console", TerminalSquare],
        ] as const).map(([id, label, Icon]) => (
          <button
            key={id}
            type="button"
            onClick={() => show(id)}
            aria-current={mobilePane === id}
            className={cn("relative flex flex-col items-center gap-1 py-2.5 text-[11px] transition", mobilePane === id ? "text-white" : "text-slate")}
          >
            <Icon className={cn("size-5", mobilePane === id && "text-pink")} strokeWidth={1.75} />
            {label}
            {id === "preview" && stream && mobilePane !== "preview" && <span className="absolute top-2 right-[30%] size-1.5 animate-pulse rounded-full bg-pink" />}
          </button>
        ))}
      </nav>

      <CloudTools
        open={cloudOpen}
        onClose={() => setCloudOpen(false)}
        project={project}
        generations={generations}
        publishing={publishing}
        publishError={publishError}
        publishBlocked={publishBlocked}
        onSecurityFix={fixSecurity}
        onPublish={() => void publish()}
        buildHtml={() => previewDocument(buildApp(files, "publish"), { reportErrors: false })}
        onRulesSaved={(rules) => setProject((p) => (p ? { ...p, rules } : p))}
        onUnpublished={() => {
          setProject((p) => (p ? { ...p, publishedUrl: undefined, publishedAt: undefined, publishedVersion: undefined } : p));
          void refreshProjects();
        }}
          onAsk={(p) => {
            setCloudOpen(false);
            void sendRef.current?.(p, modelRef.current);
          }}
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

import { useCallback, useEffect, useRef, useState } from "react";
import { AppState } from "react-native";
import { applyStep, isStopRequest, maskChatSecrets, MIN_BALANCE_TO_GENERATE, onlySecrets, SECRET_REMOVED_MESSAGE, WORKER_TIMEOUT_SECONDS } from "@codaq/core";
import type { BoardControlInput, TimelineItem } from "@codaq/core";
import type { FileMap } from "@codaq/core/preview";
import { accountApi, projectsApi, type Generation, type Project } from "./api";
import { userMessage } from "./errors";
import { liveParse } from "./live-parse";
import { buzzForAttention } from "./notifications";
import { useSession } from "./session";
import { taskOutcome, type TaskSnapshot } from "./task-status";
import { CodaqSocket, type ServerMessage } from "./ws";

/**
 * The build loop for one project, ported from apps/web/src/app/(app)/workspace/page.tsx:
 * send a prompt over the WebSocket, stream the agent's plan/files/summary, then reload the
 * saved project. Also handles permission requests, questions (answered as a steer message),
 * one automatic fix when the build or the preview reports problems.
 *
 * Losing the stream: the socket follows the project, so after the OS drops it (backgrounding,
 * network change) or the screen is reopened, the reconnect gets a `resume` with everything the
 * task did so far and then its remaining events. A watchdog still checks the saved state when the
 * stream goes quiet (task-status.ts), in case the task ended while nothing was connected.
 */
export interface StreamState {
  generationId: string | null;
  stage: "connecting" | "routing" | "generating" | "reconnecting";
  mode?: "chat" | "agent";
  modelLabel?: string;
  prompt: string;
  plan: string[];
  message: string;
  writing: string | null;
  filesWritten: string[];
  /** Files this task created (the rest of filesWritten were edited). */
  created: string[];
  summarizing: boolean;
  costMicro: number;
  /** The task timeline so far (narration, reasoning, tools). */
  timeline?: TimelineItem[];
  /** Stop was pressed; the task stops at its next step. */
  stopping?: boolean;
}

/** `action`: "use Codaq's models" after the customer's own key was refused. */
export type Notice = { kind: "error" | "info" | "upgrade"; text: string; action?: "use-codaq-models" };
export interface PendingPermission {
  requestId: string;
  kind: string;
  title: string;
  detail: string;
}
export interface PendingQuestion {
  requestId: string;
  question: string;
  options: string[];
}
export interface PendingSecret {
  requestId: string;
  name: string;
  description: string;
  link?: string;
  sending?: boolean;
  error?: string;
}
export interface SentMessage {
  id: string;
  text: string;
  status: "queued" | "sent" | "applied" | "waiting";
}

const UPGRADE_CODES = new Set(["INSUFFICIENT_BALANCE", "FREE_CAPACITY", "AGENT_NOT_IN_PLAN", "MODEL_NOT_IN_PLAN"]);
const WATCH_MS = 5_000;
/** No event for this long: check the saved state (agents can legitimately go quiet on tool calls). */
const SILENCE_MS = 45_000;
const CHECK_EVERY_MS = 10_000;
/** The worker is killed at its Lambda timeout; allow for queueing and the failure handler. */
const MAX_TASK_MS = (WORKER_TIMEOUT_SECONDS + 90) * 1000;
const newId = () => `m${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;

export function useAgent(projectId: string, model: string, autonomy: "ask" | "auto" = "ask") {
  const { me, setBalance, refreshProjects, setMe } = useSession();
  const boardOn = Boolean(me?.capabilities?.buildBoard);
  const [project, setProject] = useState<Project | null>(null);
  const [files, setFiles] = useState<FileMap>({});
  const [generations, setGenerations] = useState<Generation[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [stream, setStreamState] = useState<StreamState | null>(null);
  /** Times a running task was picked back up after its connection dropped (diagnostics marker). */
  const [recoveries, setRecoveries] = useState(0);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [permission, setPermission] = useState<PendingPermission | null>(null);
  const [question, setQuestion] = useState<PendingQuestion | null>(null);
  const [secret, setSecret] = useState<PendingSecret | null>(null);
  const [steers, setSteersState] = useState<SentMessage[]>([]);

  const socket = useRef<CodaqSocket | null>(null);
  const streamRef = useRef<StreamState | null>(null);
  const steersRef = useRef<SentMessage[]>([]);
  const streamText = useRef("");
  const baseFiles = useRef<FileMap>({});
  const latestCreatedAt = useRef<string | null>(null);
  const task = useRef<TaskSnapshot | null>(null);
  const lastEventAt = useRef(0);
  const lastCheckAt = useRef(0);
  const idleChecks = useRef(0);
  const checking = useRef(false);
  const autoFixUsed = useRef(false);
  const awaitingCheck = useRef(false);
  const modelRef = useRef(model);
  const byokProblem = useRef(false);
  /** The prompt of the task that just ended, so "Use Codaq's models and try again" can resend it. */
  const lastPrompt = useRef<string | null>(null);
  const autonomyRef = useRef(autonomy);
  const stopRef = useRef<() => void>(() => undefined);
  useEffect(() => {
    autonomyRef.current = autonomy;
  }, [autonomy]);
  const sendRef = useRef<(prompt: string, opts?: { fixError?: string; auto?: boolean; model?: string; securityFix?: boolean; plan?: boolean; spec?: boolean; specTask?: boolean; planFrom?: string }) => Promise<void>>(async () => undefined);
  useEffect(() => {
    modelRef.current = model;
  }, [model]);

  const setStream = useCallback((s: StreamState | null) => {
    streamRef.current = s;
    setStreamState(s);
  }, []);
  const setSteers = useCallback((next: SentMessage[]) => {
    steersRef.current = next;
    setSteersState(next);
  }, []);

  const load = useCallback(async () => {
    const [p, g] = await Promise.all([projectsApi.get(projectId), projectsApi.generations(projectId)]);
    // Reopened while a task is running: show it straight away; the socket's resume fills it in.
    if (p.active && !streamRef.current) {
      const now = Date.now();
      task.current = { generationId: p.active.generationId, baselineCreatedAt: g.generations[g.generations.length - 1]?.createdAt ?? null, startedAt: Date.parse(p.active.startedAt) || now };
      lastEventAt.current = now;
      lastCheckAt.current = now;
      setStream({ generationId: p.active.generationId, stage: "generating", prompt: p.active.prompt, plan: [], message: "", writing: null, filesWritten: [], created: [], summarizing: false, costMicro: 0 });
    }
    setProject(p.project);
    setFiles(p.files);
    baseFiles.current = p.files;
    setGenerations(g.generations);
    latestCreatedAt.current = g.generations[g.generations.length - 1]?.createdAt ?? null;
    return p;
  }, [projectId, setStream]);

  const finish = useCallback(() => {
    task.current = null;
    setStream(null);
    setPermission(null);
    setQuestion(null);
    setSecret(null);
    streamText.current = "";
  }, [setStream]);

  /** The live stream is gone or silent: read the saved state to see whether the task is over. */
  const checkSaved = useCallback(async () => {
    const t = task.current;
    if (!t || checking.current) return;
    checking.current = true;
    lastCheckAt.current = Date.now();
    try {
      const [{ generations: list }, profile] = await Promise.all([projectsApi.generations(projectId), accountApi.me()]);
      if (task.current !== t) return; // finished meanwhile through the stream
      const outcome = taskOutcome(
        { ...t, generationId: streamRef.current?.generationId ?? t.generationId },
        { generations: list, activeGenerations: profile.activeGenerations, now: Date.now(), idleChecks: idleChecks.current },
        MAX_TASK_MS,
      );
      if (outcome.kind === "running") {
        idleChecks.current = profile.activeGenerations === 0 ? idleChecks.current + 1 : 0;
        return;
      }
      finish();
      setSteers([]);
      setMe(profile);
      await load().catch(() => undefined);
      void refreshProjects();
      if (outcome.kind === "ended-without-result") setNotice({ kind: "info", text: "This task ended without a reply (it may have been interrupted). Anything it saved is in your project; ask Codaq to continue to pick it up." });
      if (outcome.kind === "gave-up") setNotice({ kind: "info", text: "Lost track of this task. Pull to refresh later, or send your request again." });
    } catch {
      /* offline: the watchdog tries again */
    } finally {
      checking.current = false;
    }
  }, [finish, load, projectId, refreshProjects, setMe, setSteers]);

  /** Runs every WATCH_MS during a task, and immediately when the app returns to the foreground. */
  const watch = useCallback(() => {
    const cur = streamRef.current;
    const s = socket.current;
    if (!cur || !task.current || !s) return;
    const lost = !s.connected && cur.stage !== "connecting";
    if (lost && cur.stage !== "reconnecting") {
      setStream({ ...cur, stage: "reconnecting" });
      // A fresh connection can't receive this task's events, but steering and permission
      // answers are keyed by generation id, so they still reach the task through it.
      void s.reconnect();
    }
    const quiet = Date.now() - lastEventAt.current > SILENCE_MS;
    if ((lost || quiet) && Date.now() - lastCheckAt.current >= CHECK_EVERY_MS) void checkSaved();
  }, [checkSaved, setStream]);

  const autoFix = useCallback((problems: string[]) => {
    if (autoFixUsed.current || streamRef.current || !problems.length) return;
    autoFixUsed.current = true;
    awaitingCheck.current = false;
    setNotice({ kind: "info", text: `Found ${problems.length} problem${problems.length > 1 ? "s" : ""} when running the app. Fixing it automatically…` });
    void sendRef.current("Fix these problems so the app runs. Find the root cause and don't change unrelated code.", {
      fixError: problems.slice(0, 8).join("\n"),
      auto: true,
    });
  }, []);

  const onMessage = useCallback(
    async (m: ServerMessage) => {
      if (m.type === "resume") {
        if (m.projectId !== projectId) return;
        const prev = streamRef.current;
        if (prev?.generationId && prev.generationId !== m.generationId) return;
        if (prev?.stage === "reconnecting") setRecoveries((n) => n + 1);
        lastEventAt.current = Date.now();
        idleChecks.current = 0;
        if (!task.current) task.current = { generationId: m.generationId, baselineCreatedAt: latestCreatedAt.current, startedAt: Date.parse(m.startedAt) || Date.now() };
        if (!prev || m.transcript.length >= streamText.current.length) streamText.current = m.transcript;
        const base: StreamState = prev ?? { generationId: m.generationId, stage: "generating", prompt: m.prompt, plan: [], message: "", writing: null, filesWritten: [], created: [], summarizing: false, costMicro: 0 };
        const mode = m.mode ?? base.mode;
        if (mode === "chat") setStream({ ...base, generationId: m.generationId, stage: "generating", mode, message: streamText.current });
        else {
          const parsed = liveParse(streamText.current);
          setStream({ ...base, generationId: m.generationId, stage: "generating", mode, modelLabel: m.modelLabel ?? base.modelLabel, plan: parsed.plan, message: parsed.message, summarizing: parsed.summarizing, timeline: m.timeline && m.timeline.length >= (base.timeline?.length ?? 0) ? m.timeline : base.timeline });
        }
        for (const r of m.pending) {
          if (r.type === "permission_request") setPermission({ requestId: String(r.requestId), kind: String(r.kind), title: String(r.title), detail: String(r.detail) });
          if (r.type === "question") setQuestion({ requestId: String(r.requestId), question: String(r.question), options: (r.options as string[]) ?? [] });
          if (r.type === "secret_request") setSecret({ requestId: String(r.requestId), name: String(r.name), description: String(r.description), link: r.link as string | undefined });
        }
        return;
      }
      if (m.type === "idle") {
        // The task this screen shows ended while nothing was connected: show the saved result.
        if (m.projectId === projectId && streamRef.current?.generationId) {
          lastCheckAt.current = 0;
          void checkSaved();
        }
        return;
      }
      let cur = streamRef.current;
      if (!cur) return;
      if (m.type === "error") {
        // Errors for another task, or without an id (they answer a bad steer/permission message
        // or arrive before the task has one), must not end a task that is already running.
        if (m.generationId ? cur.generationId !== null && m.generationId !== cur.generationId : cur.generationId !== null) {
          setNotice({ kind: "error", text: m.message });
          return;
        }
      } else if (cur.generationId && m.generationId !== cur.generationId) return;
      lastEventAt.current = Date.now();
      idleChecks.current = 0;
      if (cur.stage === "reconnecting") {
        // Events are arriving again: the old connection survived (e.g. a short background).
        setRecoveries((n) => n + 1);
        cur = { ...cur, stage: "generating" };
        setStream(cur);
      }
      switch (m.type) {
        case "notice":
          if (m.requestId) {
            // About the key box: shown in the box so the user can retry.
            const { requestId, message } = m;
            setSecret((s) => (s && s.requestId === requestId ? { ...s, sending: false, error: message } : s));
            return;
          }
          setNotice({ kind: "info", text: m.message });
          return;
        case "secret_request":
          setSecret({ requestId: m.requestId, name: m.name, description: m.description, link: m.link });
          return;
        case "secret_resolved":
          setSecret((s) => (s?.requestId === m.requestId ? null : s));
          return;
        case "byok_problem":
          // Explained here with a one-tap switch; the error that ends the task keeps this message.
          byokProblem.current = true;
          setNotice({ kind: "error", text: m.message, action: "use-codaq-models" });
          return;
        case "step":
          if (m.generationId === cur.generationId || !cur.generationId) setStream({ ...cur, generationId: m.generationId, stage: "generating", timeline: applyStep(cur.timeline ?? [], m.step) });
          return;
        case "stop_ack":
          if (m.generationId === cur.generationId) setStream({ ...cur, stopping: true });
          return;
        case "status": {
          const mode = m.mode ?? cur.mode;
          setStream({ ...cur, generationId: m.generationId, stage: m.stage, mode, modelLabel: m.modelLabel ?? cur.modelLabel });
          // Stop pressed before the task had an id: send it now.
          if (cur.stopping && !cur.generationId) void socket.current?.send({ action: "stop", generationId: m.generationId }).catch(() => undefined);
          if (mode === "agent") {
            const queued = steersRef.current.filter((s) => s.status === "queued");
            for (const s of queued) void socket.current?.send({ action: "steer", generationId: m.generationId, clientId: s.id, text: s.text });
            if (queued.length) setSteers(steersRef.current.map((s) => (s.status === "queued" ? { ...s, status: "sent" } : s)));
          }
          return;
        }
        case "steer_ack":
          setSteers(steersRef.current.map((s) => (m.ids.includes(s.id) ? { ...s, status: "applied" } : s)));
          return;
        case "permission_request":
          setPermission({ requestId: m.requestId, kind: m.kind, title: m.title, detail: m.detail });
          buzzForAttention();
          return;
        case "permission_resolved":
          setPermission((p) => (p?.requestId === m.requestId ? null : p));
          return;
        case "question":
          setQuestion({ requestId: m.requestId, question: m.question, options: m.options });
          buzzForAttention();
          return;
        case "question_resolved":
          setQuestion((q) => (q?.requestId === m.requestId ? null : q));
          return;
        case "delta": {
          streamText.current += m.text;
          if (cur.mode === "chat") {
            setStream({ ...cur, generationId: m.generationId, stage: "generating", message: streamText.current, costMicro: m.costMicro });
            return;
          }
          const parsed = liveParse(streamText.current);
          const merged = { ...baseFiles.current, ...parsed.files };
          for (const d of parsed.deletes) delete merged[d];
          // The preview only gets complete files; the one being written keeps its old version.
          if (parsed.writing) {
            if (parsed.writing in baseFiles.current) merged[parsed.writing] = baseFiles.current[parsed.writing]!;
            else delete merged[parsed.writing];
          }
          setFiles(merged);
          setStream({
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
        case "done": {
          if (m.continues) {
            // A long task carries on in a new part: show this part's saved turn and follow the
            // next one (its resume fills it in). Unread messages went to the next part on the server.
            setBalance(m.balanceMicro);
            setPermission(null);
            setQuestion(null);
            setSecret(null);
            setSteers([]);
            await load().catch(() => undefined);
            streamText.current = "";
            lastEventAt.current = Date.now();
            task.current = { generationId: m.continues.generationId, baselineCreatedAt: latestCreatedAt.current, startedAt: Date.now() };
            setStream({ ...cur, generationId: m.continues.generationId, stage: "routing", plan: [], message: "", writing: null, filesWritten: [], created: [], summarizing: false, costMicro: 0 });
            return;
          }
          setBalance(m.balanceMicro);
          // Only messages that never reached the task: one it received ("sent") was read at its next
          // step even when the acknowledgement didn't arrive (re-sending it started unwanted tasks).
          const unapplied = m.stopped === "user" ? [] : steersRef.current.filter((s) => s.status === "queued" || s.status === "waiting");
          if (m.stopped === "balance") setNotice({ kind: "upgrade", text: "Generation paused: your balance ran out." });
          else if (m.stopped === "limit") setNotice({ kind: "info", text: "The response hit its length limit. Ask Codaq to continue to finish the remaining files." });
          // The saved turn replaces the live one: load first, so the message never disappears.
          await load().catch(() => undefined);
          finish();
          setSteers([]);
          void refreshProjects();
          if (unapplied.length) {
            void sendRef.current(unapplied.map((s) => s.text).join("\n\n"));
            return;
          }
          if (m.stopped || m.mode === "chat" || m.files.length === 0) return;
          // Self-healing: build/security problems now; preview runtime errors for the next 20s.
          awaitingCheck.current = true;
          setTimeout(() => (awaitingCheck.current = false), 20_000);
          const security = (m.security?.findings ?? []).filter((f) => f.severity === "HIGH").map((f) => `${f.file}:${f.line} [security] ${f.message}`);
          const build = m.checks?.build.status === "failed" ? m.checks.build.errors : [];
          if (build.length || security.length) autoFix([...build, ...security]);
          return;
        }
        case "error":
          if (m.balanceMicro !== undefined) setBalance(m.balanceMicro);
          finish();
          setSteers([]);
          setFiles(baseFiles.current);
          if (!byokProblem.current) setNotice({ kind: UPGRADE_CODES.has(m.code) ? "upgrade" : "error", text: m.message });
          byokProblem.current = false;
          // A task that crashed keeps what it wrote before (saved as a version): show it.
          if (m.code === "AGENT_ERROR") void load().catch(() => undefined);
      }
    },
    [autoFix, checkSaved, finish, load, projectId, refreshProjects, setBalance, setSteers, setStream],
  );

  // Handlers change identity (e.g. when the balance updates); the socket must not, or a running
  // task would lose its connection. It lives as long as this project screen.
  const handlers = useRef({ onMessage, watch });
  useEffect(() => {
    handlers.current = { onMessage, watch };
  }, [onMessage, watch]);

  useEffect(() => {
    const s = new CodaqSocket(() => handlers.current.watch());
    socket.current = s;
    const off = s.onMessage((m) => void handlers.current.onMessage(m));
    s.watch(projectId);
    const timer = setInterval(() => handlers.current.watch(), WATCH_MS);
    const sub = AppState.addEventListener("change", (state) => {
      if (state !== "active") return;
      // iOS suspends the app in the background and Android may kill the socket: don't wait for
      // the next tick, and treat the silence while suspended as reason to check the saved state.
      if (streamRef.current) {
        lastCheckAt.current = 0;
        handlers.current.watch();
      } else void s.reconnect();
    });
    return () => {
      off();
      clearInterval(timer);
      sub.remove();
      s.close();
    };
  }, [projectId]);

  const send = useCallback(
    async (rawPrompt: string, opts: { fixError?: string; auto?: boolean; model?: string; securityFix?: boolean; plan?: boolean; spec?: boolean; specTask?: boolean; planFrom?: string; planSteps?: string[]; attachments?: string[]; autonomy?: "ask" | "auto"; phase?: { run: number; mode: "auto" | "ask" } } = {}) => {
      if (streamRef.current) return;
      // A pasted key never leaves the phone (the server checks again).
      if (onlySecrets(rawPrompt)) {
        setNotice({ kind: "info", text: SECRET_REMOVED_MESSAGE });
        return;
      }
      const prompt = maskChatSecrets(rawPrompt).text;
      if (!opts.auto) {
        autoFixUsed.current = false;
        setNotice(null);
      }
      if ((me?.balanceMicro ?? 0) < MIN_BALANCE_TO_GENERATE) {
        setNotice({ kind: "upgrade", text: "You're out of credits." });
        return;
      }
      streamText.current = "";
      setSteers([]);
      setPermission(null);
      setQuestion(null);
      setSecret(null);
      const now = Date.now();
      task.current = { generationId: null, baselineCreatedAt: latestCreatedAt.current, startedAt: now };
      lastEventAt.current = now;
      lastCheckAt.current = now;
      idleChecks.current = 0;
      lastPrompt.current = prompt;
      setStream({ generationId: null, stage: "connecting", prompt, plan: [], message: "", writing: null, filesWritten: [], created: [], summarizing: false, costMicro: 0 });
      try {
        await socket.current!.send({ action: "generate", projectId, prompt, model: opts.model ?? modelRef.current, fixError: opts.fixError, autonomy: opts.autonomy ?? autonomyRef.current, ...(opts.securityFix ? { securityFix: true } : {}), ...(opts.spec ? { spec: true } : opts.specTask ? { specTask: true } : opts.plan ? { plan: true } : {}), ...(opts.attachments?.length ? { attachments: opts.attachments } : {}), ...(opts.planFrom ? { planFrom: opts.planFrom } : {}) , ...(opts.phase ? { phase: opts.phase } : {}), ...(opts.planFrom && opts.planSteps?.length ? { planSteps: opts.planSteps } : {}), ...(boardOn ? { board: true } : {}) });
      } catch (e) {
        task.current = null;
        setStream(null);
        setNotice({ kind: "error", text: userMessage(e) });
      }
    },
    [me?.balanceMicro, boardOn, projectId, setSteers, setStream],
  );
  useEffect(() => {
    sendRef.current = send;
  }, [send]);

  /** A message typed while the agent works: steering, or the answer to its question. */
  const steer = useCallback(
    (text: string, opts: { queue?: boolean } = {}) => {
      const cur = streamRef.current;
      if (!cur) return;
      // "stop" typed while it works means the Stop button, not a message to the agent.
      if (isStopRequest(text) && !question) {
        stopRef.current();
        return;
      }
      const id = newId();
      // Queue (Settings → AI & agent): held back and run as the next task when this one ends.
      if (opts.queue) {
        setSteers([...steersRef.current, { id, text, status: "waiting" }]);
        return;
      }
      const canSend = Boolean(cur.generationId) && cur.mode === "agent";
      if (canSend) void socket.current?.send({ action: "steer", generationId: cur.generationId!, clientId: id, text });
      setSteers([...steersRef.current, { id, text, status: canSend ? "sent" : "queued" }]);
    },
    [setSteers, question],
  );

  const stop = useCallback(() => {
    const cur = streamRef.current;
    if (!cur || cur.stopping) return;
    // Shown at once; before the task has an id, the Stop goes out with its first status.
    setStream({ ...cur, stopping: true });
    if (cur.generationId)
      void socket.current?.send({ action: "stop", generationId: cur.generationId }).catch(() => {
        if (streamRef.current) setStream({ ...streamRef.current, stopping: false });
        setNotice({ kind: "error", text: "Couldn't reach Codaq to stop the task. Check your connection and try again." });
      });
  }, [setStream]);
  useEffect(() => {
    stopRef.current = stop;
  }, [stop]);

  const decide = useCallback((requestId: string, decision: "approved" | "denied", note?: string) => {
    const id = streamRef.current?.generationId;
    if (id) void socket.current?.send({ action: "permission", generationId: id, requestId, decision, ...(note ? { note } : {}) });
    setPermission(null);
  }, []);

  /** Build Board steering of the running task (pause, plan edits, revert, reject a change). */
  const boardControl = useCallback((control: BoardControlInput) => {
    const id = streamRef.current?.generationId;
    if (id) void socket.current?.send({ action: "board", generationId: id, clientId: `b${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`, control });
  }, []);

  /** Answers a secret request: the value (stored encrypted by the server) or null to skip. */
  const answerSecret = useCallback((requestId: string, value: string | null) => {
    const id = streamRef.current?.generationId;
    if (!id) return;
    setSecret((s) => (s?.requestId === requestId ? { ...s, sending: true, error: undefined } : s));
    socket.current
      ?.send({ action: "secret", generationId: id, requestId, value })
      .catch(() => setSecret((s) => (s?.requestId === requestId ? { ...s, sending: false, error: "Couldn't reach Codaq. Try again." } : s)));
  }, []);

  /** Runtime problems reported by the preview WebView after a build. */
  const onPreviewProblems = useCallback(
    (problems: string[]) => {
      if (awaitingCheck.current) autoFix(problems);
    },
    [autoFix],
  );

  return {
    project,
    setProject,
    files,
    generations,
    loadError,
    setLoadError,
    stream,
    notice,
    setNotice,
    permission,
    question,
    secret,
    answerSecret,
    steers,
    load,
    send,
    /** Phased build: auto-continue or ask after each phase (takes effect at the next boundary). */
    phaseMode: (mode: "auto" | "ask") => void socket.current?.send({ action: "phase_mode", projectId, mode }).catch(() => undefined),
    /** The prompt of the last task (for retrying it on Codaq's models). */
    lastPrompt: () => lastPrompt.current,
    steer,
    stop,
    decide,
    boardControl,
    /** The stage draws the Build Board. */
    board: boardOn,
    onPreviewProblems,
    recoveries,
    /** Diagnostics builds: drop the socket like the OS does, to exercise recovery. */
    simulateDrop: () => socket.current?.simulateDrop(),
  };
}

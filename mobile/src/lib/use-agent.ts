import { useCallback, useEffect, useRef, useState } from "react";
import { AppState } from "react-native";
import { MIN_BALANCE_TO_GENERATE } from "@codaq/core";
import type { FileMap } from "@codaq/core/preview";
import { projectsApi, type Generation, type Project } from "./api";
import { liveParse } from "./live-parse";
import { useSession } from "./session";
import { CodaqSocket, type ServerMessage } from "./ws";

/**
 * The build loop for one project, ported from apps/web/src/app/(app)/workspace/page.tsx:
 * send a prompt over the WebSocket, stream the agent's plan/files/summary, then reload the
 * saved project. Also handles permission requests, questions (answered as a steer message),
 * one automatic fix when the build or the preview reports problems, and recovery when the OS
 * drops the socket mid-task (the worker posts to the old connection, so we poll for the result).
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
  summarizing: boolean;
  costMicro: number;
}

export type Notice = { kind: "error" | "info" | "upgrade"; text: string };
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
export interface SentMessage {
  id: string;
  text: string;
  status: "queued" | "sent" | "applied";
}

const UPGRADE_CODES = new Set(["INSUFFICIENT_BALANCE", "FREE_CAPACITY", "AGENT_NOT_IN_PLAN", "MODEL_NOT_IN_PLAN"]);
const POLL_MS = 4_000;
const POLL_FOR_MS = 15 * 60_000;
const newId = () => `m${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;

export function useAgent(projectId: string, model: string) {
  const { me, setBalance, refreshProjects } = useSession();
  const [project, setProject] = useState<Project | null>(null);
  const [files, setFiles] = useState<FileMap>({});
  const [generations, setGenerations] = useState<Generation[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [stream, setStreamState] = useState<StreamState | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [permission, setPermission] = useState<PendingPermission | null>(null);
  const [question, setQuestion] = useState<PendingQuestion | null>(null);
  const [steers, setSteersState] = useState<SentMessage[]>([]);

  const socket = useRef<CodaqSocket | null>(null);
  const streamRef = useRef<StreamState | null>(null);
  const steersRef = useRef<SentMessage[]>([]);
  const streamText = useRef("");
  const baseFiles = useRef<FileMap>({});
  const generationCount = useRef(0);
  const autoFixUsed = useRef(false);
  const awaitingCheck = useRef(false);
  const polling = useRef<ReturnType<typeof setInterval> | null>(null);
  const modelRef = useRef(model);
  const sendRef = useRef<(prompt: string, opts?: { fixError?: string; auto?: boolean }) => Promise<void>>(async () => undefined);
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
    setProject(p.project);
    setFiles(p.files);
    baseFiles.current = p.files;
    setGenerations(g.generations);
    generationCount.current = g.generations.length;
    return p;
  }, [projectId]);

  const stopPolling = useCallback(() => {
    if (polling.current) clearInterval(polling.current);
    polling.current = null;
  }, []);

  const finish = useCallback(() => {
    stopPolling();
    setStream(null);
    setPermission(null);
    setQuestion(null);
    streamText.current = "";
  }, [setStream, stopPolling]);

  /** The socket dropped mid-task: the server keeps working, so wait for the saved result. */
  const recover = useCallback(() => {
    const cur = streamRef.current;
    if (!cur || polling.current) return;
    setStream({ ...cur, stage: "reconnecting" });
    const startedWith = generationCount.current;
    const until = Date.now() + POLL_FOR_MS;
    polling.current = setInterval(async () => {
      try {
        const { generations: list } = await projectsApi.generations(projectId);
        if (list.length > startedWith || Date.now() > until) {
          finish();
          setSteers([]);
          await load();
          void refreshProjects();
          if (list.length <= startedWith) setNotice({ kind: "info", text: "Lost the connection to this task. Check back in a moment or send your request again." });
        }
      } catch {
        /* offline: keep polling until the deadline */
      }
    }, POLL_MS);
  }, [finish, load, projectId, refreshProjects, setSteers, setStream]);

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
      const cur = streamRef.current;
      if (!cur) return;
      if (cur.generationId && m.type !== "error" && m.generationId !== cur.generationId) return;
      switch (m.type) {
        case "notice":
          setNotice({ kind: "info", text: m.message });
          return;
        case "status": {
          const mode = m.mode ?? cur.mode;
          setStream({ ...cur, generationId: m.generationId, stage: m.stage, mode, modelLabel: m.modelLabel ?? cur.modelLabel });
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
          return;
        case "permission_resolved":
          setPermission((p) => (p?.requestId === m.requestId ? null : p));
          return;
        case "question":
          setQuestion({ requestId: m.requestId, question: m.question, options: m.options });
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
            summarizing: parsed.summarizing,
            costMicro: m.costMicro,
          });
          return;
        }
        case "done": {
          setBalance(m.balanceMicro);
          finish();
          const unapplied = m.stopped === "user" ? [] : steersRef.current.filter((s) => s.status !== "applied");
          setSteers([]);
          if (m.stopped === "balance") setNotice({ kind: "upgrade", text: "Generation paused: your balance ran out. Upgrade your plan to resume." });
          else if (m.stopped === "limit") setNotice({ kind: "info", text: "The response hit its length limit. Ask Codaq to continue to finish the remaining files." });
          await load().catch(() => undefined);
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
          setNotice({ kind: UPGRADE_CODES.has(m.code) ? "upgrade" : "error", text: m.message });
      }
    },
    [autoFix, finish, load, refreshProjects, setBalance, setSteers, setStream],
  );

  // Handlers change identity (e.g. when the balance updates); the socket must not, or a running
  // task would lose its connection. It lives as long as this project screen.
  const handlers = useRef({ onMessage, recover });
  useEffect(() => {
    handlers.current = { onMessage, recover };
  }, [onMessage, recover]);

  useEffect(() => {
    const s = new CodaqSocket(() => {
      if (streamRef.current) handlers.current.recover();
    });
    socket.current = s;
    const off = s.onMessage((m) => void handlers.current.onMessage(m));
    const sub = AppState.addEventListener("change", (state) => {
      if (state !== "active") return;
      if (streamRef.current && !s.connected) handlers.current.recover();
      else void s.reconnect();
    });
    return () => {
      off();
      sub.remove();
      s.close();
      stopPolling();
    };
  }, [projectId, stopPolling]);

  const send = useCallback(
    async (prompt: string, opts: { fixError?: string; auto?: boolean } = {}) => {
      if (streamRef.current) return;
      if (!opts.auto) {
        autoFixUsed.current = false;
        setNotice(null);
      }
      if ((me?.balanceMicro ?? 0) < MIN_BALANCE_TO_GENERATE) {
        setNotice({ kind: "upgrade", text: "You're out of credits. Upgrade your plan to keep building." });
        return;
      }
      streamText.current = "";
      setSteers([]);
      setPermission(null);
      setQuestion(null);
      setStream({ generationId: null, stage: "connecting", prompt, plan: [], message: "", writing: null, filesWritten: [], summarizing: false, costMicro: 0 });
      try {
        await socket.current!.send({ action: "generate", projectId, prompt, model: modelRef.current, fixError: opts.fixError, autonomy: "ask" });
      } catch (e) {
        setStream(null);
        setNotice({ kind: "error", text: (e as Error).message });
      }
    },
    [me?.balanceMicro, projectId, setSteers, setStream],
  );
  useEffect(() => {
    sendRef.current = send;
  }, [send]);

  /** A message typed while the agent works: steering, or the answer to its question. */
  const steer = useCallback(
    (text: string) => {
      const cur = streamRef.current;
      if (!cur) return;
      const id = newId();
      const canSend = Boolean(cur.generationId) && cur.mode === "agent";
      if (canSend) void socket.current?.send({ action: "steer", generationId: cur.generationId!, clientId: id, text });
      setSteers([...steersRef.current, { id, text, status: canSend ? "sent" : "queued" }]);
    },
    [setSteers],
  );

  const stop = useCallback(() => {
    const id = streamRef.current?.generationId;
    if (id) void socket.current?.send({ action: "stop", generationId: id });
  }, []);

  const decide = useCallback((requestId: string, decision: "approved" | "denied") => {
    const id = streamRef.current?.generationId;
    if (id) void socket.current?.send({ action: "permission", generationId: id, requestId, decision });
    setPermission(null);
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
    steers,
    load,
    send,
    steer,
    stop,
    decide,
    onPreviewProblems,
  };
}

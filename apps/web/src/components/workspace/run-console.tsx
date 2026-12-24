"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ExternalLink, Loader2, Play, Square, TerminalSquare } from "lucide-react";
import { formatUsd } from "@codaq/core";
import { cn } from "@codaq/ui";
import { api } from "@/lib/api";

interface RunView {
  runId: string;
  status: "STARTING" | "RUNNING" | "STOPPING" | "STOPPED" | "FAILED";
  language: string;
  startedAt: string;
  maxEndsAt: string;
  stoppedAt?: string;
  stopReason?: string;
  minutes?: number;
  chargedMicro?: number;
  previewUrl?: string;
}

const POLL_MS = 2500;

/**
 * Runs the project's backend (Python, Node or Go) in a cloud container and streams its logs.
 * Polling doubles as the heartbeat that keeps the run alive while this panel is open.
 */
export function RunConsole({ projectId, onBalanceChange }: { projectId: string; onBalanceChange: () => void }) {
  const [run, setRun] = useState<RunView | null>(null);
  const [lines, setLines] = useState<string[]>([]);
  const [usage, setUsage] = useState<{ used: number; limit: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const logToken = useRef<string | undefined>(undefined);
  const bottom = useRef<HTMLDivElement>(null);

  const active = run && (run.status === "STARTING" || run.status === "RUNNING");

  useEffect(() => {
    api<{ run: RunView | null; dailyMinutes: { used: number; limit: number } }>(`/projects/${projectId}/runs`)
      .then((r) => {
        setRun(r.run);
        setUsage(r.dailyMinutes);
      })
      .catch((e) => setError((e as Error).message));
  }, [projectId]);

  const poll = useCallback(async () => {
    if (!run) return;
    const q = logToken.current ? `?logToken=${encodeURIComponent(logToken.current)}` : "";
    const r = await api<{ run: RunView; logs: string[]; logToken?: string }>(`/projects/${projectId}/runs/${run.runId}${q}`);
    if (r.logs.length) setLines((l) => [...l, ...r.logs].slice(-2000));
    logToken.current = r.logToken;
    setRun(r.run);
    if (r.run.status === "STOPPED") onBalanceChange();
  }, [projectId, run, onBalanceChange]);

  useEffect(() => {
    if (!active) return;
    const t = setInterval(() => void poll().catch(() => undefined), POLL_MS);
    return () => clearInterval(t);
  }, [active, poll]);

  useEffect(() => {
    bottom.current?.scrollIntoView({ block: "end" });
  }, [lines.length]);

  async function start() {
    setBusy(true);
    setError(null);
    setLines([]);
    logToken.current = undefined;
    try {
      setRun((await api<{ run: RunView }>(`/projects/${projectId}/runs`, { method: "POST" })).run);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function stop() {
    if (!run) return;
    setBusy(true);
    try {
      setRun((await api<{ run: RunView }>(`/projects/${projectId}/runs/${run.runId}/stop`, { method: "POST" })).run);
      onBalanceChange();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex h-full flex-col bg-[#0b0b0e]">
      <div className="flex items-center gap-3 border-b border-line-soft px-4 py-2.5">
        {active ? (
          <button type="button" onClick={() => void stop()} disabled={busy} className="btn-outline px-3 py-1.5 text-xs">
            {busy ? <Loader2 className="size-3.5 animate-spin" /> : <Square className="size-3.5" />} Stop
          </button>
        ) : (
          <button type="button" onClick={() => void start()} disabled={busy} className="btn-primary px-3 py-1.5 text-xs">
            {busy ? <Loader2 className="size-3.5 animate-spin" /> : <Play className="size-3.5" />} Run backend
          </button>
        )}
        <span className={cn("flex items-center gap-1.5 text-xs", run?.status === "RUNNING" ? "text-success" : active ? "text-pink" : "text-slate")}>
          <span className={cn("size-1.5 rounded-full", run?.status === "RUNNING" ? "bg-success" : active ? "animate-pulse bg-pink" : "bg-slate/60")} />
          {run ? (run.status === "STARTING" ? "Starting container…" : run.status === "RUNNING" ? `Running (${run.language})` : `Stopped${run.stopReason ? ` · ${run.stopReason}` : ""}`) : "Not running"}
        </span>
        {run?.previewUrl && run.status === "RUNNING" && (
          <a href={run.previewUrl} target="_blank" rel="noreferrer noopener" className="ml-auto inline-flex items-center gap-1 text-xs text-pink hover:underline">
            Open app <ExternalLink className="size-3" />
          </a>
        )}
        <span className={cn("text-[11px] text-slate", !(run?.previewUrl && run.status === "RUNNING") && "ml-auto")}>
          {usage && `${usage.used}/${usage.limit} min today`}
          {run?.status === "STOPPED" && run.chargedMicro !== undefined && ` · charged ${formatUsd(run.chargedMicro, { precision: 4 })}`}
        </span>
      </div>

      {error && <p className="border-b border-danger/30 bg-danger/10 px-4 py-2 text-xs text-[#ffb3c1]">{error}</p>}

      <div className="flex-1 overflow-y-auto p-4 font-mono text-xs leading-relaxed text-slate-2">
        {lines.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center text-center text-slate">
            <TerminalSquare className="mb-3 size-7" strokeWidth={1.5} />
            <p className="max-w-sm font-sans text-sm">
              Run Python, Node or Go backends in a private cloud container. It stops after 5 idle minutes and is billed per minute from your credit.
            </p>
          </div>
        ) : (
          lines.map((l, i) => (
            <div key={i} className={cn("whitespace-pre-wrap", l.startsWith("▶") && "text-pink", /error|traceback|exception/i.test(l) && "text-[#ff8fa3]")}>
              {l}
            </div>
          ))
        )}
        <div ref={bottom} />
      </div>
    </div>
  );
}

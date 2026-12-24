"use client";

import { useState } from "react";
import { Check, CircleDashed, Layers, Loader2, Pause, Play, RotateCcw, X } from "lucide-react";
import { cn } from "@codaq/ui";
import type { PhaseInfo } from "@/lib/api";

const usd = (m?: number) => `$${((m ?? 0) / 1e6).toFixed(2)}`;

function PhaseList({ info, running }: { info: PhaseInfo; running?: number }) {
  return (
    <ol className="space-y-1.5" aria-label="Phases">
      {info.phases.map((p) => {
        const isRunning = running === p.n && !p.done;
        const failed = info.kind === "phase" && info.n === p.n && info.passed === false && !p.done;
        return (
          <li key={p.n} className="flex items-start gap-2 text-[13px] leading-snug" data-phase={p.n} data-done={p.done || undefined}>
            {p.done ? (
              <Check className="mt-0.5 size-3.5 shrink-0 text-success" aria-label="Done" />
            ) : isRunning ? (
              <Loader2 className="mt-0.5 size-3.5 shrink-0 animate-spin text-pink" aria-label="In progress" />
            ) : failed ? (
              <X className="mt-0.5 size-3.5 shrink-0 text-warning" aria-label="Didn't pass yet" />
            ) : (
              <CircleDashed className="mt-0.5 size-3.5 shrink-0 text-slate" aria-label="Not started" />
            )}
            <span className={cn("min-w-0", p.done ? "text-white/80" : "text-white/90")}>
              <span className="font-medium">
                {p.n}. {p.title}
              </span>
              {p.detail ? <span className="text-slate"> — {p.detail}</span> : null}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

/**
 * Phased build. The plan card (a large request): the phases, the expected cost, and Start with
 * the choice of auto-continue or asking after each phase; Edit changes the plan. The phase card
 * (after each phase): its real test results are in the reply above; this shows progress and the
 * next step (Continue, Retry, or Pause after the phase that's running).
 */
export function PhaseCard({
  info,
  latest,
  busy,
  onStart,
  onEditPlan,
  onPauseAfter,
}: {
  info: PhaseInfo;
  /** Only the latest reply offers actions. */
  latest: boolean;
  /** A task is running on the project. */
  busy: boolean;
  onStart?: (run: number, mode: "auto" | "ask") => void;
  onEditPlan?: () => void;
  onPauseAfter?: () => void;
}) {
  const [mode, setMode] = useState<"auto" | "ask">(info.mode ?? "auto");
  const allDone = info.phases.length > 0 && info.phases.every((p) => p.done);
  const runningNext = info.queued && info.next ? info.next.n : undefined;
  return (
    <div className="overflow-hidden rounded-xl border border-white/10 bg-white/[0.03]" data-testid={info.kind === "plan" ? "phase-plan" : "phase-progress"}>
      <p className="flex items-center gap-2 border-b border-white/[0.06] px-4 py-2.5 text-xs font-medium text-slate-2">
        <Layers className="size-3.5 text-pink" /> {info.kind === "plan" ? "Phased build" : `Phase ${info.n} of ${info.total}`}
        <span className="ml-auto text-[11px] font-normal text-slate" data-testid="phase-status">
          {info.status}
        </span>
      </p>
      <div className="space-y-3 px-4 py-3">
        <PhaseList info={info} running={runningNext} />
        {info.kind === "plan" && info.estimate ? <p className="text-xs text-slate-2">{info.estimate.text}</p> : null}
        {info.kind === "phase" && info.costMicro !== undefined ? (
          <p className="text-[11px] text-slate">
            This phase {usd(info.costMicro)} · project so far {usd(info.totalMicro)}
          </p>
        ) : null}
      </div>
      {latest && !busy && !allDone && info.next && onStart ? (
        <div className="space-y-2.5 border-t border-white/[0.06] px-4 py-3">
          <fieldset className="flex flex-wrap gap-x-4 gap-y-1.5 text-xs text-slate-2">
            <legend className="sr-only">After each phase</legend>
            <label className="flex cursor-pointer items-center gap-1.5">
              <input type="radio" name={`phase-mode-${info.n ?? 0}`} checked={mode === "auto"} onChange={() => setMode("auto")} className="accent-pink" /> Auto-continue
            </label>
            <label className="flex cursor-pointer items-center gap-1.5">
              <input type="radio" name={`phase-mode-${info.n ?? 0}`} checked={mode === "ask"} onChange={() => setMode("ask")} className="accent-pink" /> Ask me after each phase
            </label>
          </fieldset>
          <div className="flex flex-wrap gap-2">
            <button type="button" className="btn-primary px-3.5 py-1.5 text-xs" onClick={() => onStart(info.next!.n, mode)}>
              {info.kind === "phase" && info.passed === false ? <RotateCcw className="size-3.5" /> : <Play className="size-3.5" />}
              {info.kind === "plan" ? "Start building" : info.passed === false ? `Retry Phase ${info.next.n}` : `Continue to Phase ${info.next.n}`}
            </button>
            {onEditPlan ? (
              <button type="button" className="btn-outline px-3.5 py-1.5 text-xs" onClick={onEditPlan}>
                Edit the plan
              </button>
            ) : null}
          </div>
        </div>
      ) : null}
      {latest && busy && info.queued && onPauseAfter ? (
        <div className="border-t border-white/[0.06] px-4 py-2.5">
          <button type="button" className="btn-ghost px-2 py-1 text-xs" onClick={onPauseAfter}>
            <Pause className="size-3.5" /> Pause after this phase
          </button>
        </div>
      ) : null}
    </div>
  );
}

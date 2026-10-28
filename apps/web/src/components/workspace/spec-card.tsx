"use client";

import { CircleCheck, Circle, FileText, ListChecks, Play, PlayCircle } from "lucide-react";
import { runAllTasksPrompt, runTaskPrompt, type SpecSummary } from "@codaq/core";
import { cn } from "@codaq/ui";

/**
 * Spec mode (like Kiro's specs): the spec a reply wrote, with its three files and its task list.
 * The owner reviews or edits the files, then runs one task at a time or all of them in order.
 */
export function SpecCard({
  spec,
  onOpenFile,
  onRun,
  onEdit,
}: {
  spec: SpecSummary;
  onOpenFile: (path: string) => void;
  /** Absent while a task is running or for viewers. */
  onRun?: (prompt: string) => void;
  onEdit?: () => void;
}) {
  const left = spec.total - spec.done;
  return (
    <div className="overflow-hidden rounded-xl border border-white/10 bg-white/[0.03]">
      <p className="flex items-center gap-2 border-b border-white/[0.06] px-4 py-2.5 text-xs font-medium text-slate-2">
        <ListChecks className="size-3.5 text-pink" /> Spec · {spec.name}
        <span className="ml-auto text-[11px] font-normal text-slate tabular-nums">
          {spec.total ? `${spec.done}/${spec.total} tasks done` : "No tasks yet"}
        </span>
      </p>
      <div className="flex flex-wrap gap-1.5 px-4 pt-3">
        {(
          [
            ["requirements.md", "Requirements", spec.hasRequirements],
            ["design.md", "Design", spec.hasDesign],
            ["tasks.md", "Tasks", spec.hasTasks],
          ] as const
        ).map(([file, label, has]) => (
          <button
            key={file}
            type="button"
            disabled={!has}
            onClick={() => onOpenFile(`${spec.dir}${file}`)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 px-2.5 py-1 text-xs text-white/85 transition hover:border-pink/40 hover:text-white disabled:opacity-40"
            title={`Open ${spec.dir}${file}`}
          >
            <FileText className="size-3.5 text-slate-2" /> {label}
          </button>
        ))}
      </div>
      {spec.tasks.length > 0 && (
        <ol className="space-y-1 px-4 py-3">
          {spec.tasks.slice(0, 16).map((t) => (
            <li key={t.id} className={cn("flex items-start gap-2 text-[13.5px] leading-snug", t.sub && "pl-5", t.done ? "text-slate" : "text-white/90")}>
              {t.done ? <CircleCheck className="mt-0.5 size-3.5 shrink-0 text-success" /> : <Circle className="mt-0.5 size-3.5 shrink-0 text-slate" />}
              <span className="min-w-0 flex-1">
                <span className="tabular-nums text-slate">{t.id}.</span> {t.title}
              </span>
              {!t.done && onRun && spec.next?.id === t.id && (
                <button type="button" onClick={() => onRun(runTaskPrompt(spec.name, t))} className="shrink-0 rounded-md px-1.5 text-[11px] text-pink hover:bg-pink/10" title="Run this task">
                  Run
                </button>
              )}
            </li>
          ))}
          {spec.tasks.length > 16 && <li className="pl-5 text-xs text-slate">… {spec.tasks.length - 16} more in tasks.md</li>}
        </ol>
      )}
      {(onRun || onEdit) && (
        <div className="flex flex-wrap gap-2 border-t border-white/[0.06] px-4 py-3">
          {onRun && spec.next && (
            <button type="button" onClick={() => onRun(runTaskPrompt(spec.name, spec.next!))} className="btn-primary px-3.5 py-1.5 text-xs">
              <Play className="size-3.5" /> Run task {spec.next.id}
            </button>
          )}
          {onRun && left > 1 && (
            <button type="button" onClick={() => onRun(runAllTasksPrompt(spec.name))} className="btn-outline px-3.5 py-1.5 text-xs">
              <PlayCircle className="size-3.5" /> Run all {left}
            </button>
          )}
          {onEdit && (
            <button type="button" onClick={onEdit} className="btn-outline px-3.5 py-1.5 text-xs">
              Change the spec
            </button>
          )}
          {spec.total > 0 && left === 0 && <span className="self-center text-xs text-success">All tasks done</span>}
        </div>
      )}
    </div>
  );
}

/** Above the message box while a spec has open tasks: progress and the next task, one tap away. */
export function SpecBar({ spec, onRun, onOpen }: { spec: SpecSummary; onRun?: (prompt: string) => void; onOpen: () => void }) {
  if (!spec.next) return null;
  const pct = spec.total ? Math.round((spec.done / spec.total) * 100) : 0;
  return (
    <div className="mx-3 mt-2 flex items-center gap-2 rounded-xl border border-white/10 bg-white/[0.03] px-3 py-2 text-xs">
      <button type="button" onClick={onOpen} className="flex min-w-0 flex-1 items-center gap-2 text-left" title="Open tasks.md">
        <ListChecks className="size-3.5 shrink-0 text-pink" />
        <span className="min-w-0 flex-1 truncate text-white/85">
          {spec.name} · next: {spec.next.id}. {spec.next.title}
        </span>
        <span className="shrink-0 tabular-nums text-slate">
          {spec.done}/{spec.total}
        </span>
        <span aria-hidden className="hidden h-1 w-12 shrink-0 overflow-hidden rounded-full bg-white/10 sm:block">
          <span className="block h-full bg-pink" style={{ width: `${pct}%` }} />
        </span>
      </button>
      {onRun && (
        <button type="button" onClick={() => onRun(runTaskPrompt(spec.name, spec.next!))} className="shrink-0 rounded-full bg-pink px-2.5 py-1 font-medium text-white">
          Run
        </button>
      )}
    </div>
  );
}

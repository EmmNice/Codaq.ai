"use client";

import { useEffect, useState } from "react";
import { Check, FileMinus2, FilePen, FilePlus2, Loader2, MessageCircleQuestion, ShieldAlert, X } from "lucide-react";
import { cn } from "@codaq/ui";
import { api, type Generation } from "@/lib/api";

interface FileChange {
  path: string;
  status: "created" | "edited" | "deleted";
  added: number;
  removed: number;
  diff: string;
  truncated?: boolean;
}

/**
 * Details of one finished task: every step it took (Steps) and what it changed in each file
 * (Changes, as a diff). The chat itself stays short; this is for anyone who wants the full story.
 */
export function TaskDetails({ projectId, generation, onClose, onOpenFile }: { projectId: string; generation: Generation; onClose: () => void; onOpenFile?: (path: string) => void }) {
  const [tab, setTab] = useState<"steps" | "changes">(generation.steps?.length ? "steps" : "changes");
  const [changes, setChanges] = useState<FileChange[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  useEffect(() => {
    api<{ changes: FileChange[] }>(`/projects/${projectId}/changes/${generation.generationId}`).then(
      (r) => {
        setChanges(r.changes);
        setOpen(r.changes[0]?.path ?? null);
      },
      (e) => setError((e as Error).message),
    );
  }, [projectId, generation.generationId]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  const steps = generation.steps ?? [];
  const added = (changes ?? []).reduce((n, c) => n + c.added, 0);
  const removed = (changes ?? []).reduce((n, c) => n + c.removed, 0);
  return (
    <div className="fixed inset-0 z-50" role="dialog" aria-modal="true" aria-label="Task details">
      <div className="absolute inset-0 bg-black/50" onClick={onClose} />
      <aside className="absolute inset-y-0 right-0 flex w-full max-w-2xl flex-col border-l border-line-soft bg-charcoal shadow-2xl">
        <div className="flex items-start gap-3 border-b border-line-soft px-5 py-4">
          <div className="min-w-0 flex-1">
            <h2 className="font-semibold text-white">Details</h2>
            <p className="mt-0.5 truncate text-xs text-slate" title={generation.prompt}>
              {generation.prompt}
            </p>
          </div>
          <button type="button" onClick={onClose} className="btn-ghost p-1.5" aria-label="Close">
            <X className="size-4" />
          </button>
        </div>
        <div className="flex gap-1 border-b border-line-soft px-3 py-2 text-sm">
          {(
            [
              ["steps", `Steps${steps.length ? ` (${steps.length})` : ""}`],
              ["changes", `Changes${changes ? ` (${changes.length})` : ""}`],
            ] as const
          ).map(([id, label]) => (
            <button key={id} type="button" onClick={() => setTab(id)} className={cn("rounded-lg px-3 py-1.5 transition", tab === id ? "bg-pink/10 text-white" : "text-slate hover:text-white")}>
              {label}
            </button>
          ))}
          {changes && changes.length > 0 && (
            <span className="ml-auto self-center font-mono text-xs">
              <span className="text-success">+{added}</span> <span className="text-danger">−{removed}</span>
            </span>
          )}
        </div>
        <div className="flex-1 overflow-y-auto p-4">
          {tab === "steps" &&
            (steps.length ? (
              <ol className="space-y-1.5">
                {steps.map((line, i) => {
                  const failed = line.startsWith("!");
                  const waiting = line.startsWith("?");
                  const done = line.startsWith("+");
                  const label = line.replace(/^[+!?]\s*/, "");
                  return (
                    <li key={i} className="flex items-start gap-2.5 text-sm text-slate-2">
                      <span className="mt-0.5 w-5 shrink-0 text-right font-mono text-[11px] text-slate">{i + 1}</span>
                      {failed ? <ShieldAlert className="mt-0.5 size-4 shrink-0 text-warning" /> : waiting ? <MessageCircleQuestion className="mt-0.5 size-4 shrink-0 text-pink" /> : done ? <Check className="mt-0.5 size-4 shrink-0 text-success" /> : <span className="mt-1.5 size-2 shrink-0 rounded-full bg-slate/50" />}
                      <span className={cn(!done && !failed && !waiting && "text-slate")}>{label}</span>
                    </li>
                  );
                })}
              </ol>
            ) : (
              <p className="text-sm text-slate">This task didn&apos;t record its steps (it ran before step history was kept).</p>
            ))}
          {tab === "changes" &&
            (error ? (
              <p className="text-sm text-danger">{error}</p>
            ) : !changes ? (
              <div className="flex justify-center py-10">
                <Loader2 className="size-5 animate-spin text-slate" />
              </div>
            ) : changes.length === 0 ? (
              <p className="text-sm text-slate">No file changes were recorded for this task.</p>
            ) : (
              <ul className="space-y-2">
                {changes.map((c) => {
                  const Icon = c.status === "created" ? FilePlus2 : c.status === "deleted" ? FileMinus2 : FilePen;
                  const expanded = open === c.path;
                  return (
                    <li key={c.path} className="overflow-hidden rounded-xl border border-line-soft bg-obsidian">
                      <button type="button" onClick={() => setOpen(expanded ? null : c.path)} aria-expanded={expanded} className="flex w-full items-center gap-2 px-3 py-2 text-left">
                        <Icon className={cn("size-4 shrink-0", c.status === "created" ? "text-success" : c.status === "deleted" ? "text-danger" : "text-slate")} />
                        <span className="min-w-0 flex-1 truncate font-mono text-xs text-white">{c.path}</span>
                        <span className="shrink-0 font-mono text-[11px]">
                          <span className="text-success">+{c.added}</span> <span className="text-danger">−{c.removed}</span>
                        </span>
                      </button>
                      {expanded && (
                        <div className="border-t border-line-soft">
                          {c.diff ? (
                            <pre className="max-h-[60vh] overflow-auto py-2 font-mono text-[11.5px] leading-[1.55]">
                              {c.diff.split("\n").map((l, i) =>
                                l === "@@" ? (
                                  <div key={i} className="my-1 bg-white/[0.04] px-3 text-slate">⋯</div>
                                ) : (
                                  <div key={i} className={cn("px-3 whitespace-pre", l[0] === "+" ? "bg-success/10 text-[#b7f5cf]" : l[0] === "-" ? "bg-danger/10 text-[#ffc2cd]" : "text-slate-2")}>
                                    {l || " "}
                                  </div>
                                ),
                              )}
                            </pre>
                          ) : (
                            <p className="px-3 py-2 text-xs text-slate">This file is too large to show here.</p>
                          )}
                          <div className="flex items-center gap-3 border-t border-line-soft px-3 py-1.5 text-[11px] text-slate">
                            {c.truncated && <span>Shortened</span>}
                            {onOpenFile && c.status !== "deleted" && (
                              <button type="button" onClick={() => onOpenFile(c.path)} className="ml-auto hover:text-white">
                                Open in Code
                              </button>
                            )}
                          </div>
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            ))}
        </div>
      </aside>
    </div>
  );
}

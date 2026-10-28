"use client";

import { useEffect, useRef, useState } from "react";
import { Check, ClipboardList, GitPullRequest, ListChecks, Paperclip, Plus } from "lucide-react";
import { cn } from "@codaq/ui";

/**
 * The chat box's "+" (like Replit): attach images or a video, Plan mode (paid) and work on a
 * repository, in one menu, so the box keeps only the essentials (model, mic, send).
 */
export function PlusMenu({
  onFiles,
  attachDisabled,
  planMode,
  onPlanModeChange,
  specMode,
  onSpecModeChange,
  onRepo,
  disabled,
}: {
  onFiles?: (f: FileList) => void;
  attachDisabled?: boolean;
  /** Paid plans only: omit to hide Plan mode. */
  planMode?: boolean;
  onPlanModeChange?: (v: boolean) => void;
  /** Paid plans only: omit to hide Spec mode. */
  specMode?: boolean;
  onSpecModeChange?: (v: boolean) => void;
  onRepo?: () => void;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", esc);
    };
  }, [open]);
  if (!onFiles && !onPlanModeChange && !onSpecModeChange && !onRepo) return null;
  const item = "flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-sm text-white transition hover:bg-white/5 disabled:opacity-40";
  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        disabled={disabled}
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label="More options"
        title="Attach, Plan mode, repository"
        className={cn("flex size-8 items-center justify-center rounded-full text-slate-2 transition hover:bg-white/[0.06] hover:text-white disabled:opacity-40", open && "bg-white/[0.06] text-white")}
      >
        <Plus className={cn("size-5 transition", open && "rotate-45")} />
      </button>
      {open && (
        <div role="menu" className="absolute bottom-full left-0 z-30 mb-2 w-64 rounded-xl border border-line bg-charcoal p-1 shadow-2xl shadow-black/60">
          {onFiles && (
            <button type="button" role="menuitem" disabled={attachDisabled} className={item} onClick={() => (setOpen(false), input.current?.click())}>
              <Paperclip className="size-4 text-slate-2" /> Attach images or a video
            </button>
          )}
          {onPlanModeChange && (
            <button type="button" role="menuitemcheckbox" aria-checked={Boolean(planMode)} className={item} onClick={() => (setOpen(false), onPlanModeChange(!planMode))}>
              <ClipboardList className="size-4 text-slate-2" />
              <span className="min-w-0 flex-1">
                <span className="block">Plan mode</span>
                <span className="block text-[11px] text-slate">Review a plan before anything is built</span>
              </span>
              {planMode && <Check className="size-4 text-pink" />}
            </button>
          )}
          {onSpecModeChange && (
            <button type="button" role="menuitemcheckbox" aria-checked={Boolean(specMode)} className={item} onClick={() => (setOpen(false), onSpecModeChange(!specMode))}>
              <ListChecks className="size-4 text-slate-2" />
              <span className="min-w-0 flex-1">
                <span className="block">Spec mode</span>
                <span className="block text-[11px] text-slate">Requirements, design and tasks, then build task by task</span>
              </span>
              {specMode && <Check className="size-4 text-pink" />}
            </button>
          )}
          {onRepo && (
            <button type="button" role="menuitem" className={item} onClick={() => (setOpen(false), onRepo())}>
              <GitPullRequest className="size-4 text-slate-2" /> Work on a repository
            </button>
          )}
        </div>
      )}
      {onFiles && (
        <input
          ref={input}
          type="file"
          accept="image/png,image/jpeg,image/webp,image/gif,video/mp4,video/quicktime,video/webm"
          multiple
          hidden
          onChange={(e) => {
            if (e.target.files?.length) onFiles(e.target.files);
            e.target.value = "";
          }}
        />
      )}
    </div>
  );
}

/** Shown next to "+" while Plan mode is on, so it's never a hidden state. Tap to turn it off. */
export function PlanPill({ onOff, label = "Plan" }: { onOff: () => void; label?: "Plan" | "Spec" }) {
  const Icon = label === "Spec" ? ListChecks : ClipboardList;
  return (
    <button type="button" onClick={onOff} title={`${label} mode is on. Click to build directly.`} className="inline-flex items-center gap-1 rounded-full bg-pink/20 px-2.5 py-1 text-xs text-white ring-1 ring-pink/40">
      <Icon className="size-3.5" /> {label} <span className="text-white/60">×</span>
    </button>
  );
}

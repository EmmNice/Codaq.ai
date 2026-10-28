"use client";

import { useEffect, useRef, useState } from "react";
import { Check, ChevronDown, ClipboardList, GitPullRequest, Hammer, ListChecks, Paperclip, Plus } from "lucide-react";
import { cn } from "@codaq/ui";

/**
 * The chat box's "+" (like Replit): attach images or a video and work on a repository, in one menu.
 * Build / Plan / Spec is its own always-visible switch (ModeSwitch) next to the model.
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
    <div ref={ref} className="relative shrink-0">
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

export type ComposerMode = "build" | "plan" | "spec";
const MODE_INFO: Record<ComposerMode, { label: string; hint: string; icon: typeof Hammer }> = {
  build: { label: "Build", hint: "Codaq makes the change right away", icon: Hammer },
  plan: { label: "Plan", hint: "Review a plan before anything is built", icon: ClipboardList },
  spec: { label: "Spec", hint: "Requirements, design and tasks, then build task by task", icon: ListChecks },
};

/**
 * Always in the message box (paid plans): how Codaq handles the next message. Stays visible while
 * a task runs (disabled), so switching between Build, Plan and Spec is one tap and never hidden.
 */
export function ModeSwitch({ mode, onChange, disabled, specs = true }: { mode: ComposerMode; onChange: (m: ComposerMode) => void; disabled?: boolean; specs?: boolean }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  // The switch sits mid-row, so a menu anchored to it ran off the right edge on phones. It opens
  // above the button, shifted left as far as needed to stay 12px inside the screen.
  const [place, setPlace] = useState<{ left: number; bottom: number; width: number } | null>(null);
  const toggle = () => {
    if (!open && button.current) {
      const r = button.current.getBoundingClientRect();
      const width = Math.min(256, window.innerWidth - 24);
      setPlace({ left: Math.max(12, Math.min(r.left, window.innerWidth - width - 12)), bottom: window.innerHeight - r.top + 8, width });
    }
    setOpen((v) => !v);
  };
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    const shut = () => setOpen(false);
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", esc);
    window.addEventListener("resize", shut);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", esc);
      window.removeEventListener("resize", shut);
    };
  }, [open]);
  const cur = MODE_INFO[mode];
  const Icon = cur.icon;
  const options = (Object.keys(MODE_INFO) as ComposerMode[]).filter((m) => specs || m !== "spec");
  return (
    <div ref={ref} className="relative shrink-0">
      <button
        type="button"
        ref={button}
        disabled={disabled}
        onClick={toggle}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`Mode: ${cur.label}. Change mode`}
        title={cur.hint}
        className={cn(
          "inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2.5 py-1.5 text-xs transition disabled:opacity-50",
          mode === "build" ? "border border-line text-slate-2 hover:border-pink/50 hover:text-white" : "bg-pink/20 text-white ring-1 ring-pink/40",
        )}
      >
        <Icon className="size-3.5" /> {cur.label}
        <ChevronDown className={cn("size-3 text-white/60 transition", open && "rotate-180")} />
      </button>
      {open && (
        <div role="menu" style={place ?? undefined} className="fixed z-50 rounded-xl border border-line bg-charcoal p-1 shadow-2xl shadow-black/60">
          {options.map((m) => {
            const o = MODE_INFO[m];
            const I = o.icon;
            return (
              <button
                key={m}
                type="button"
                role="menuitemradio"
                aria-checked={m === mode}
                onClick={() => (setOpen(false), onChange(m))}
                className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-sm text-white transition hover:bg-white/5"
              >
                <I className="size-4 text-slate-2" />
                <span className="min-w-0 flex-1">
                  <span className="block">{o.label}</span>
                  <span className="block text-[11px] text-slate">{o.hint}</span>
                </span>
                {m === mode && <Check className="size-4 text-pink" />}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

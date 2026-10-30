"use client";

import { useState } from "react";
import { Archive, Eye, EyeOff, Loader2, Trash2, Wand2, Check } from "lucide-react";
import type { DraftMeta } from "@/lib/api";
import { confirmDialog } from "@/components/app/confirm";

/**
 * Work Codaq kept aside instead of replacing the current version (capability safeDrafts): a
 * result whose required checks failed, or a task that stopped before finishing. The app keeps
 * running its last working version until the user keeps fixing, applies or discards the draft.
 */
export function DraftsBanner({
  drafts,
  previewing,
  busy,
  disabled,
  onPreview,
  onKeepFixing,
  onApply,
  onDiscard,
}: {
  drafts: DraftMeta[];
  /** The draft whose files the preview shows right now, if any. */
  previewing: string | null;
  /** The draft an action is running on. */
  busy: string | null;
  /** A task is running, or the user can't edit this project. */
  disabled: boolean;
  onPreview: (draftId: string | null) => void;
  onKeepFixing: (draft: DraftMeta) => void;
  onApply: (draft: DraftMeta) => void;
  onDiscard: (draft: DraftMeta) => void;
}) {
  const [open, setOpen] = useState(false);
  if (!drafts.length) return null;
  const shown = open ? drafts : drafts.slice(0, 1);
  return (
    <div className="border-b border-line-soft bg-charcoal/80 px-3 py-2" role="region" aria-label="Drafts">
      {shown.map((d) => {
        const failed = d.kind === "failed";
        const why = failed ? (d.failures[0] ?? "Its checks didn't pass.") : "The task stopped before it finished.";
        const isBusy = busy === d.draftId;
        return (
          <div key={d.draftId} className="flex flex-wrap items-center gap-2 py-1" data-draft={d.draftId}>
            <Archive className="size-4 shrink-0 text-amber-300" />
            <div className="min-w-0 flex-1">
              <p className="text-xs text-white">
                {failed ? "Draft kept: these changes don't pass the checks yet" : "Draft kept: work from a task that stopped"}
                <span className="text-slate"> · {d.changed.length} file{d.changed.length === 1 ? "" : "s"} · your app still runs version {d.baseVersion}</span>
              </p>
              <p className="truncate font-mono text-[11px] text-slate-2" title={[d.prompt, ...d.failures].join("\n")}>
                {why}
              </p>
            </div>
            <div className="flex shrink-0 items-center gap-1">
              <button type="button" className="btn-ghost px-2 py-1 text-xs" aria-pressed={previewing === d.draftId} onClick={() => onPreview(previewing === d.draftId ? null : d.draftId)} disabled={isBusy}>
                {previewing === d.draftId ? <EyeOff className="size-3.5" /> : <Eye className="size-3.5" />} {previewing === d.draftId ? "Back to current" : "Preview draft"}
              </button>
              <button type="button" className="btn-primary px-2.5 py-1 text-xs" onClick={() => onKeepFixing(d)} disabled={disabled || isBusy}>
                <Wand2 className="size-3.5" /> Keep fixing
              </button>
              <button
                type="button"
                className="btn-ghost px-2 py-1 text-xs"
                disabled={disabled || isBusy}
                onClick={async () => {
                  const ok = await confirmDialog({
                    title: "Apply this draft anyway?",
                    body: failed
                      ? `It becomes the current version even though its checks fail (${why}). It isn't published; your published app doesn't change. The version before stays in the history.`
                      : "It becomes the current version even though the task didn't finish. It isn't published; your published app doesn't change. The version before stays in the history.",
                    confirmLabel: "Apply anyway",
                  });
                  if (ok) onApply(d);
                }}
              >
                {isBusy ? <Loader2 className="size-3.5 animate-spin" /> : <Check className="size-3.5" />} Apply anyway
              </button>
              <button
                type="button"
                className="btn-ghost px-2 py-1 text-xs text-slate hover:text-danger"
                aria-label="Discard draft"
                disabled={disabled || isBusy}
                onClick={async () => {
                  const ok = await confirmDialog({ title: "Discard this draft?", body: "Its changes are deleted. Your current version doesn't change.", confirmLabel: "Discard", danger: true });
                  if (ok) onDiscard(d);
                }}
              >
                <Trash2 className="size-3.5" /> Discard
              </button>
            </div>
          </div>
        );
      })}
      {drafts.length > 1 && (
        <button type="button" className="mt-1 text-[11px] text-slate hover:text-white" onClick={() => setOpen((o) => !o)}>
          {open ? "Show fewer" : `${drafts.length - 1} more draft${drafts.length > 2 ? "s" : ""}`}
        </button>
      )}
    </div>
  );
}

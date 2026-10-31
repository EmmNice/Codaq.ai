"use client";

/**
 * The Build Board: the plan, what Codaq is doing now, and every step's work as typed cards
 * (@codaq/core build-board). Live it can be steered: edit the plan, approve or modify sensitive
 * steps, reject a file change, revert to a checkpoint. Finished, it is the saved record of the build.
 */
import { useEffect, useMemo, useState } from "react";
import { formatDuration, plainNow, retryLabel, stepDigest, type BuildBoard, type BuildEvent, type BuildEventStatus, type PlanStep, type SummaryDetails } from "@codaq/core";
import { cn } from "@codaq/ui";
import {
  ArrowDown,
  ArrowUp,
  Ban,
  Check,
  ChevronRight,
  Circle,
  ClipboardList,
  Eye,
  FilePen,
  Flag,
  Globe,
  Loader2,
  Lightbulb,
  Minus,
  Pause,
  Pencil,
  Play,
  Plus,
  RotateCcw,
  Rocket,
  ShieldAlert,
  Square,
  SquareTerminal,
  Trash2,
  TriangleAlert,
  Webhook,
  X,
} from "lucide-react";
import { DetailView } from "./timeline";
import { Markdown } from "./markdown";
import { confirmDialog } from "@/components/app/confirm";

export interface BoardHandlers {
  /** The task is running (steering is possible). */
  live: boolean;
  onPlanChange?: (steps: { id?: string; title: string }[]) => void;
  onDecide?: (requestId: string, decision: "approved" | "denied", note?: string) => void;
  onRevert?: (checkpointId: string) => void;
  onRejectEdit?: (eventId: string, path: string) => void;
  onEditFile?: (path: string) => void;
  onPreview?: () => void;
  onPublish?: () => void;
  onContinue?: () => void;
}

export function StatusIcon({ status, className }: { status: BuildEventStatus; className?: string }) {
  const c = cn("size-3.5 shrink-0", className);
  switch (status) {
    case "running":
      return <Loader2 className={cn(c, "animate-spin text-pink")} aria-label="Running" />;
    case "done":
      return <Check className={cn(c, "text-success")} aria-label="Done" />;
    case "failed":
      return <X className={cn(c, "text-danger")} aria-label="Failed" />;
    case "skipped":
      return <Minus className={cn(c, "text-slate")} aria-label="Skipped" />;
    case "awaiting_approval":
      return <ShieldAlert className={cn(c, "text-warning")} aria-label="Waiting for you" />;
    default:
      return <Circle className={cn(c, "text-slate/60")} aria-label="Not started" />;
  }
}

const STATUS_LABEL: Record<BuildEventStatus, string> = { pending: "Not started", running: "In progress", done: "Done", failed: "Failed", skipped: "Skipped", awaiting_approval: "Waiting for you" };

const DETAIL_KEY = "codaq.board.details";

/** Simple by default (like other app builders): steps in plain words; "Show details" for every file, command and test. */
function useDetailed(): [boolean, (v: boolean) => void] {
  const [on, setOn] = useState(() => typeof window !== "undefined" && window.localStorage.getItem(DETAIL_KEY) === "1");
  return [on, (v) => {
    setOn(v);
    if (typeof window !== "undefined") window.localStorage.setItem(DETAIL_KEY, v ? "1" : "0");
  }];
}

export function BuildBoardView({ board, handlers }: { board: BuildBoard; handlers: BoardHandlers }) {
  const [detailed, setDetailed] = useDetailed();
  const stepGroups = board.groups.filter((g) => g.step);
  // Work outside the plan's steps: only what needs the user (approvals, an open problem) in the simple view.
  const loose = board.groups.filter((g) => !g.step).flatMap((g) => g.events);
  const looseShown = detailed ? [] : loose.filter((e) => (e.type === "approval_request" && e.status === "awaiting_approval") || (e.type === "error" && e === loose.filter((x) => x.type === "error").at(-1) && !loose.some((x) => x.timestamp > e.timestamp && x.status === "done" && x.type !== "thinking")));
  return (
    <div className="space-y-3" data-testid="build-board">
      {board.plan.length > 0 && <PlanPanel board={board} onChange={handlers.live ? handlers.onPlanChange : undefined} />}
      <div className="flex justify-end">
        <button type="button" onClick={() => setDetailed(!detailed)} aria-pressed={detailed} className="rounded-md px-2 py-1 text-[11px] text-slate hover:bg-white/10 hover:text-white" data-testid="board-details-toggle">
          {detailed ? "Hide details" : "Show details"}
        </button>
      </div>
      {detailed ? (
        <div className="space-y-4">
          {board.groups.map((g, i) => (
            <StepGroup key={g.step?.id ?? `loose-${i}`} index={g.step ? board.plan.findIndex((s) => s.id === g.step!.id) : -1} step={g.step} events={g.events} handlers={handlers} />
          ))}
        </div>
      ) : (
        <div className="space-y-2">
          {stepGroups.map((g) => (
            <SimpleStep key={g.step!.id} step={g.step!} index={board.plan.findIndex((s) => s.id === g.step!.id)} events={g.events} handlers={handlers} />
          ))}
          {looseShown.map((e) => (
            <EventCard key={e.id} event={e} handlers={handlers} />
          ))}
        </div>
      )}
      {board.summary && <SummaryCard event={board.summary} handlers={handlers} />}
    </div>
  );
}

// ── A. Plan panel ─────────────────────────────────────────────────────────────────────────────

function PlanPanel({ board, onChange }: { board: BuildBoard; onChange?: (steps: { id?: string; title: string }[]) => void }) {
  const [editing, setEditing] = useState(false);
  return (
    <section className="overflow-hidden rounded-xl border border-white/10 bg-white/[0.03]" aria-label="Plan">
      <header className="flex items-center gap-2 border-b border-white/[0.06] px-3.5 py-2 text-xs font-medium text-slate-2">
        <ClipboardList className="size-3.5 text-pink" /> Plan
        <span className="tabular-nums text-slate">
          {board.counts.done}/{board.counts.total}
        </span>
        {board.planEditedBy === "user" && <span className="rounded-full bg-white/[0.06] px-1.5 py-0.5 text-[10px] text-slate-2">edited by you</span>}
        {onChange && !editing && (
          <button type="button" onClick={() => setEditing(true)} className="ml-auto flex items-center gap-1 rounded-md px-2 py-1 text-[11px] text-white hover:bg-white/10">
            <Pencil className="size-3" /> Edit plan
          </button>
        )}
      </header>
      {!editing ? (
        <ol className="space-y-0.5 px-2 py-2">
          {board.plan.map((s, i) => (
            <li key={s.id} className={cn("flex items-start gap-2 rounded-md px-1.5 py-1 text-[13.5px]", s.status === "running" && "bg-pink/[0.07]")}>
              <StatusIcon status={s.status} className="mt-[3px]" />
              <span className="w-4 shrink-0 text-right text-[12px] tabular-nums text-slate">{i + 1}.</span>
              <span className={cn("min-w-0 flex-1 break-words", s.status === "done" ? "text-slate-2" : s.status === "skipped" ? "text-slate line-through" : "text-white")}>{s.title}</span>
              {s.status !== "pending" && s.status !== "done" && <span className="shrink-0 text-[11px] text-slate">{STATUS_LABEL[s.status]}</span>}
            </li>
          ))}
        </ol>
      ) : (
        <PlanEditor
          initial={board.plan}
          saveLabel="Update plan"
          hint="Codaq picks up the new plan at its next step. Finished steps stay finished."
          onCancel={() => setEditing(false)}
          onSave={(steps) => {
            onChange?.(steps);
            setEditing(false);
          }}
        />
      )}
    </section>
  );
}

/** Edit, reorder, add and delete plan steps (the board while building, the plan card before). */
export function PlanEditor({ initial, onSave, onCancel, saveLabel, hint }: { initial: { id?: string; title: string; status?: BuildEventStatus }[]; onSave: (steps: { id?: string; title: string }[]) => void; onCancel: () => void; saveLabel: string; hint?: string }) {
  const [draft, setDraft] = useState(() => initial.map((s, i) => ({ ...s, key: s.id ?? `k${i}` })));
  const [seq, setSeq] = useState(0);
  const move = (i: number, d: -1 | 1) =>
    setDraft((cur) => {
      const next = [...cur];
      const j = i + d;
      if (j < 0 || j >= next.length) return cur;
      [next[i], next[j]] = [next[j]!, next[i]!];
      return next;
    });
  const steps = draft.map((s) => ({ ...(s.id ? { id: s.id } : {}), title: s.title.trim() })).filter((s) => s.title.length >= 2);
  return (
    <div className="space-y-1.5 px-2.5 py-2.5">
      {draft.map((s, i) => (
        <div key={s.key} className="flex items-center gap-1.5">
          <span className="w-4 shrink-0 text-right text-[12px] tabular-nums text-slate">{i + 1}.</span>
          <input
            value={s.title}
            onChange={(e) => setDraft((cur) => cur.map((x, k) => (k === i ? { ...x, title: e.target.value } : x)))}
            aria-label={`Step ${i + 1}`}
            placeholder="Describe the step"
            className="min-w-0 flex-1 rounded-md border border-white/10 bg-black/30 px-2 py-1.5 text-[13px] text-white outline-none focus:border-pink/60"
          />
          <IconButton label="Move up" onClick={() => move(i, -1)} disabled={i === 0}>
            <ArrowUp className="size-3.5" />
          </IconButton>
          <IconButton label="Move down" onClick={() => move(i, 1)} disabled={i === draft.length - 1}>
            <ArrowDown className="size-3.5" />
          </IconButton>
          <IconButton label="Delete step" onClick={() => setDraft((cur) => cur.filter((_, k) => k !== i))} disabled={s.status === "done" || draft.length === 1}>
            <Trash2 className="size-3.5" />
          </IconButton>
        </div>
      ))}
      <div className="flex flex-wrap items-center gap-2 pt-1">
        <button
          type="button"
          onClick={() => {
            setSeq((n) => n + 1);
            setDraft((cur) => [...cur, { title: "", key: `new-${seq}` }]);
          }}
          className="btn-ghost flex items-center gap-1 px-2 py-1 text-xs"
        >
          <Plus className="size-3.5" /> Add step
        </button>
        <span className="flex-1" />
        <button type="button" onClick={onCancel} className="btn-outline px-3 py-1.5 text-xs">
          Cancel
        </button>
        <button type="button" onClick={() => steps.length && onSave(steps)} disabled={!steps.length} className="btn-primary px-3 py-1.5 text-xs disabled:opacity-50">
          {saveLabel}
        </button>
      </div>
      {hint && <p className="px-1 text-[11px] text-slate">{hint}</p>}
    </div>
  );
}

function IconButton({ label, onClick, disabled, children }: { label: string; onClick: () => void; disabled?: boolean; children: React.ReactNode }) {
  return (
    <button type="button" aria-label={label} title={label} onClick={onClick} disabled={disabled} className="grid size-7 shrink-0 place-items-center rounded-md text-slate-2 hover:bg-white/10 hover:text-white disabled:opacity-30">
      {children}
    </button>
  );
}

// ── B. Now doing ──────────────────────────────────────────────────────────────────────────────

/** Pinned above the message box while a build runs: what's happening, for how long, and the controls. */
export function NowDoingBar({ board, stopping, onPause, onResume, onStop }: { board: BuildBoard | null; stopping?: boolean; onPause?: () => void; onResume?: () => void; onStop: () => void }) {
  const [now, setNow] = useState(() => Date.now());
  const [shownAt] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  const paused = board ? isPaused(board) : false;
  const step = board?.currentStep;
  const title = stopping ? "Stopping" : paused ? "Paused. Codaq waits until you resume." : plainNow(board?.now, step);
  // One timer: how long this build has been running (from its first event, never in the future).
  const first = board?.startedAt ? Date.parse(board.startedAt) : shownAt;
  const startedAt = Number.isFinite(first) && first <= now ? first : shownAt;
  return (
    <div className="mx-3 -mb-1 space-y-1.5 rounded-t-xl border border-b-0 border-white/10 bg-charcoal-2/95 px-3 py-2 backdrop-blur" aria-live="polite" data-testid="now-doing">
      <div className="flex items-start gap-2 text-xs">
        {paused ? <Pause className="mt-px size-3.5 shrink-0 text-warning" /> : <Loader2 className="mt-px size-3.5 shrink-0 animate-spin text-pink" />}
        <p className="min-w-0 flex-1 break-words text-white">{title}</p>
        <span className="shrink-0 text-[11px] tabular-nums text-slate" aria-label="Time building">
          {formatDuration(now - startedAt)}
        </span>
      </div>
      <div className="flex flex-wrap items-center gap-2 pl-[22px]">
        {step && !paused && (
          <p className="min-w-0 flex-1 basis-40 break-words text-[11px] text-slate">
            Step {board!.plan.findIndex((s) => s.id === step.id) + 1} of {board!.plan.length} · {step.title}
          </p>
        )}
        <div className="ml-auto flex shrink-0 gap-1.5">
          {(onPause || onResume) && (
            <button
              type="button"
              onClick={paused ? onResume : onPause}
              disabled={stopping}
              className="flex items-center gap-1 rounded-md border border-white/10 px-2.5 py-1 text-[11px] text-white hover:bg-white/10 disabled:opacity-60"
            >
              {paused ? <Play className="size-3" /> : <Pause className="size-3" />} {paused ? "Resume" : "Pause"}
            </button>
          )}
          <button type="button" onClick={onStop} disabled={stopping} className="flex items-center gap-1 rounded-md border border-danger/40 px-2.5 py-1 text-[11px] text-white hover:bg-danger/15 disabled:opacity-60" data-testid="board-stop">
            <Square className="size-3 fill-current" /> {stopping ? "Stopping…" : "Stop"}
          </button>
        </div>
      </div>
    </div>
  );
}

/** The newest pause event is still waiting: the build is paused. */
export function isPaused(board: BuildBoard): boolean {
  const last = [...board.events].reverse().find((e) => e.id.startsWith("pause-"));
  return last?.status === "pending";
}

// ── C. Activity feed: the simple view ──

/** One plan step in plain words: what it's doing, what changed, whether its checks passed. */
function SimpleStep({ step, index, events, handlers }: { step: PlanStep; index: number; events: BuildEvent[]; handlers: BoardHandlers }) {
  const [open, setOpen] = useState(false);
  const d = stepDigest(events);
  const running = step.status === "running";
  const problem = d.openProblem;
  return (
    <section aria-label={`Step ${index + 1}: ${step.title}`} className={cn("rounded-xl border px-3 py-2.5", running ? "border-pink/30 bg-pink/[0.04]" : "border-white/[0.07] bg-white/[0.02]")}>
      <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open} className="flex w-full items-start gap-2 text-left">
        <StatusIcon status={step.status} className="mt-[3px]" />
        <span className="min-w-0 flex-1">
          <span className="block text-[14px] break-words text-white">{step.title}</span>
          {running && d.note && <span className="mt-0.5 block text-[13px] break-words text-slate-2">{d.note}</span>}
          {d.line && <span className="mt-0.5 block text-[12px] text-slate">{d.line}</span>}
        </span>
        {events.length > 0 && <ChevronRight className={cn("mt-[3px] size-3.5 shrink-0 text-slate transition", open && "rotate-90")} />}
      </button>
      {problem && (
        <p className="mt-2 ml-6 flex items-start gap-1.5 text-[12.5px] text-[#ffd0d9]">
          <TriangleAlert className="mt-[2px] size-3.5 shrink-0 text-danger" />
          {problem.details?.attempt ? (problem.details.attempt >= (problem.details.maxAttempts ?? 3) ? "Codaq couldn't fix a problem here after 3 tries and needs your help." : `Found a problem and is fixing it. ${retryLabel(problem.details.attempt, problem.details.maxAttempts)}`) : "Found a problem and is fixing it."}
        </p>
      )}
      {d.waiting.map((e) => (
        <div key={e.id} className="mt-2">
          <ApprovalCard e={e} handlers={handlers} />
        </div>
      ))}
      {d.checkpoint?.details?.checkpointId && handlers.onRevert && !open && (
        <div className="mt-1.5 ml-6">
          <CheckpointRow e={d.checkpoint} handlers={handlers} compact />
        </div>
      )}
      {open && (
        <div className="mt-2 ml-[6px] space-y-1.5 border-l border-white/10 pl-3">
          {events.filter((e) => !(e.type === "approval_request" && e.status === "awaiting_approval")).map((e) => (
            <EventCard key={e.id} event={e} handlers={handlers} />
          ))}
        </div>
      )}
    </section>
  );
}

// ── C. Activity feed: details ──────────────────────────────────────────────────────────────────────────

function StepGroup({ step, index, events, handlers }: { step?: PlanStep; index: number; events: BuildEvent[]; handlers: BoardHandlers }) {
  if (!events.length && !step) return null;
  return (
    <section aria-label={step ? `Step ${index + 1}: ${step.title}` : "Other work"}>
      {step && (
        <h3 className="mb-1.5 flex items-start gap-2 text-[13px] font-medium text-white">
          <StatusIcon status={step.status} className="mt-[3px]" />
          <span className="min-w-0 flex-1 break-words">
            <span className="text-slate">Step {index + 1} · </span>
            {step.title}
          </span>
        </h3>
      )}
      <div className={cn("space-y-1.5", step && "border-l border-white/10 pl-3 ml-[6px]")}>
        {events.map((e) => (
          <EventCard key={e.id} event={e} handlers={handlers} />
        ))}
      </div>
    </section>
  );
}

const hasDetail = (e: BuildEvent) => {
  const d = e.details;
  return Boolean(d && (d.diff || d.code || d.output || d.text || d.problems?.length || d.command));
};

function EventCard({ event: e, handlers }: { event: BuildEvent; handlers: BoardHandlers }) {
  switch (e.type) {
    case "thinking":
      return <ThinkingRow e={e} />;
    case "file_edit":
      return <FileEditCard e={e} handlers={handlers} />;
    case "command":
      return <WorkRow e={e} icon={<SquareTerminal className="size-3.5 shrink-0 text-slate-2" />} chip={e.details?.exitCode !== undefined ? `exit ${e.details.exitCode}` : undefined} />;
    case "browser_test":
      return <TestRow e={e} icon={<Globe className="size-3.5 shrink-0 text-slate-2" />} chip={e.details?.viewport} />;
    case "api_test":
      return <TestRow e={e} icon={<Webhook className="size-3.5 shrink-0 text-slate-2" />} chip={e.details?.httpStatus ? String(e.details.httpStatus) : undefined} />;
    case "error":
      return <ErrorCard e={e} />;
    case "checkpoint":
      return <CheckpointRow e={e} handlers={handlers} />;
    case "approval_request":
      return <ApprovalCard e={e} handlers={handlers} />;
    default:
      return null;
  }
}

/** Narration reads as text; reasoning and lookups are quiet rows that open. */
function ThinkingRow({ e }: { e: BuildEvent }) {
  const [open, setOpen] = useState(false);
  if (e.id.startsWith("n") && !hasDetail(e)) return <p className="text-[14px] leading-relaxed break-words text-white/85">{e.title}</p>;
  if (e.id.startsWith("pause-")) {
    return (
      <p className="flex items-center gap-2 text-[12.5px] text-warning">
        <Pause className="size-3.5" /> {e.title}
      </p>
    );
  }
  const reasoning = e.title === "Reasoning";
  return (
    <div>
      <button type="button" onClick={() => hasDetail(e) && setOpen((v) => !v)} aria-expanded={hasDetail(e) ? open : undefined} className={cn("flex w-full items-start gap-2 rounded px-1 py-0.5 text-left text-[12.5px] text-slate-2", hasDetail(e) && "hover:bg-white/[0.04]")}>
        {e.status === "running" ? <Loader2 className="mt-[2px] size-3.5 shrink-0 animate-spin text-pink" /> : <Lightbulb className="mt-[2px] size-3.5 shrink-0 text-slate" />}
        <span className={cn("min-w-0 flex-1 break-words", reasoning && "italic")}>{reasoning && !open ? firstLine(e.details?.text) : e.title}</span>
        {hasDetail(e) && <ChevronRight className={cn("mt-[2px] size-3.5 shrink-0 text-slate transition", open && "rotate-90")} />}
      </button>
      {open && (reasoning ? <p className="ml-6 py-1 text-[12.5px] whitespace-pre-wrap text-slate-2 italic">{e.details?.text}</p> : <DetailView d={e.details!} />)}
    </div>
  );
}

const firstLine = (t?: string) => (t ?? "").split("\n").find((l) => l.trim())?.trim() ?? "Reasoning";

function FileEditCard({ e, handlers }: { e: BuildEvent; handlers: BoardHandlers }) {
  const [open, setOpen] = useState(false);
  const d = e.details ?? {};
  const rejected = e.status === "skipped";
  return (
    <div className={cn("rounded-lg border bg-white/[0.02]", rejected ? "border-white/[0.06] opacity-70" : e.status === "failed" ? "border-danger/30" : "border-white/[0.08]")}>
      <button type="button" onClick={() => hasDetail(e) && setOpen((v) => !v)} aria-expanded={hasDetail(e) ? open : undefined} className="flex w-full items-start gap-2 px-2.5 py-2 text-left">
        {e.status === "running" ? <Loader2 className="mt-[2px] size-3.5 shrink-0 animate-spin text-pink" /> : e.status === "failed" ? <X className="mt-[2px] size-3.5 shrink-0 text-danger" /> : <FilePen className="mt-[2px] size-3.5 shrink-0 text-slate-2" />}
        <span className="min-w-0 flex-1">
          <span className={cn("block text-[13px] break-words text-white", rejected && "line-through")}>{e.title}</span>
          {d.path && <span className="block font-mono text-[11px] break-all text-slate">{d.path}</span>}
        </span>
        <span className="flex shrink-0 items-center gap-1.5 font-mono text-[11px] tabular-nums">
          {d.created && <span className="rounded bg-white/[0.06] px-1 text-slate-2">new</span>}
          {d.deleted && <span className="rounded bg-white/[0.06] px-1 text-slate-2">deleted</span>}
          {d.added !== undefined && <span className="text-success">+{d.added}</span>}
          {d.removed !== undefined && <span className="text-[#ffb3c1]">−{d.removed}</span>}
        </span>
        {hasDetail(e) && <ChevronRight className={cn("mt-[2px] size-3.5 shrink-0 text-slate transition", open && "rotate-90")} />}
      </button>
      {open && <div className="px-1 pb-1.5">{<DetailView d={{ ...d, path: undefined }} />}</div>}
      {e.status === "done" && d.path && (handlers.onRejectEdit || handlers.onEditFile) && (
        <div className="flex flex-wrap gap-1.5 border-t border-white/[0.06] px-2.5 py-1.5">
          {handlers.onRejectEdit && (
            <button
              type="button"
              onClick={async () => {
                const ok = await confirmDialog({ title: "Reject this change?", body: handlers.live ? `${d.path} goes back to how it was before this edit, and Codaq is told not to make it again.` : `${d.path} goes back to how it was before this task. Your other files stay as they are.`, confirmLabel: "Reject change" });
                if (ok) handlers.onRejectEdit!(e.id, d.path!);
              }}
              className="flex items-center gap-1 rounded-md px-2 py-1 text-[11px] text-slate-2 hover:bg-white/10 hover:text-white"
            >
              <Ban className="size-3" /> Reject this change
            </button>
          )}
          {handlers.onEditFile && (
            <button type="button" onClick={() => handlers.onEditFile!(d.path!)} className="flex items-center gap-1 rounded-md px-2 py-1 text-[11px] text-slate-2 hover:bg-white/10 hover:text-white">
              <Pencil className="size-3" /> Edit manually
            </button>
          )}
        </div>
      )}
    </div>
  );
}

function WorkRow({ e, icon, chip }: { e: BuildEvent; icon: React.ReactNode; chip?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="rounded-lg border border-white/[0.06] bg-black/20">
      <button type="button" onClick={() => hasDetail(e) && setOpen((v) => !v)} aria-expanded={hasDetail(e) ? open : undefined} className="flex w-full items-start gap-2 px-2.5 py-1.5 text-left">
        {e.status === "done" ? icon : <StatusIcon status={e.status} className="mt-[2px]" />}
        <span className={cn("min-w-0 flex-1 text-[13px] break-words", e.status === "failed" ? "text-[#ffb3c1]" : "text-white/90")}>{e.title}</span>
        {chip && <span className={cn("shrink-0 rounded px-1.5 font-mono text-[11px]", e.status === "failed" ? "bg-danger/15 text-[#ffb3c1]" : "bg-white/[0.06] text-slate-2")}>{chip}</span>}
        {hasDetail(e) && <ChevronRight className={cn("mt-[2px] size-3.5 shrink-0 text-slate transition", open && "rotate-90")} />}
      </button>
      {open && e.details && <div className="px-1 pb-1.5"><DetailView d={e.details} /></div>}
    </div>
  );
}

function TestRow({ e, icon, chip }: { e: BuildEvent; icon: React.ReactNode; chip?: string }) {
  const [open, setOpen] = useState(false);
  const pass = e.status === "done";
  return (
    <div className={cn("rounded-lg border", pass ? "border-success/25 bg-success/[0.04]" : e.status === "failed" ? "border-danger/30 bg-danger/[0.05]" : "border-white/[0.08] bg-white/[0.02]")}>
      <button type="button" onClick={() => (hasDetail(e) || e.details?.screenshot) && setOpen((v) => !v)} aria-expanded={open} className="flex w-full items-start gap-2 px-2.5 py-1.5 text-left">
        {e.status === "running" ? <Loader2 className="mt-[2px] size-3.5 shrink-0 animate-spin text-pink" /> : icon}
        <span className="min-w-0 flex-1 text-[13px] break-words text-white/90">{e.title}</span>
        {chip && <span className="shrink-0 rounded bg-white/[0.06] px-1.5 font-mono text-[11px] text-slate-2">{chip}</span>}
        {e.status !== "running" && <span className={cn("shrink-0 rounded-full px-1.5 text-[11px] font-medium", pass ? "bg-success/15 text-success" : "bg-danger/15 text-[#ffb3c1]")}>{pass ? "Pass" : "Fail"}</span>}
      </button>
      {open && (
        <div className="px-1 pb-1.5">
          {/* eslint-disable-next-line @next/next/no-img-element -- a test screenshot on the assets CDN, shown as is */}
          {e.details?.screenshot && <img src={e.details.screenshot} alt="Screenshot from the test" className="mx-1.5 mb-1 max-h-72 rounded border border-white/10" />}
          {e.details && hasDetail(e) && <DetailView d={e.details} />}
        </div>
      )}
    </div>
  );
}

function ErrorCard({ e }: { e: BuildEvent }) {
  const [open, setOpen] = useState(false);
  const d = e.details ?? {};
  return (
    <div className="rounded-lg border border-danger/35 bg-danger/[0.07]" role="status">
      <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open} className="flex w-full items-start gap-2 px-2.5 py-2 text-left">
        <TriangleAlert className="mt-[2px] size-3.5 shrink-0 text-danger" />
        <span className="min-w-0 flex-1 text-[13px] break-words text-[#ffd0d9]">{e.title}</span>
        {d.attempt !== undefined && (
          <span className="flex shrink-0 items-center gap-0.5 pt-1" aria-label={`Try ${d.attempt} of ${d.maxAttempts ?? 3}`}>
            {Array.from({ length: d.maxAttempts ?? 3 }, (_, i) => (
              <span key={i} className={cn("size-1.5 rounded-full", i < d.attempt! ? "bg-danger" : "bg-white/15")} />
            ))}
          </span>
        )}
        {hasDetail(e) && <ChevronRight className={cn("mt-[2px] size-3.5 shrink-0 text-slate transition", open && "rotate-90")} />}
      </button>
      {open && hasDetail(e) && <div className="px-1 pb-1.5"><DetailView d={d} /></div>}
    </div>
  );
}

function CheckpointRow({ e, handlers, compact }: { e: BuildEvent; handlers: BoardHandlers; compact?: boolean }) {
  const id = e.details?.checkpointId;
  return (
    <div className={cn("flex flex-wrap items-center gap-2 text-[12.5px] text-slate-2", !compact && "rounded-lg border border-dashed border-white/15 px-2.5 py-1.5")}>
      <Flag className="size-3.5 shrink-0 text-pink" />
      <span className="min-w-0 flex-1 break-words">{compact ? "Saved a restore point" : e.title}</span>
      {id && handlers.onRevert && (
        <button
          type="button"
          onClick={async () => {
            const ok = await confirmDialog({
              title: "Revert to this checkpoint?",
              body: `The code goes back to how it was right after this step${handlers.live ? "; Codaq continues from there" : " (as a new version, so nothing is lost)"}. Database data isn't rolled back.`,
              confirmLabel: "Revert",
            });
            if (ok) handlers.onRevert!(id);
          }}
          className="flex items-center gap-1 rounded-md px-2 py-1 text-[11px] text-white hover:bg-white/10"
        >
          <RotateCcw className="size-3" /> Revert to here
        </button>
      )}
    </div>
  );
}

const GATE_LABEL: Record<string, string> = {
  delete: "Deletes a file",
  "destructive-data": "Deletes data",
  "destructive-command": "Destructive command",
  payments: "Adds payments",
  "paid-service": "Paid service",
  "schema-change": "Database schema change",
  "git-push": "Pushes your code",
  "paid-media": "Costs credit",
  dependency: "Uncommon package",
  rewrite: "Rewrites a file",
  agent: "Needs your OK",
};

function ApprovalCard({ e, handlers }: { e: BuildEvent; handlers: BoardHandlers }) {
  const a = e.details?.approval;
  const [modifying, setModifying] = useState(false);
  const [note, setNote] = useState("");
  const waiting = e.status === "awaiting_approval" && handlers.live && handlers.onDecide && a;
  const decided = a?.decision;
  return (
    <div role={waiting ? "alertdialog" : undefined} aria-label="Approval needed" className={cn("rounded-lg border p-3", waiting ? "border-warning/50 bg-warning/[0.09]" : "border-white/[0.08] bg-white/[0.02]")}>
      <p className="flex flex-wrap items-center gap-2 text-[11px] font-medium tracking-wide text-warning uppercase">
        <ShieldAlert className="size-3.5" /> {GATE_LABEL[a?.kind ?? ""] ?? "Approval"}
        {decided && <span className={cn("rounded-full px-1.5 py-0.5 text-[10px] normal-case", decided === "approved" ? "bg-success/15 text-success" : "bg-white/10 text-slate-2")}>{a?.auto ? "Approved automatically" : decided === "approved" ? "Approved" : decided === "modified" ? "Changed by you" : decided === "denied" ? "Rejected" : "No answer, skipped"}</span>}
      </p>
      <p className="mt-1.5 text-[14px] font-medium break-words text-white">{e.title}</p>
      {a?.detail && <p className="mt-1 text-[13px] whitespace-pre-wrap break-words text-slate-2">{a.detail}</p>}
      {e.details?.text && <p className="mt-1 text-[12.5px] break-words text-slate-2">{e.details.text}</p>}
      {waiting && !modifying && (
        <div className="mt-3 flex flex-wrap gap-2">
          <button type="button" onClick={() => handlers.onDecide!(a.requestId, "approved")} className="btn-primary px-3 py-1.5 text-xs">
            Approve
          </button>
          <button type="button" onClick={() => handlers.onDecide!(a.requestId, "denied")} className="btn-outline px-3 py-1.5 text-xs">
            Reject
          </button>
          <button type="button" onClick={() => setModifying(true)} className="btn-ghost px-3 py-1.5 text-xs">
            Modify
          </button>
        </div>
      )}
      {waiting && modifying && (
        <form
          className="mt-3 space-y-2"
          onSubmit={(ev) => {
            ev.preventDefault();
            if (note.trim()) handlers.onDecide!(a.requestId, "denied", note.trim());
          }}
        >
          <textarea value={note} onChange={(ev) => setNote(ev.target.value)} rows={2} autoFocus placeholder="How should Codaq do it instead?" aria-label="What to do instead" className="w-full resize-y rounded-md border border-white/10 bg-black/30 px-2.5 py-2 text-[13px] text-white outline-none focus:border-pink/60" />
          <div className="flex gap-2">
            <button type="submit" disabled={!note.trim()} className="btn-primary px-3 py-1.5 text-xs disabled:opacity-50">
              Send change
            </button>
            <button type="button" onClick={() => setModifying(false)} className="btn-outline px-3 py-1.5 text-xs">
              Back
            </button>
          </div>
        </form>
      )}
      {waiting && <p className="mt-2 text-[11px] text-slate">Codaq waits on this step. Without an answer in a few minutes it skips it and carries on.</p>}
    </div>
  );
}

// ── E. Summary ────────────────────────────────────────────────────────────────────────────────

function SummaryCard({ event: e, handlers }: { event: BuildEvent; handlers: BoardHandlers }) {
  const s = e.details?.summary;
  const failing = useMemo(() => s?.tested.filter((t) => !t.ok).length ?? 0, [s]);
  const [showTests, setShowTests] = useState(false);
  if (!s) return null;
  // Publish is offered only when the go-live checklist has nothing open: a change that builds isn't
  // a product that's ready for real users.
  const launchReady = s.launch?.ready === true;
  return (
    <section className="overflow-hidden rounded-xl border border-white/10 bg-white/[0.03]" aria-label="Build summary" data-testid="build-summary">
      <header className="flex items-center gap-2 border-b border-white/[0.06] px-3.5 py-2.5">
        <StatusIcon status={e.status} />
        <h3 className="text-[14px] font-medium text-white">{e.title}</h3>
      </header>
      <div className="space-y-3.5 px-3.5 py-3 text-[13.5px]">
        <SummarySection title="What was built">
          <Markdown text={s.built.join("\n\n")} className="space-y-1.5 leading-relaxed break-words text-white/85" />
        </SummarySection>
        <SummarySection title="What was tested">
          {s.tested.length && !showTests ? (
            <button type="button" onClick={() => setShowTests(true)} className="flex items-center gap-1.5 text-left text-white/85 hover:text-white">
              {failing ? <X className="size-3.5 shrink-0 text-danger" /> : <Check className="size-3.5 shrink-0 text-success" />}
              {failing ? `${failing} of ${s.tested.length} checks failed` : `All ${s.tested.length} checks passed`}
              <ChevronRight className="size-3.5 text-slate" />
            </button>
          ) : s.tested.length ? (
            <ul className="space-y-1">
              {s.tested.map((t, i) => (
                <li key={i} className="flex items-start gap-2">
                  {t.ok ? <Check className="mt-[3px] size-3.5 shrink-0 text-success" /> : <X className="mt-[3px] size-3.5 shrink-0 text-danger" />}
                  <span className="min-w-0 break-words text-white/85">
                    {t.name}
                    {t.detail && <span className="block text-[12px] text-slate">{t.detail}</span>}
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-slate">No automatic checks ran for this request.</p>
          )}
        </SummarySection>
        {s.manual.length > 0 && <SummaryList title="Check manually" items={s.manual} />}
        {s.limitations.length > 0 && <SummaryList title="Known limitations" items={s.limitations} />}
        {s.launch && <LaunchSection launch={s.launch} />}
      </div>
      {(handlers.onPreview || (handlers.onPublish && launchReady) || handlers.onContinue) && (
        <div className="flex flex-wrap gap-2 border-t border-white/[0.06] px-3.5 py-3">
          {handlers.onPreview && (
            <button type="button" onClick={handlers.onPreview} className="btn-outline flex items-center gap-1.5 px-3 py-1.5 text-xs">
              <Eye className="size-3.5" /> Preview
            </button>
          )}
          {handlers.onPublish && launchReady && (
            <button type="button" onClick={handlers.onPublish} className="btn-primary flex items-center gap-1.5 px-3 py-1.5 text-xs">
              <Rocket className="size-3.5" /> Publish
            </button>
          )}
          {handlers.onContinue && (
            <button type="button" onClick={handlers.onContinue} className="btn-ghost flex items-center gap-1.5 px-3 py-1.5 text-xs">
              <Pencil className="size-3.5" /> Continue editing
            </button>
          )}
        </div>
      )}
    </section>
  );
}

function LaunchSection({ launch }: { launch: NonNullable<SummaryDetails["launch"]> }) {
  return (
    <SummarySection title="Ready to go live?">
      <p className="flex items-start gap-1.5 text-white/85" data-testid="launch-headline">
        {launch.ready ? <Check className="mt-[3px] size-3.5 shrink-0 text-success" /> : <X className="mt-[3px] size-3.5 shrink-0 text-danger" />}
        {launch.headline}
      </p>
      {(launch.ready ? launch.owner : launch.open).length > 0 && (
        <ul className="mt-1 list-disc space-y-1 pl-4 text-white/85 marker:text-slate">
          {(launch.ready ? launch.owner : launch.open).map((x, i) => (
            <li key={i}>{x}</li>
          ))}
        </ul>
      )}
      {!launch.ready && <p className="mt-1 text-[12px] text-slate">Ask Codaq &ldquo;is it ready to go live?&rdquo; to run the full checks, or to fix what&apos;s open.</p>}
    </SummarySection>
  );
}

function SummarySection({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div>
      <h4 className="mb-1 text-[11px] font-medium tracking-wide text-slate uppercase">{title}</h4>
      {children}
    </div>
  );
}

function SummaryList({ title, items }: { title: string; items: string[] }) {
  return (
    <SummarySection title={title}>
      <ul className="list-disc space-y-1 pl-4 text-white/85 marker:text-slate">
        {items.map((m, i) => (
          <li key={i} className="break-words">
            {m}
          </li>
        ))}
      </ul>
    </SummarySection>
  );
}

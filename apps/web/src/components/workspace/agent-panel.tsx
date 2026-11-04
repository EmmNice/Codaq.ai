"use client";

import { ModelLogo } from "@/components/prompt/model-logo";
import { formatCredits, formatElapsed, MODELS, MODES } from "@codaq/core";
import { AttachmentChips, useAttachments } from "@/components/prompt/attachments";
import { ModeSwitch, PlusMenu } from "@/components/prompt/plus-menu";
import { timeAgo } from "@/lib/time";
import { VoiceButton } from "@/components/prompt/voice-button";
import { useByokKeys } from "@/lib/byok";
import { useSession } from "@/components/app/session";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowDown, ClipboardList, Copy, Download, Hammer, GitPullRequest,
  MessageCircleQuestion,
  Zap,
  ArrowUp,
  Check,
  ChevronDown,
  Sparkles,
  CircleCheck,
  CircleStop,
  CircleX,
  FilePen,
  FilePlus2,
  KeyRound,
  Loader2,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  Wrench,
} from "lucide-react";
import { cn, LogoMark } from "@codaq/ui";
import { ModelPicker, type ModelChoice } from "@/components/prompt/model-picker";
import { useModelChoice } from "@/lib/agent-prefs";
import { securityView, type BuildChecks, type Generation, type SecurityReport } from "@/lib/api";
import { Markdown } from "./markdown";
import { boardFromTimeline, type BoardControlInput, type TimelineItem } from "@codaq/core";
import { Timeline } from "./timeline";
import { BuildBoardView, NowDoingBar, PlanEditor, type BoardHandlers } from "./build-board";
import { SpecBar, SpecCard } from "./spec-card";
import { PhaseCard } from "./phase-card";
import { specOfPaths, type SpecSummary } from "@codaq/core";

export interface StreamState {
  generationId: string | null;
  stage: "connecting" | "routing" | "generating";
  /** "chat" replies are plain answers; "agent" runs plan → files → summary. Unknown until routed. */
  mode?: "chat" | "agent";
  modelLabel?: string;
  prompt: string;
  plan: string[];
  message: string;
  writing: string | null;
  filesWritten: string[];
  /** Paths that didn't exist before this generation started. */
  created: string[];
  summarizing: boolean;
  costMicro: number;
  /** The task timeline so far (narration, reasoning, tools). */
  timeline: TimelineItem[];
  /** Stop was pressed; the task stops at its next step. */
  stopping?: boolean;
}

/** A message the user sent while a task was running. */
export interface SteerItem {
  id: string;
  text: string;
  /** queued: not sent yet (task still starting, or a chat reply). sent: waiting for the agent's next step. */
  status: "queued" | "sent" | "applied" | "waiting";
}

export interface PendingPermission {
  requestId: string;
  kind: string;
  title: string;
  detail: string;
  expiresAt: string;
}

export interface PendingQuestion {
  requestId: string;
  question: string;
  options: string[];
  expiresAt: string;
}

/** Ask first: the site's business details, with a countdown before Codaq uses placeholders. */
export interface PendingDetails {
  requestId: string;
  fields: { key: string; label: string; hint: string; value: string }[];
  seconds: number;
  expiresAt: string;
  /** Sent, waiting for the agent to confirm. */
  sending?: boolean;
}

/** The agent needs a secret (API key). The value is never kept in this state. */
export interface PendingSecret {
  requestId: string;
  name: string;
  description: string;
  link?: string;
  expiresAt: string;
  /** Sent, waiting for the agent to confirm. */
  sending?: boolean;
  /** Why the last attempt wasn't saved (expired, too many attempts…). */
  error?: string;
}

export interface Notice {
  kind: "error" | "info" | "upgrade";
  text: string;
  /** A button next to the message (e.g. switch from your own API key back to Codaq's models). */
  action?: { label: string; onClick: () => void };
}

export function AgentPanel({
  generations,
  stream,
  notice,
  disabled,
  disabledReason,
  onSend,
  onStop,
  onRestore,
  onSecurityFix,
  onOpenFile,
  onSteer,
  steers = [],
  permission = null,
  question = null,
  secret = null,
  details = null,
  onBusinessDetails,
  onDecide,
  onSecret,
  starting,
  onPickRepo,
  planMode = false,
  onPlanModeChange,
  onBuildPlan,
  onDetails,
  onStillBroken,
  specMode = false,
  onSpecModeChange,
  specs = [],
  onRunSpec,
  onPhaseStart,
  onPhaseMode,
  board,
}: {
  generations: Generation[];
  stream: StreamState | null;
  notice: Notice | null;
  disabled: boolean;
  /** Shown in the message box when it's disabled for a reason the person should know (e.g. Viewer). */
  disabledReason?: string;
  onSend: (prompt: string, model: ModelChoice, attachments?: string[]) => void;
  /** New, empty project: offer to work on a GitHub/GitLab repository instead. */
  onPickRepo?: () => void;
  /** A first message handed over from the dashboard that is about to start (shown at once, no empty screen). */
  starting?: string | null;
  onStop: () => void;
  onRestore: (index: number) => void;
  /** "Fix with Codaq (free)" for blocking security findings in the latest build. */
  onSecurityFix?: () => void;
  onOpenFile: (path: string) => void;
  /** Sends a message to the task that's running (live steering / answering a question). */
  onSteer?: (text: string) => void;
  steers?: SteerItem[];
  permission?: PendingPermission | null;
  question?: PendingQuestion | null;
  onDecide?: (requestId: string, decision: "approved" | "denied", note?: string) => void;
  /**
   * The Build Board (capability buildBoard): steering a running build and acting on a finished one.
   * Unset = the classic timeline.
   */
  board?: {
    onControl: (control: BoardControlInput) => void;
    onRevert: (checkpointId: string, live: boolean) => void;
    onRejectEdit: (eventId: string, path: string, live: boolean, g?: Generation) => void;
    onPreview: () => void;
    onPublish?: () => void;
  };
  secret?: PendingSecret | null;
  details?: PendingDetails | null;
  /** values null = keep building with placeholders; "hold" = the user started typing. */
  onBusinessDetails?: (requestId: string, values: Record<string, string> | null | "hold") => void;
  /** value null = skip. */
  onSecret?: (requestId: string, value: string | null) => void;
  /** Plan mode: Codaq replies with a plan to approve; nothing changes until "Build this plan". */
  planMode?: boolean;
  onPlanModeChange?: (on: boolean) => void;
  onBuildPlan?: (plan: Generation, steps?: string[]) => void;
  /** Details of a finished task: its steps and the changes it made. */
  onDetails?: (g: Generation) => void;
  /** After a bug fix: "Still broken" sends Codaq back with the evidence (Debug mode follow-up). */
  onStillBroken?: (g: Generation) => void;
  /** Spec mode (paid): Codaq writes requirements, design and tasks under .codaq/specs/; nothing else changes. */
  specMode?: boolean;
  onSpecModeChange?: (on: boolean) => void;
  /** The project's specs (from its files), for the spec cards and the next-task bar. */
  specs?: SpecSummary[];
  /** Runs a spec task (the prompt is built by @codaq/core runTaskPrompt / runAllTasksPrompt). */
  onRunSpec?: (prompt: string) => void;
  /** Phased build: start (or continue with, or retry) phase `run`, auto-continuing or asking after each. */
  onPhaseStart?: (run: number, mode: "auto" | "ask") => void;
  /** Phased build: change how the next phase boundary behaves while a phase runs. */
  onPhaseMode?: (mode: "auto" | "ask") => void;
}) {
  const { me } = useSession();
  // Own API keys appear in the picker on paid plans (the server enforces the plan too).
  const byokKeys = useByokKeys(me.plan !== "FREE");
  // Plans without the agent get no autonomy control.
  const canBuild = me.limits?.agent !== false;
  // Paid plans get the clean conversation layout: plain replies on the page, quiet user messages,
  // the agent's steps folded away (like a code assistant), instead of chat bubbles.
  // One clean layout for everyone. Thought/Tools cards and Plan mode are paid features.
  const clean = true;
  const paid = me.plan !== "FREE";
  const [prompt, setPrompt] = useState("");
  // Remembered across refreshes, so a chosen model doesn't snap back to Auto.
  const [model, setModel] = useModelChoice();
  const scroller = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const focusInput = useCallback(() => input.current?.focus(), []);
  const busy = Boolean(stream);
  // The live board, from the running task's timeline (its "event" items).
  const liveBoard = board && stream?.timeline ? boardFromTimeline(stream.timeline) : null;
  const handlersFor = (g: Generation | null, latest: boolean): BoardHandlers | undefined => {
    if (!board) return undefined;
    const live = g === null;
    return {
      live,
      onPlanChange: live ? (steps) => board.onControl({ op: "plan", steps }) : undefined,
      onDecide: live ? onDecide : undefined,
      onRevert: live || (latest && !stream) ? (id) => board.onRevert(id, live) : undefined,
      onRejectEdit: live || (latest && !stream && g?.version) ? (id, path) => board.onRejectEdit(id, path, live, g ?? undefined) : undefined,
      onEditFile: onOpenFile,
      ...(latest && !stream ? { onPreview: board.onPreview, onPublish: board.onPublish, onContinue: focusInput } : {}),
    };
  };
  const attach = useAttachments();

  // Follow new output only while you're at the bottom. Scroll up to read and it stays put
  // (a "Latest" button brings you back); sending a message follows again.
  const content = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const [away, setAway] = useState(false);
  // Instant, not smooth: a smooth scroll's in-between positions would read as "you scrolled up".
  const toBottom = () => {
    const el = scroller.current;
    if (el) el.scrollTop = el.scrollHeight;
  };
  const onScroll = () => {
    const el = scroller.current;
    if (!el) return;
    const near = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
    follow.current = near;
    setAway(!near);
  };
  const jumpToLatest = () => {
    follow.current = true;
    setAway(false);
    toBottom();
  };
  useEffect(() => {
    if (follow.current) toBottom();
  }, [generations.length, stream?.filesWritten.length, stream?.writing, stream?.message, stream?.timeline?.length, notice]);
  // Content also grows without a new message (streamed text, a card opening): keep pinned if following.
  useEffect(() => {
    const el = content.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => {
      if (follow.current) toBottom();
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const submit = () => {
    const p = prompt.trim();
    if (!p || disabled || attach.uploading) return;
    if (busy) {
      if (!onSteer) return;
      onSteer(p); // the running task applies it at its next step
    } else {
      onSend(p, model, attach.ready.length ? attach.ready : undefined);
      attach.clear();
    }
    // You sent something: show it and follow the reply.
    follow.current = true;
    setAway(false);
    setPrompt("");
  };

  return (
    <div className="flex h-full flex-col">
      <div className="relative min-h-0 flex-1">
      <div ref={scroller} onScroll={onScroll} className="h-full overflow-y-auto px-4 py-5">
      <div ref={content} className="space-y-6">
        {generations.length === 0 && !stream && !starting && (
          <div className="px-1 pt-6">
            <p className="text-lg font-medium text-white">{canBuild ? "What should we build?" : "Plan your app with Codaq"}</p>
            <p className="mt-1 text-sm text-slate">
              {canBuild
                ? "Describe the app or the change you want. You'll see what Codaq is doing and why, each file it writes, and the app running on the right."
                : "On the Free plan you can chat with Codaq: ask questions and plan your app. The Codaq agent, which writes and fixes the code, is on the paid plans."}
            </p>
            {!canBuild && (
              <a href="/billing" className="btn-primary mt-3 inline-flex px-3 py-1.5 text-xs">
                Upgrade to build
              </a>
            )}
            {onPickRepo && (
              <button type="button" onClick={onPickRepo} className="btn-outline mt-4 inline-flex items-center gap-2 px-3 py-1.5 text-xs">
                <GitPullRequest className="size-3.5" /> Work on a GitHub or GitLab repository
              </button>
            )}
          </div>
        )}

        {generations.map((g, i) =>
          // The saved copy of the task that's on screen live replaces it once the live one ends.
          stream?.generationId === g.generationId ? null : (
          <Turn key={g.generationId} prompt={g.prompt} clean={clean} meta={`${paid ? modelLabel(g.model) : "Free"} · ${timeAgo(g.createdAt)}`}>
            {g.intent === "plan" ? (
              <PlanCard
                clean={clean}
                plan={g.message}
                onBuild={i === generations.length - 1 && !stream && canBuild && onBuildPlan ? (steps) => onBuildPlan(g, steps) : undefined}
                editable={Boolean(board)}
                onEdit={i === generations.length - 1 && !stream ? () => setPrompt("Change the plan: ") : undefined}
              />
            ) : (
            <AgentReply
              clean={clean}
              plan={g.plan ?? []}
              doneSteps={(g.plan ?? []).length}
              files={g.files}
              created={g.created ?? []}
              writing={null}
              message={g.message || (g.files.length ? "" : "No changes were made.")}
              security={g.security}
              checks={g.checks}
              onSecurityFix={i === generations.length - 1 && !stream ? onSecurityFix : undefined}
              onOpenFile={onOpenFile}
              steps={paid ? g.steps : undefined}
              timeline={paid ? g.timeline : undefined}
              boardHandlers={handlersFor(g, i === generations.length - 1)}
              footer={
                <ReplyFooter
                  g={g}
                  onDetails={onDetails && (g.files.length > 0 || (g.steps?.length ?? 0) > 0) ? () => onDetails(g) : undefined}
                  onRestore={i < generations.length - 1 && g.version ? () => onRestore(i) : undefined}
                />
              }
            />
            )}
            {g.intent === "debug" && i === generations.length - 1 && !stream && onStillBroken && <DebugCheck onStillBroken={() => onStillBroken(g)} />}
            {g.phase && (g.intent === "phase-plan" || g.intent === "phase") ? (
              <PhaseCard
                info={g.phase}
                latest={i === generations.length - 1}
                busy={Boolean(stream)}
                onStart={canBuild && onPhaseStart ? onPhaseStart : undefined}
                onEditPlan={() => setPrompt("Change the phase plan: ")}
                onPauseAfter={onPhaseMode ? () => onPhaseMode("ask") : undefined}
              />
            ) : null}
            {g.intent === "spec" &&
              (() => {
                const spec = specs.find((s) => s.name === specOfPaths(g.files));
                const latest = i === generations.length - 1 && !stream;
                return spec ? (
                  <SpecCard
                    spec={spec}
                    onOpenFile={onOpenFile}
                    onRun={latest && canBuild && onRunSpec ? onRunSpec : undefined}
                    onEdit={latest && onSpecModeChange ? () => (onSpecModeChange(true), setPrompt(`Change the ${spec.name} spec: `)) : undefined}
                  />
                ) : null;
              })()}
          </Turn>
          ),
        )}

        {starting && !stream && (
          <Turn prompt={starting} clean={clean}>
            <AgentReply clean={clean} live status="Connecting…" plan={[]} doneSteps={0} files={[]} created={[]} writing={null} message="" footer={null} onOpenFile={onOpenFile} />
          </Turn>
        )}

        {stream && (
          <Turn prompt={stream.prompt} clean={clean}>
            <AgentReply
              clean={clean}
              live
              timeline={paid ? stream.timeline : undefined}
              boardHandlers={handlersFor(null, true)}
              status={
                stream.stopping
                  ? "Stopping…"
                  : stream.stage === "connecting"
                  ? "Connecting…"
                  : stream.stage === "routing"
                    ? "Reading your request…"
                    : stream.mode === "chat"
                      ? stream.message
                        ? undefined
                        : "Thinking…"
                      : stream.summarizing
                        ? "Wrapping up…"
                        : "Working on it…"
              }
              plan={stream.plan}
              doneSteps={stream.summarizing ? stream.plan.length : Math.min(stream.filesWritten.length, Math.max(0, stream.plan.length - 1))}
              files={stream.writing ? [...stream.filesWritten, stream.writing] : stream.filesWritten}
              created={stream.created}
              writing={stream.writing}
              // Chat: stream the answer as the message. Agent: show the live activity feed in its own
              // panel (what the AI is doing), kept separate from the final summary.
              message={stream.mode === "chat" ? stream.message : ""}
              activity={stream.mode !== "chat" ? stream.message : ""}
              showTools={paid}
              onOpenFile={onOpenFile}
              footer={null}
            />
            {steers.map((m) => (
              <div key={m.id} className="flex flex-col items-end gap-1">
                <div className={cn("max-w-[85%] px-3.5 py-2 text-sm break-words whitespace-pre-wrap text-white", clean ? "rounded-xl border border-white/10 bg-white/[0.05]" : "rounded-2xl rounded-br-md bg-pink/[0.10] ring-1 ring-pink/20")}>{m.text}</div>
                <span className="text-[11px] text-slate">
                  {m.status === "waiting" ? "Queued: runs when this task finishes" : m.status === "applied" ? "Applied" : m.status === "sent" ? "Codaq will apply this at its next step" : stream.mode === "chat" ? "Will be sent when this reply finishes" : "Sending…"}
                </span>
              </div>
            ))}
            {permission && !liveBoard?.waiting.some((e) => e.details?.approval?.requestId === permission.requestId) && (
              <div role="alertdialog" aria-label="Permission needed" className="rounded-xl border border-warning/40 bg-warning/10 p-3.5 text-sm">
                <p className="flex items-center gap-1.5 font-medium text-white">
                  <ShieldAlert className="size-4 text-warning" /> Codaq needs your permission
                </p>
                <p className="mt-1.5 font-medium text-white">{permission.title}</p>
                <p className="mt-1 whitespace-pre-wrap text-slate-2">{permission.detail}</p>
                <div className="mt-3 flex gap-2">
                  <button type="button" onClick={() => onDecide?.(permission.requestId, "approved")} className="btn-primary px-3 py-1.5 text-xs">Allow</button>
                  <button type="button" onClick={() => onDecide?.(permission.requestId, "denied")} className="btn-outline px-3 py-1.5 text-xs">Don&apos;t allow</button>
                </div>
                <p className="mt-2 text-[11px] text-slate">Codaq is paused on this step. If you don&apos;t answer within a few minutes it skips it and carries on.</p>
              </div>
            )}
            {secret && <SecretBox key={secret.requestId} secret={secret} onSubmit={(v) => onSecret?.(secret.requestId, v)} />}
            {details && <DetailsCard key={details.requestId} details={details} onSubmit={(v) => onBusinessDetails?.(details.requestId, v)} />}
            {question && (
              <div role="dialog" aria-label="Question from Codaq" className="rounded-xl border border-line bg-charcoal-2 p-3.5 text-sm">
                <p className="flex items-center gap-1.5 font-medium text-white">
                  <MessageCircleQuestion className="size-4 text-pink" /> Codaq has a question
                </p>
                <p className="mt-1.5 text-slate-2">{question.question}</p>
                {question.options.length > 0 && (
                  <div className="mt-3 flex flex-wrap gap-2">
                    {question.options.map((o) => (
                      <button key={o} type="button" onClick={() => onSteer?.(o)} className="btn-outline px-3 py-1.5 text-xs">{o}</button>
                    ))}
                  </div>
                )}
                <p className="mt-2 text-[11px] text-slate">Pick an option or type your answer below.</p>
              </div>
            )}
          </Turn>
        )}

        {notice && (
          <div
            role="alert"
            className={cn(
              "rounded-xl border p-3.5 text-sm",
              notice.kind === "error" && "border-danger/40 bg-danger/10 text-[#ffb3c1]",
              notice.kind === "info" && "border-line bg-charcoal-2 text-slate-2",
              notice.kind === "upgrade" && "border-pink/50 bg-pink/10 text-white",
            )}
          >
            {notice.text}
            {notice.action && (
              <button type="button" onClick={notice.action.onClick} className="btn-primary mt-3 w-full py-2 text-xs">
                {notice.action.label}
              </button>
            )}
            {notice.kind === "upgrade" && (
              <Link href="/billing" className="btn-primary mt-3 w-full py-2 text-xs">
                Choose a plan
              </Link>
            )}
          </div>
        )}
      </div>
      </div>
      {away && (
        <button
          type="button"
          onClick={jumpToLatest}
          aria-label="Jump to the latest message"
          className="absolute bottom-3 left-1/2 flex -translate-x-1/2 items-center gap-1.5 rounded-full border border-white/10 bg-charcoal-2/95 px-3 py-1.5 text-xs text-white shadow-lg backdrop-blur hover:bg-white/10"
        >
          <ArrowDown className="size-3.5" /> {busy ? "Latest" : "Jump to latest"}
        </button>
      )}
      </div>

      {busy && clean && stream && liveBoard && (
        <NowDoingBar
          board={liveBoard}
          stopping={stream.stopping}
          onPause={() => board!.onControl({ op: "pause" })}
          onResume={() => board!.onControl({ op: "resume" })}
          onStop={onStop}
        />
      )}
      {busy && clean && stream && !liveBoard && (
        <WorkingBar stream={stream} onStop={onStop} />
      )}
      {!busy &&
        (() => {
          // The spec the conversation last worked on, else the first one with open tasks.
          const recent = [...generations].reverse().map((g) => specOfPaths(g.files)).find(Boolean);
          const spec = specs.find((s) => s.name === recent && s.next) ?? specs.find((s) => s.next);
          const last = generations.at(-1);
          // The latest reply's own card already offers it.
          if (!spec || (last?.intent === "spec" && specOfPaths(last.files) === spec.name)) return null;
          return <SpecBar spec={spec} onRun={canBuild && !disabled ? onRunSpec : undefined} onOpen={() => onOpenFile(`${spec.dir}tasks.md`)} />;
        })()}
      <form
        className="p-3"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <div
          className="rounded-2xl border border-line bg-obsidian p-2.5 transition focus-within:border-pink/60"
          onDragOver={(e) => !busy && e.preventDefault()}
          onDrop={(e) => {
            if (busy || !e.dataTransfer.files.length) return;
            e.preventDefault();
            void attach.add(e.dataTransfer.files);
          }}
          onPaste={(e) => {
            if (busy || !e.clipboardData.files.length) return;
            void attach.add(e.clipboardData.files);
          }}
        >
          <AttachmentChips items={attach.items} onRemove={attach.remove} />
          <label htmlFor="agent-prompt" className="sr-only">
            Message Codaq
          </label>
          <textarea
            ref={input}
            id="agent-prompt"
            rows={2}
            value={prompt}
            maxLength={8000}
            disabled={disabled}
            onChange={(e) => setPrompt(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                submit();
              }
            }}
            placeholder={disabled && disabledReason ? disabledReason : busy ? (question ? "Type your answer…" : "Message Codaq while it works…") : specMode ? "Describe the feature to spec…" : planMode ? "What should we plan?" : !canBuild ? "Ask Codaq a question…" : generations.length ? "Ask for a change…" : "Describe your app…"}
            className="block w-full resize-none bg-transparent px-1.5 py-1 text-base text-white sm:text-[15px] outline-none placeholder:text-slate focus-visible:outline-none"
          />
          <div className="mt-1.5 flex items-center justify-between gap-1.5">
            {/* Gives way first on a narrow screen: the model name truncates; the mode pill and send stay whole. */}
            <div className="flex min-w-0 flex-1 items-center gap-1.5">
              <PlusMenu
                disabled={disabled}
                onFiles={busy ? undefined : (f) => void attach.add(f)}
                attachDisabled={attach.items.length >= 4}

                onRepo={busy || !onPickRepo || generations.length > 0 ? undefined : onPickRepo}
              />
              <ModelPicker value={model} onChange={setModel} direction="up" modes={me.modes} models={me.models} byok={byokKeys ?? undefined} currentPlan={me.plan} />
              {onPlanModeChange && (
                <ModeSwitch
                  mode={specMode ? "spec" : planMode ? "plan" : "build"}
                  disabled={busy || disabled}
                  specs={Boolean(onSpecModeChange)}
                  onChange={(m) => {
                    if (m === "plan") onPlanModeChange(true);
                    else if (m === "spec") onSpecModeChange?.(true);
                    else {
                      onPlanModeChange(false);
                      onSpecModeChange?.(false);
                    }
                  }}
                />
              )}
            </div>
            <div className="flex shrink-0 items-center gap-1">
            <VoiceButton disabled={disabled} onText={(t) => setPrompt((v) => (v.trim() ? `${v.trim()} ${t}` : t))} />
            {busy ? (
              <div className="flex items-center gap-1.5">
                {onSteer && prompt.trim() && (
                  <button type="submit" aria-label="Send to Codaq while it works" className="flex size-8 items-center justify-center rounded-full bg-pink text-white transition">
                    <ArrowUp className="size-4" />
                  </button>
                )}
                {!clean && (
                  <button type="button" onClick={onStop} className="inline-flex items-center gap-1.5 rounded-full bg-white/10 px-3 py-1.5 text-xs text-white hover:bg-white/15" aria-label="Stop">
                    <CircleStop className="size-4" /> Stop
                  </button>
                )}
              </div>
            ) : (
              <button
                type="submit"
                disabled={!prompt.trim() || disabled}
                aria-label="Send"
                className={cn("flex size-8 items-center justify-center rounded-full transition", prompt.trim() ? "bg-pink text-white" : "bg-white/[0.06] text-slate")}
              >
                <ArrowUp className="size-4" />
              </button>
            )}
            </div>
          </div>
        </div>
      </form>
    </div>
  );
}

/** One exchange: the user's message on the right, Codaq's reply on the left. */
function Turn({ prompt, children, clean, meta }: { prompt: string; children: React.ReactNode; clean?: boolean; meta?: string }) {
  return (
    <div className="space-y-4">
      <div className="flex flex-col items-end gap-1">
        <div
          className={cn(
            "max-w-[88%] px-4 py-2.5 text-[15px] break-words whitespace-pre-wrap",
            clean ? "rounded-xl border border-white/10 bg-white/[0.05] text-white/90" : "rounded-2xl rounded-br-md bg-pink/[0.16] text-white ring-1 ring-pink/25",
          )}
        >
          <LongText text={prompt} />
        </div>
        {meta && <span className="px-1 text-[11px] text-slate">{meta}</span>}
      </div>
      {children}
    </div>
  );
}

/** Long messages (a pasted brief) fold after a few lines. */
function LongText({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  const long = text.length > 420 || text.split("\n").length > 8;
  if (!long) return <>{text}</>;
  return (
    <>
      <span className={cn(!open && "line-clamp-6")}>{text}</span>
      <button type="button" onClick={() => setOpen((v) => !v)} className="mt-1 block text-xs text-slate hover:text-white">
        {open ? "Show less" : "Show more"}
      </button>
    </>
  );
}

/** The model a reply used, as builders know it (Codaq Pro, Claude Sonnet 4.6…). */
function modelLabel(id?: string): string {
  if (!id) return "Auto";
  const mode = Object.values(MODES).find((m) => m.id === id);
  return mode?.label ?? MODELS[id as keyof typeof MODELS]?.label ?? "Auto";
}

/**
 * Under each reply: "Copy · more ›". "more" opens the details that used to stack
 * under every message: credits used, time, the task's Details and Restore.
 */
function ReplyFooter({ g, onDetails, onRestore }: { g: Generation; onDetails?: () => void; onRestore?: () => void }) {
  const [more, setMore] = useState(false);
  return (
    <div className="w-full space-y-1.5">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        {g.stopped === "balance" && <span className="text-warning">stopped: out of credit ·</span>}
        {g.stopped === "user" && <span>stopped ·</span>}
        {g.stopped === "limit" && <span className="text-warning">hit length limit ·</span>}
        {g.message && <CopyButton text={g.message} />}
        {g.message && <span aria-hidden>·</span>}
        <button type="button" onClick={() => setMore((v) => !v)} aria-expanded={more} className="inline-flex items-center gap-0.5 hover:text-white">
          more <ChevronDown className={cn("size-3 transition", !more && "-rotate-90")} />
        </button>
      </div>
      {more && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-white/[0.06] bg-white/[0.02] px-2.5 py-1.5 tabular-nums">
          <span title="1 credit = $0.01">Credits used: {formatCredits(g.chargedMicro ?? 0)}</span>
          {g.latencyMs ? <span>Worked for {formatElapsed(g.latencyMs)}</span> : null}
          <span className="inline-flex items-center gap-1.5">
            {g.model && g.model in MODELS && <ModelLogo name={modelLabel(g.model)} className="size-4 rounded bg-transparent [&_img]:size-3.5" />}
            {modelLabel(g.model)}
          </span>
          {onDetails && (
            <button type="button" onClick={onDetails} className="hover:text-white" title="Every step and change this task made">
              Details
            </button>
          )}
          {onRestore && (
            <button type="button" onClick={onRestore} className="inline-flex items-center gap-1 hover:text-white" title="Restore the project to this point">
              <RotateCcw className="size-3" /> Restore
            </button>
          )}
        </div>
      )}
    </div>
  );
}

function CopyButton({ text }: { text: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      onClick={async () => {
        await navigator.clipboard.writeText(text.replace(/<\/?summary>/g, "").trim()).catch(() => undefined);
        setDone(true);
        setTimeout(() => setDone(false), 1500);
      }}
      className="inline-flex items-center gap-1 hover:text-white"
      title="Copy this reply"
    >
      {done ? <Check className="size-3" /> : <Copy className="size-3" />} {done ? "Copied" : "Copy"}
    </button>
  );
}

/** Debug mode's last step: the person confirms the fix (like a teammate would) or sends it back. */
function DebugCheck({ onStillBroken }: { onStillBroken: () => void }) {
  const [answer, setAnswer] = useState<"fixed" | null>(null);
  if (answer === "fixed") return <p className="px-1 text-xs text-success">Great, marked as fixed.</p>;
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-xl border border-white/10 bg-white/[0.03] px-3 py-2.5 text-xs text-slate-2">
      <span className="mr-auto">Try it in the preview. Is the problem gone?</span>
      <button type="button" onClick={() => setAnswer("fixed")} className="btn-outline px-3 py-1 text-xs">
        <Check className="size-3.5" /> Fixed
      </button>
      <button type="button" onClick={onStillBroken} className="btn-primary px-3 py-1 text-xs">
        Still broken
      </button>
    </div>
  );
}

/** A plan from Plan mode: review it, then build it with one tap. */
/** The steps of a Plan-mode reply ("- step" / "1. step" lines), for editing before the build. */
function planStepLines(plan: string): string[] {
  return plan
    .split("\n")
    .map((l) => l.match(/^\s*(?:[-*•]|\d+[.)])\s+(.+)$/)?.[1]?.replace(/\*\*/g, "").trim() ?? "")
    .filter((l) => l.length > 2)
    .slice(0, 20);
}

function PlanCard({ plan, onBuild, onEdit, clean, editable }: { plan: string; onBuild?: (steps?: string[]) => void; onEdit?: () => void; clean?: boolean; editable?: boolean }) {
  const [editing, setEditing] = useState(false);
  const [edited, setEdited] = useState<string[] | null>(null);
  const lines = planStepLines(plan);
  return (
    <div className={cn("overflow-hidden rounded-xl border", clean ? "border-white/10 bg-white/[0.03]" : "border-pink/30 bg-pink/[0.04]")}>
      <p className="flex items-center gap-2 border-b border-white/[0.06] px-4 py-2.5 text-xs font-medium text-slate-2">
        <ClipboardList className="size-3.5 text-pink" /> Plan
        <span className="ml-auto text-[11px] font-normal text-slate">Nothing is built until you say so</span>
      </p>
      {editing ? (
        <PlanEditor
          initial={(edited ?? lines).map((title) => ({ title }))}
          saveLabel="Save steps"
          hint="Edit, reorder, add or delete steps. Codaq builds them in this order."
          onCancel={() => setEditing(false)}
          onSave={(steps) => {
            setEdited(steps.map((s) => s.title));
            setEditing(false);
          }}
        />
      ) : edited ? (
        <div className="px-4 py-3">
          <p className="mb-1.5 text-[11px] text-slate">Steps (edited by you)</p>
          <ol className="list-decimal space-y-1 pl-5 text-[14px] text-white/85">
            {edited.map((t, i) => (
              <li key={i} className="break-words">{t}</li>
            ))}
          </ol>
        </div>
      ) : (
        <div className="px-4 py-3">
          <Markdown text={plan} className="space-y-2.5 text-[14.5px] leading-relaxed break-words text-white/85" />
        </div>
      )}
      {(onBuild || onEdit) && !editing && (
        <div className="flex flex-wrap gap-2 border-t border-white/[0.06] px-4 py-3">
          {onBuild && (
            <button type="button" onClick={() => onBuild(edited ?? undefined)} className="btn-primary px-3.5 py-1.5 text-xs">
              <Hammer className="size-3.5" /> Build this plan
            </button>
          )}
          {onBuild && editable && lines.length > 0 && (
            <button type="button" onClick={() => setEditing(true)} className="btn-outline px-3.5 py-1.5 text-xs">
              Edit steps
            </button>
          )}
          {onEdit && (
            <button type="button" onClick={onEdit} className="btn-outline px-3.5 py-1.5 text-xs">
              Change something
            </button>
          )}
        </div>
      )}
    </div>
  );
}

/** Paid plans: what Codaq is doing right now, above the message box (like a code assistant). */
function WorkingBar({ stream, onStop }: { stream: StreamState; onStop: () => void }) {
  const [now, setNow] = useState(() => Date.now());
  const [started] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  const lines = (stream.mode === "chat" ? "" : stream.message).split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("<"));
  const running = [...(stream.timeline ?? [])].reverse().find((x) => x.kind === "tool" && x.status === "running");
  const lastTool = [...(stream.timeline ?? [])].reverse().find((x) => x.kind === "tool");
  const current = stream.stopping
    ? "Stopping"
    : stream.stage === "connecting"
      ? "Starting"
      : stream.stage === "routing"
        ? "Reading your request"
        : stream.mode === "chat"
          ? "Writing a reply"
          : running?.kind === "tool"
            ? running.label
            : lastTool?.kind === "tool"
              ? "Thinking"
              : (lines[lines.length - 1] ?? "Working").replace(/^[+!?]\s*/, "").replace(/…$/, "");
  const secs = Math.max(0, Math.round((now - started) / 1000));
  return (
    <div className="mx-3 -mb-1 flex items-center gap-2 rounded-t-xl border border-b-0 border-white/10 bg-white/[0.03] px-3 py-2 text-xs text-slate-2" aria-live="polite">
      <Loader2 className="size-3.5 shrink-0 animate-spin text-pink" />
      <span className="min-w-0 flex-1 truncate">{current}…</span>
      <span className="shrink-0 tabular-nums text-slate">{secs < 60 ? `${secs}s` : `${Math.floor(secs / 60)}m ${secs % 60}s`}</span>
      <button type="button" onClick={onStop} disabled={stream.stopping} className="shrink-0 rounded-md border border-white/10 px-2 py-0.5 text-[11px] text-white hover:bg-white/10 disabled:opacity-60">
        {stream.stopping ? "Stopping…" : "Stop"}
      </button>
    </div>
  );
}

/**
 * Paid plans: what Codaq did, as "Thought + Tools (N)" cards. One folded card per task:
 * live it shows the current step in italics with "Thinking (N)"; finished, "Tools (N)". Open it for
 * every step. Never code or raw output.
 */
function Steps({ lines, live, clean }: { lines: string[]; live?: boolean; clean?: boolean }) {
  const [open, setOpen] = useState(false);
  if (!lines.length) return null;
  const last = lines[lines.length - 1]!.replace(/^[+!?]\s*/, "");
  const reads = lines.filter((l) => /^\+?\s*(Reading|Searching|Looking|Checking|Testing|Choosing)/i.test(l.replace(/^[+!?]\s*/, ""))).length;
  return (
    <div className={cn("overflow-hidden rounded-lg", clean ? "border-l-2 border-pink/70 bg-white/[0.04]" : "border border-line-soft bg-obsidian/60")}>
      <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open} className="flex w-full items-center gap-2 px-3 py-2.5 text-left text-[13px] text-slate-2 hover:text-white">
        <Sparkles className={cn("size-3.5 shrink-0 text-pink", live && "animate-pulse")} />
        <span className={cn("min-w-0 flex-1 truncate", live && "italic text-white/80")}>{live ? last : ""}</span>
        <span className="shrink-0 text-xs text-pink">
          {live ? `Thinking (${lines.length})` : reads ? `Thought (${reads}) + Tools (${lines.length - reads})` : `Tools (${lines.length})`}
        </span>
        <ChevronDown className={cn("size-3.5 shrink-0 text-pink transition", !open && "-rotate-90")} />
      </button>
      {open && (
        <ul className="max-h-64 space-y-1 overflow-y-auto border-t border-white/[0.06] px-3 py-2">
          {lines.map((line, i) => {
            const failed = line.startsWith("!");
            const waiting = line.startsWith("?");
            const label = line.replace(/^[+!?]\s*/, "");
            return (
              <li key={i} className="flex items-center gap-2 text-[12.5px] leading-relaxed text-slate-2">
                {failed ? <ShieldAlert className="size-3.5 shrink-0 text-warning" /> : waiting ? <MessageCircleQuestion className="size-3.5 shrink-0 text-pink" /> : <Check className="size-3.5 shrink-0 text-success" />}
                <span className="min-w-0 truncate">{label}</span>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

function AgentReply({
  clean,
  live,
  status,
  plan,
  doneSteps,
  files,
  created,
  writing,
  message,
  activity,
  security,
  checks,
  footer,
  onOpenFile,
  onSecurityFix,
  steps,
  showTools,
  timeline,
  boardHandlers,
}: {
  /** The Build Board's actions; with them, a timeline that has board events is drawn as the board. */
  boardHandlers?: BoardHandlers;
  /** Saved steps of a finished task (paid plans see them as a Tools card). */
  steps?: string[];
  /** The task timeline (narration, reasoning, tools); replaces the older steps card when present. */
  timeline?: TimelineItem[];
  /** Paid plans: show the live Thought/Tools card. */
  showTools?: boolean;
  clean?: boolean;
  live?: boolean;
  status?: string | undefined;
  plan: string[];
  doneSteps: number;
  files: string[];
  created: string[];
  writing: string | null;
  message: string;
  activity?: string;
  security?: SecurityReport;
  checks?: BuildChecks;
  footer: React.ReactNode;
  onOpenFile: (path: string) => void;
  onSecurityFix?: () => void;
}) {
  const activityLines = (activity ?? "").split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("<"));
  // Saved builds keep their board even if the stage later turns it off (read-only then).
  const board = timeline ? boardFromTimeline(timeline) : null;
  return (
    <div className={cn("flex items-start", clean ? "flex-col gap-1.5" : "gap-2.5")}>
      {clean ? (
        <p className="flex items-center gap-1.5 text-xs font-medium text-slate-2">
          <LogoMark className={cn("size-4", live && "animate-logo-pulse")} glow={false} /> Codaq
        </p>
      ) : (
        <LogoMark className={cn("mt-1 size-6 shrink-0", live && "animate-logo-pulse")} glow={false} />
      )}
      <div className={cn("min-w-0 space-y-2", clean ? "w-full" : "max-w-[92%]")}>
      <div className={cn("space-y-3", !clean && "rounded-2xl rounded-tl-md border border-line-soft bg-white/[0.035] px-4 py-3")}>
        {live && status && (
          <p className="flex items-center gap-2 text-sm text-pink">
            <Loader2 className="size-3.5 animate-spin" /> {status}
          </p>
        )}

        {/* What the agent is doing: its narration, then "Thought + Tools" cards (open a tool to see
            the code, diff or output). The agent's own plan is never shown. Older tasks without a
            timeline keep their one-line steps card. */}
        {board ? (
          (live ? showTools : true) && <BuildBoardView board={board} handlers={boardHandlers ?? { live: false }} />
        ) : timeline && timeline.length > 0 ? (
          (live ? showTools : true) && <Timeline items={timeline} live={live} clean={clean} />
        ) : (
          <>
            {live && showTools && <Steps lines={activityLines} live clean={clean} />}
            {!live && steps && steps.length > 0 && <Steps lines={steps} clean={clean} />}
          </>
        )}

        {/* No file names or code in the conversation: builders see what changed in words; files are in Details and Code. */}

        {message && !board?.summary && <Markdown text={message} className={cn("space-y-2.5 text-[15px] leading-relaxed break-words", clean ? "text-white/85" : "text-slate-2")} />}

        {checks?.build && !board?.summary && <BuildCheckBadge checks={checks} />}
        {checks?.featureTest && checks.featureTest.results.length > 0 && <FeatureTestBadge results={checks.featureTest.results} />}
        {checks?.designs && checks.designs.length > 0 && <DesignsCard designs={checks.designs} />}
        {security && <SecurityBadge report={security} onFix={onSecurityFix} />}
      </div>
        {footer && <div className="flex items-center gap-3 px-1 text-[11px] text-slate">{footer}</div>}
      </div>
    </div>
  );
}

/** What the tester found when it used the app like a visitor. */
/** The graphics a task designed: preview, open full size, download as PNG. */
function DesignsCard({ designs }: { designs: NonNullable<BuildChecks["designs"]> }) {
  const [busy, setBusy] = useState<string | null>(null);
  const download = async (d: (typeof designs)[number]) => {
    setBusy(d.url);
    try {
      // The assets CDN allows CORS, so the file saves with a proper name instead of opening a tab.
      const blob = await (await fetch(d.url)).blob();
      const href = URL.createObjectURL(blob);
      const a = Object.assign(document.createElement("a"), { href, download: `${d.name.replace(/[^\w-]+/g, "-").toLowerCase() || "design"}.png` });
      a.click();
      setTimeout(() => URL.revokeObjectURL(href), 2000);
    } catch {
      window.open(d.url, "_blank", "noopener");
    } finally {
      setBusy(null);
    }
  };
  return (
    <div className="space-y-2" aria-label="Designs">
      <p className="text-xs font-medium text-slate-2">{designs.length === 1 ? "Your design" : `Your designs (${designs.length})`}</p>
      <div className={cn("grid gap-3", designs.length > 1 && "sm:grid-cols-2")}>
        {designs.map((d) => (
          <figure key={d.url} className="overflow-hidden rounded-xl border border-line-soft bg-obsidian">
            <a href={d.url} target="_blank" rel="noreferrer" title="Open full size" className="block bg-[repeating-conic-gradient(#ffffff0d_0_25%,transparent_0_50%)] bg-[length:16px_16px]">
              {/* eslint-disable-next-line @next/next/no-img-element -- generated asset on Codaq's CDN */}
              <img src={d.url} alt={d.name} width={d.width} height={d.height} loading="lazy" className="mx-auto max-h-80 w-auto object-contain" />
            </a>
            <figcaption className="flex items-center gap-2 border-t border-line-soft px-3 py-2">
              <span className="min-w-0 flex-1 truncate text-xs text-white">{d.name}</span>
              <span className="shrink-0 text-[11px] text-slate">{d.width}×{d.height}</span>
              <button type="button" onClick={() => void download(d)} disabled={busy === d.url} className="btn-outline px-2.5 py-1 text-xs">
                {busy === d.url ? <Loader2 className="size-3.5 animate-spin" /> : <Download className="size-3.5" />} PNG
              </button>
            </figcaption>
          </figure>
        ))}
      </div>
    </div>
  );
}

function FeatureTestBadge({ results }: { results: { feature: string; works: boolean }[] }) {
  const [open, setOpen] = useState(false);
  const ok = results.filter((r) => r.works).length;
  const all = ok === results.length;
  return (
    <div className="space-y-1">
      <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open} className={cn("inline-flex items-center gap-1.5 text-xs", all ? "text-success" : "text-warning")}>
        {all ? <CircleCheck className="size-3.5" /> : <ShieldAlert className="size-3.5" />}
        {all ? `Tested like a visitor: ${ok} feature${ok === 1 ? "" : "s"} work` : `Tested like a visitor: ${ok} of ${results.length} features work`}
        <ChevronDown className={cn("size-3 transition", !open && "-rotate-90")} />
      </button>
      {open && (
        <ul className="space-y-0.5 pl-5">
          {results.map((r, i) => (
            <li key={i} className="flex items-center gap-1.5 text-[11.5px] text-slate-2">
              {r.works ? <Check className="size-3 text-success" /> : <CircleX className="size-3 text-warning" />} {r.feature}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Result of the server-side build check: whether the saved project builds for the preview. */
function BuildCheckBadge({ checks }: { checks: BuildChecks }) {
  const [open, setOpen] = useState(false);
  const { status, errors } = checks.build;
  if (status === "not-applicable") return null;
  return (
    <div className="space-y-1.5">
      {status === "passed" && (
        <p className="inline-flex items-center gap-1.5 text-xs text-success">
          <CircleCheck className="size-3.5" /> Checked: the app builds
        </p>
      )}
      {status === "failed" && (
        <div className="rounded-lg border border-danger/30 bg-danger/[0.06]">
          <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open} className="flex w-full items-center gap-1.5 px-2.5 py-1.5 text-left text-xs text-danger">
            <CircleX className="size-3.5" /> The app didn&apos;t build ({errors.length} problem{errors.length === 1 ? "" : "s"})
            <ChevronDown className={cn("ml-auto size-3.5 transition", open && "rotate-180")} />
          </button>
          {open && (
            <ul className="space-y-1 border-t border-danger/20 px-2.5 py-2 font-mono text-[11px] text-slate-2">
              {errors.map((e, i) => (
                <li key={i} className="break-words">{e}</li>
              ))}
            </ul>
          )}
        </div>
      )}

    </div>
  );
}

/**
 * Result of the security gate, in plain words. Builders only need to know: is it safe to publish,
 * and is there anything to do? Technical details (packages, files, advisories) stay folded away
 * for developers who want them.
 */
function SecurityBadge({ report, onFix }: { report: SecurityReport; onFix?: () => void }) {
  const [details, setDetails] = useState(false);
  const view = securityView(report);
  const { critical, high, medium, low } = view.counts;
  const serious = critical + high;
  const minor = medium + low;
  const fixed = view.autoFix?.fixed ?? 0;
  if (serious + minor === 0 || (!view.blocked && serious === 0)) {
    return (
      <div className="space-y-1">
        <p className="inline-flex items-center gap-1.5 text-xs text-success">
          <ShieldCheck className="size-3.5" /> Security check passed
          {fixed ? ` · ${fixed} issue${fixed === 1 ? "" : "s"} fixed for you` : ""}
        </p>
        {minor > 0 && (
          <>
            <button type="button" onClick={() => setDetails((v) => !v)} aria-expanded={details} className="block text-[11px] text-slate hover:text-white">
              {details ? "Hide" : "Show"} {minor} minor note{minor === 1 ? "" : "s"} for developers
            </button>
            {details && <TechnicalFindings findings={view.findings} />}
          </>
        )}
      </div>
    );
  }
  return (
    <div className="rounded-lg border border-danger/30 bg-danger/[0.05] p-3">
      <p className="flex items-center gap-1.5 text-sm font-medium text-white">
        <ShieldAlert className="size-4 text-danger" /> {serious} security problem{serious === 1 ? "" : "s"} to fix before publishing
      </p>
      <p className="mt-1 text-xs leading-relaxed text-slate-2">Codaq can fix {serious === 1 ? "it" : "them"} for you. It&apos;s free and takes a minute or two.</p>
      <div className="mt-2.5 flex flex-wrap items-center gap-3">
        {onFix && (
          <button type="button" onClick={onFix} className="btn-primary px-3 py-1.5 text-xs">
            <Wrench className="size-3.5" /> Fix it for me (free)
          </button>
        )}
        <button type="button" onClick={() => setDetails((v) => !v)} aria-expanded={details} className="text-[11px] text-slate hover:text-white">
          {details ? "Hide" : "Show"} technical details
        </button>
      </div>
      {details && <TechnicalFindings findings={view.findings} />}
    </div>
  );
}

/** For developers: one short line per finding (what and how to fix), no advisories or paths. */
function TechnicalFindings({ findings }: { findings: ReturnType<typeof securityView>["findings"] }) {
  const seen = new Set<string>();
  const rows = findings.filter((f) => {
    const key = f.package ? `${f.package.name}@${f.package.version}` : f.title;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  return (
    <ul className="mt-2 space-y-1.5 border-t border-white/[0.06] pt-2">
      {rows.slice(0, 12).map((f, i) => (
        <li key={i} className="text-[11px] leading-snug text-slate-2">
          <span className={cn("mr-1.5 font-semibold capitalize", f.severity === "critical" || f.severity === "high" ? "text-danger" : "text-slate")}>{f.severity}</span>
          {f.package ? `${f.package.name} ${f.package.version}` : f.title.split(":")[0]}
          {f.fix && <span className="block text-slate">{f.fix}</span>}
        </li>
      ))}
      {rows.length > 12 && <li className="text-[11px] text-slate">and {rows.length - 12} more</li>}
    </ul>
  );
}

/** Secure box for request_secret. The value lives only in this input and is cleared as soon as it is sent. */
function SecretBox({ secret, onSubmit }: { secret: PendingSecret; onSubmit: (value: string | null) => void }) {
  const [value, setValue] = useState("");
  const link = secret.link && /^https:\/\//.test(secret.link) ? secret.link : null;
  const save = () => {
    if (!value || secret.sending) return;
    onSubmit(value);
    setValue("");
  };
  return (
    <form
      role="alertdialog"
      aria-labelledby={`secret-${secret.requestId}`}
      className="rounded-xl border border-pink/40 bg-pink/[0.06] p-3.5 text-sm"
      onSubmit={(e) => {
        e.preventDefault();
        save();
      }}
    >
      <p id={`secret-${secret.requestId}`} className="flex items-center gap-1.5 font-medium text-white">
        <KeyRound className="size-4 text-pink" /> Codaq needs a key
      </p>
      <p className="mt-1.5 whitespace-pre-wrap text-slate-2">{secret.description}</p>
      {link && (
        <a href={link} target="_blank" rel="noopener noreferrer" className="mt-1 inline-block text-xs text-pink hover:underline">
          Where to get it
        </a>
      )}
      <label htmlFor={`secret-name-${secret.requestId}`} className="mt-3 block text-[11px] text-slate">Name</label>
      <input id={`secret-name-${secret.requestId}`} readOnly value={secret.name} className="mt-1 w-full rounded-lg border border-line bg-obsidian px-2.5 py-1.5 font-mono text-xs text-slate-2 outline-none" />
      <label htmlFor={`secret-value-${secret.requestId}`} className="mt-2 block text-[11px] text-slate">Value</label>
      <input
        id={`secret-value-${secret.requestId}`}
        type="password"
        autoComplete="off"
        spellCheck={false}
        maxLength={8000}
        value={value}
        disabled={secret.sending}
        onChange={(e) => setValue(e.target.value)}
        className="mt-1 w-full rounded-lg border border-line bg-obsidian px-2.5 py-1.5 font-mono text-xs text-white outline-none focus:border-pink/60"
      />
      {secret.error && <p className="mt-2 text-xs text-[#ffb3c1]">{secret.error}</p>}
      <div className="mt-3 flex gap-2">
        <button type="submit" disabled={!value || secret.sending} className="btn-primary px-3 py-1.5 text-xs">
          {secret.sending ? "Saving…" : "Save"}
        </button>
        <button type="button" disabled={secret.sending} onClick={() => onSubmit(null)} className="btn-outline px-3 py-1.5 text-xs">Skip</button>
      </div>
      <p className="mt-2 text-[11px] text-slate">Stored encrypted with this project&apos;s environment variables. Codaq&apos;s AI never sees the value.</p>
    </form>
  );
}

/**
 * Ask first: the site's real business details. A countdown shows how long Codaq waits; typing in a
 * field pauses it (the server gives up to 90 seconds more, once, so a build never stalls).
 */
function DetailsCard({ details, onSubmit }: { details: PendingDetails; onSubmit: (values: Record<string, string> | null | "hold") => void }) {
  const [values, setValues] = useState<Record<string, string>>(() => Object.fromEntries(details.fields.map((f) => [f.key, f.value])));
  const [left, setLeft] = useState(() => Math.max(0, Math.ceil((Date.parse(details.expiresAt) - Date.now()) / 1000)));
  const [typing, setTyping] = useState(false);
  useEffect(() => {
    if (typing || details.sending) return;
    const t = setInterval(() => setLeft(Math.max(0, Math.ceil((Date.parse(details.expiresAt) - Date.now()) / 1000))), 250);
    return () => clearInterval(t);
  }, [details.expiresAt, typing, details.sending]);
  const filled = Object.values(values).some((v) => v.trim());
  const pct = Math.max(0, Math.min(100, (left / Math.max(1, details.seconds)) * 100));
  return (
    <form
      role="dialog"
      aria-labelledby={`details-${details.requestId}`}
      className="rounded-xl border border-pink/40 bg-charcoal-2 p-3.5 text-sm"
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit(filled ? Object.fromEntries(Object.entries(values).map(([k, v]) => [k, v.trim()]).filter(([, v]) => v)) : null);
      }}
    >
      <div className="flex items-center justify-between gap-2">
        <p id={`details-${details.requestId}`} className="flex items-center gap-1.5 font-medium text-white">
          <MessageCircleQuestion className="size-4 text-pink" /> Your business details
        </p>
        <span className="font-mono text-xs text-slate-2" aria-live="polite" aria-label={`${left} seconds left`}>
          {typing ? "paused, take your time" : `${left}s`}
        </span>
      </div>
      <div className="mt-2 h-1 overflow-hidden rounded-full bg-line" aria-hidden="true">
        <div className="h-full bg-pink transition-[width] duration-200" style={{ width: `${typing ? 100 : pct}%` }} />
      </div>
      <p className="mt-2 text-xs text-slate-2">Codaq won&apos;t make these up. Add what you have; anything left empty uses a clearly marked placeholder you can replace later.</p>
      <div className="mt-3 grid gap-2">
        {details.fields.map((f) => (
          <label key={f.key} className="block">
            <span className="text-[11px] text-slate">{f.label}</span>
            <input
              value={values[f.key] ?? ""}
              placeholder={f.hint}
              maxLength={200}
              disabled={details.sending}
              onFocus={() => {
                if (!typing) onSubmit("hold");
                setTyping(true);
              }}
              onChange={(e) => setValues((v) => ({ ...v, [f.key]: e.target.value }))}
              className="mt-0.5 w-full rounded-lg border border-line bg-obsidian px-2.5 py-1.5 text-xs text-white outline-none placeholder:text-slate focus:border-pink/70"
            />
          </label>
        ))}
      </div>
      <div className="mt-3 flex flex-wrap gap-2">
        <button type="submit" disabled={!filled || details.sending} className="btn-primary px-3 py-1.5 text-xs">
          Use these details
        </button>
        <button type="button" disabled={details.sending} onClick={() => onSubmit(null)} className="btn-outline px-3 py-1.5 text-xs">
          Keep building / Skip
        </button>
      </div>
    </form>
  );
}

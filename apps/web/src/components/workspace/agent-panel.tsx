"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import {
  ArrowUp,
  Check,
  ChevronDown,
  CircleCheck,
  CircleStop,
  CircleX,
  FilePen,
  FilePlus2,
  Loader2,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  Wrench,
} from "lucide-react";
import { formatUsd } from "@codaq/core";
import { cn, LogoMark } from "@codaq/ui";
import { ModelPicker, type ModelChoice } from "@/components/prompt/model-picker";
import type { BuildChecks, Generation, SecurityReport } from "@/lib/api";
import { Markdown } from "./markdown";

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
}

export interface Notice {
  kind: "error" | "info" | "upgrade";
  text: string;
}

export function AgentPanel({
  generations,
  stream,
  notice,
  disabled,
  onSend,
  onStop,
  onRestore,
  onOpenFile,
}: {
  generations: Generation[];
  stream: StreamState | null;
  notice: Notice | null;
  disabled: boolean;
  onSend: (prompt: string, model: ModelChoice) => void;
  onStop: () => void;
  onRestore: (index: number) => void;
  onOpenFile: (path: string) => void;
}) {
  const [prompt, setPrompt] = useState("");
  const [model, setModel] = useState<ModelChoice>("auto");
  const scroller = useRef<HTMLDivElement>(null);
  const busy = Boolean(stream);

  useEffect(() => {
    scroller.current?.scrollTo({ top: scroller.current.scrollHeight, behavior: "smooth" });
  }, [generations.length, stream?.filesWritten.length, stream?.writing, stream?.message, notice]);

  const submit = () => {
    const p = prompt.trim();
    if (!p || busy || disabled) return;
    onSend(p, model);
    setPrompt("");
  };

  return (
    <div className="flex h-full flex-col">
      <div ref={scroller} className="flex-1 space-y-6 overflow-y-auto px-4 py-5">
        {generations.length === 0 && !stream && (
          <div className="px-1 pt-6">
            <p className="text-lg font-medium text-white">What should we build?</p>
            <p className="mt-1 text-sm text-slate">Describe the app or the change you want. You&apos;ll see the plan, each file as it&apos;s written, and the app running on the right.</p>
          </div>
        )}

        {generations.map((g, i) => (
          <Turn key={g.generationId} prompt={g.prompt}>
            <AgentReply
              plan={g.plan ?? []}
              doneSteps={(g.plan ?? []).length}
              files={g.files}
              created={g.created ?? []}
              writing={null}
              message={g.message || (g.files.length ? "" : "No changes were made.")}
              security={g.security}
              checks={g.checks}
              onOpenFile={onOpenFile}
              footer={
                <>
                  {/* Usage is shown only now the task is done — never as a live counter. */}
                  <span className="font-mono" title="Credit used for this task">{formatUsd(g.chargedMicro, { precision: 4 })}</span>
                  {g.stopped === "balance" && <span className="text-warning">stopped: out of credit</span>}
                  {g.stopped === "user" && <span>stopped</span>}
                  {g.stopped === "limit" && <span className="text-warning">hit length limit</span>}
                  {i < generations.length - 1 && g.version && (
                    <button type="button" onClick={() => onRestore(i)} className="ml-auto inline-flex items-center gap-1 hover:text-white" title="Restore the project to this point">
                      <RotateCcw className="size-3" /> Restore
                    </button>
                  )}
                </>
              }
            />
          </Turn>
        ))}

        {stream && (
          <Turn prompt={stream.prompt}>
            <AgentReply
              live
              status={
                stream.stage === "connecting"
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
              onOpenFile={onOpenFile}
              footer={<span className="text-slate">Working…</span>}
            />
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
            {notice.kind === "upgrade" && (
              <Link href="/billing" className="btn-primary mt-3 w-full py-2 text-xs">
                Choose a plan
              </Link>
            )}
          </div>
        )}
      </div>

      <form
        className="p-3"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <div className="rounded-2xl border border-line bg-obsidian p-2.5 transition focus-within:border-pink/60">
          <label htmlFor="agent-prompt" className="sr-only">
            Message Codaq
          </label>
          <textarea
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
            placeholder={generations.length ? "Ask for a change…" : "Describe your app…"}
            className="block w-full resize-none bg-transparent px-1.5 py-1 text-base text-white sm:text-[15px] outline-none placeholder:text-slate focus-visible:outline-none"
          />
          <div className="mt-1.5 flex items-center justify-between">
            <ModelPicker value={model} onChange={setModel} direction="up" />
            {busy ? (
              <button type="button" onClick={onStop} className="inline-flex items-center gap-1.5 rounded-full bg-white/10 px-3 py-1.5 text-xs text-white hover:bg-white/15" aria-label="Stop">
                <CircleStop className="size-4" /> Stop
              </button>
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
      </form>
    </div>
  );
}

/** One exchange: the user's message on the right, Codaq's reply on the left. */
function Turn({ prompt, children }: { prompt: string; children: React.ReactNode }) {
  return (
    <div className="space-y-4">
      <div className="flex justify-end">
        <div className="max-w-[85%] rounded-2xl rounded-br-md bg-pink/[0.16] px-4 py-2.5 text-[15px] break-words whitespace-pre-wrap text-white ring-1 ring-pink/25">
          {prompt}
        </div>
      </div>
      {children}
    </div>
  );
}

function AgentReply({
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
}: {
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
}) {
  const [showFiles, setShowFiles] = useState(true);
  const activityLines = (activity ?? "").split("\n").map((l) => l.trim()).filter(Boolean).slice(-8);
  return (
    <div className="flex items-start gap-2.5">
      <LogoMark className={cn("mt-1 size-6 shrink-0", live && "animate-logo-pulse")} glow={false} />
      <div className="min-w-0 max-w-[92%] space-y-2">
      <div className="space-y-3 rounded-2xl rounded-tl-md border border-line-soft bg-white/[0.035] px-4 py-3">
        {live && status && (
          <p className="flex items-center gap-2 text-sm text-pink">
            <Loader2 className="size-3.5 animate-spin" /> {status}
          </p>
        )}

        {/* Live activity: a clean, standalone log of what the agent is doing (not the summary). */}
        {live && activityLines.length > 0 && (
          <div className="overflow-hidden rounded-lg border border-line-soft bg-obsidian/60">
            <p className="border-b border-line-soft px-3 py-1.5 text-[10px] font-semibold tracking-[0.12em] text-slate uppercase">Activity</p>
            <ul className="space-y-1 px-3 py-2">
              {activityLines.map((line, i) => {
                const failed = line.startsWith("!");
                const label = line.replace(/^[+!]\s*/, "");
                return (
                  <li key={i} className="flex items-center gap-2 text-[13px] leading-relaxed text-slate-2">
                    {failed ? <ShieldAlert className="size-3.5 shrink-0 text-warning" /> : <Check className="size-3.5 shrink-0 text-success" />}
                    <span>{label}</span>
                  </li>
                );
              })}
            </ul>
          </div>
        )}

        {plan.length > 0 && (
          <ol className="space-y-1.5">
            {plan.map((step, i) => {
              const done = i < doneSteps;
              const current = live && i === doneSteps;
              return (
                <li key={i} className="flex items-start gap-2.5 text-sm">
                  <span
                    className={cn(
                      "mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-full border",
                      done ? "border-success bg-success/15 text-success" : current ? "border-pink text-pink" : "border-line text-transparent",
                    )}
                  >
                    {done ? <Check className="size-2.5" strokeWidth={3} /> : current ? <span className="size-1.5 animate-pulse rounded-full bg-pink" /> : null}
                  </span>
                  <span className={done ? "text-slate-2" : current ? "text-white" : "text-slate"}>{step}</span>
                </li>
              );
            })}
          </ol>
        )}

        {files.length > 0 && (
          <div className="overflow-hidden rounded-xl border border-line-soft bg-obsidian/60">
            <button type="button" onClick={() => setShowFiles((v) => !v)} aria-expanded={showFiles} className="flex w-full items-center justify-between px-3 py-2 text-xs text-slate hover:text-white">
              {files.length} file{files.length > 1 ? "s" : ""} {live ? "so far" : "changed"}
              <ChevronDown className={cn("size-3.5 transition", !showFiles && "-rotate-90")} />
            </button>
            {showFiles && (
              <ul className="border-t border-line-soft">
                {files.map((f) => {
                  const isWriting = f === writing;
                  const Icon = created.includes(f) ? FilePlus2 : FilePen;
                  return (
                    <li key={f}>
                      <button type="button" onClick={() => onOpenFile(f)} className="flex w-full items-center gap-2 px-3 py-1.5 text-left font-mono text-xs text-slate-2 hover:bg-white/[0.04] hover:text-white">
                        {isWriting ? <Loader2 className="size-3.5 animate-spin text-pink" /> : <Icon className="size-3.5 text-slate" />}
                        <span className="truncate">{f}</span>
                        <span className="ml-auto text-[10px] text-slate">{isWriting ? "writing" : created.includes(f) ? "created" : "edited"}</span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        )}

        {message && <Markdown text={message} className="space-y-2.5 text-[15px] leading-relaxed break-words text-slate-2" />}

        {checks && <BuildCheckBadge checks={checks} />}
        {security && <SecurityBadge report={security} />}
      </div>
        <div className="flex items-center gap-3 px-1 text-[11px] text-slate">{footer}</div>
      </div>
    </div>
  );
}

/** Result of the server-side build check: whether the saved project builds for the preview. */
function BuildCheckBadge({ checks }: { checks: BuildChecks }) {
  const [open, setOpen] = useState(false);
  const { status, errors } = checks.build;
  const skipped = checks.skippedPaths ?? [];
  if (status === "not-applicable" && !skipped.length) return null;
  return (
    <div className="space-y-1.5">
      {status === "passed" && (
        <p className="inline-flex items-center gap-1.5 text-xs text-success">
          <CircleCheck className="size-3.5" /> Build check passed
        </p>
      )}
      {status === "failed" && (
        <div className="rounded-lg border border-danger/30 bg-danger/[0.06]">
          <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open} className="flex w-full items-center gap-1.5 px-2.5 py-1.5 text-left text-xs text-danger">
            <CircleX className="size-3.5" /> Build check failed: {errors.length} problem{errors.length === 1 ? "" : "s"}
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
      {skipped.length > 0 && <p className="text-xs text-warning">Skipped invalid file paths: {skipped.join(", ")}</p>}
    </div>
  );
}

/** Result of the server-side security scan for one generation. */
function SecurityBadge({ report }: { report: SecurityReport }) {
  const [open, setOpen] = useState(false);
  const { high, medium, low } = report.summary;
  if (high + medium + low === 0) {
    return (
      <p className="inline-flex items-center gap-1.5 text-xs text-success">
        <ShieldCheck className="size-3.5" /> Security scan passed
      </p>
    );
  }
  return (
    <div className="rounded-lg border border-line-soft bg-obsidian/60">
      <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open} className={cn("flex w-full items-center gap-1.5 px-2.5 py-1.5 text-left text-xs", high ? "text-danger" : "text-warning")}>
        {high ? <ShieldAlert className="size-3.5" /> : <Wrench className="size-3.5" />}
        Security scan: {[high && `${high} high`, medium && `${medium} medium`, low && `${low} low`].filter(Boolean).join(", ")}
        <ChevronDown className={cn("ml-auto size-3.5 transition", open && "rotate-180")} />
      </button>
      {open && (
        <ul className="space-y-1.5 border-t border-line-soft px-2.5 py-2">
          {report.findings.map((f, i) => (
            <li key={i} className="text-[11px] leading-snug">
              <span className={cn("mr-1.5 font-semibold", f.severity === "HIGH" ? "text-danger" : f.severity === "MEDIUM" ? "text-warning" : "text-slate")}>{f.severity}</span>
              <span className="font-mono text-slate">
                {f.file}:{f.line}
              </span>
              <span className="block text-slate-2">{f.message}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

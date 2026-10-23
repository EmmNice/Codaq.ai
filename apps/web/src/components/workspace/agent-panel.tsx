"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { ArrowUp, Bot, ChevronDown, CircleStop, FileCode2, Loader2, RotateCcw, ShieldAlert, ShieldCheck, User } from "lucide-react";
import { formatUsd } from "@codaq/core";
import { ModelPicker, type ModelChoice } from "@/components/prompt/model-picker";
import type { Generation, SecurityReport } from "@/lib/api";
import { cn } from "@codaq/ui";

export interface StreamState {
  generationId: string | null;
  stage: "connecting" | "routing" | "generating";
  modelLabel?: string;
  message: string;
  writing: string | null;
  filesWritten: string[];
  costMicro: number;
  prompt: string;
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
}: {
  generations: Generation[];
  stream: StreamState | null;
  notice: Notice | null;
  disabled: boolean;
  onSend: (prompt: string, model: ModelChoice) => void;
  onStop: () => void;
  onRestore: (index: number) => void;
}) {
  const [prompt, setPrompt] = useState("");
  const [model, setModel] = useState<ModelChoice>("auto");
  const scroller = useRef<HTMLDivElement>(null);
  const busy = Boolean(stream);

  useEffect(() => {
    scroller.current?.scrollTo({ top: scroller.current.scrollHeight, behavior: "smooth" });
  }, [generations.length, stream?.message, stream?.filesWritten.length, notice]);

  const submit = () => {
    const p = prompt.trim();
    if (!p || busy || disabled) return;
    onSend(p, model);
    setPrompt("");
  };

  return (
    <div className="flex h-full flex-col">
      <div ref={scroller} className="flex-1 space-y-4 overflow-y-auto p-3">
        {generations.length === 0 && !stream && (
          <div className="rounded-xl border border-line-soft bg-obsidian p-4 text-sm text-slate">
            <p className="font-medium text-white">Describe what you want to build.</p>
            <p className="mt-1">Codaq writes the code, shows it live, and you can keep asking for changes.</p>
          </div>
        )}

        {generations.map((g, i) => (
          <div key={g.generationId} className="space-y-2">
            <Bubble role="user">{g.prompt}</Bubble>
            <Bubble role="agent">
              {g.message || (g.files.length ? "Updated the project." : "No changes were made.")}
              {g.files.length > 0 && <FileList files={g.files} />}
              {g.security && <SecurityBadge report={g.security} />}
              <div className="mt-2 flex items-center gap-3 text-[11px] text-slate">
                <span>{g.model}</span>
                <span className="font-mono">{formatUsd(g.chargedMicro, { precision: 4 })}</span>
                {g.stopped === "balance" && <span className="text-warning">paused: out of credits</span>}
                {g.stopped === "user" && <span>stopped</span>}
                {g.stopped === "limit" && <span>reached length limit</span>}
                {i < generations.length - 1 && g.files.length > 0 && (
                  <button type="button" onClick={() => onRestore(i)} className="ml-auto inline-flex items-center gap-1 hover:text-white" title="Restore the project to this point">
                    <RotateCcw className="size-3" /> Restore
                  </button>
                )}
              </div>
            </Bubble>
          </div>
        ))}

        {stream && (
          <div className="space-y-2">
            <Bubble role="user">{stream.prompt}</Bubble>
            <Bubble role="agent" live>
              <div className="flex items-center gap-2 text-xs text-pink">
                <Loader2 className="size-3.5 animate-spin" />
                {stream.stage === "connecting" && "Connecting…"}
                {stream.stage === "routing" && "Choosing the best model…"}
                {stream.stage === "generating" && (stream.writing ? `Writing ${stream.writing}` : `${stream.modelLabel ?? "AI"} is thinking…`)}
              </div>
              {stream.message && <p className="mt-2 whitespace-pre-wrap">{stream.message}</p>}
              {stream.filesWritten.length > 0 && <FileList files={stream.filesWritten} />}
              <p className="mt-2 font-mono text-[11px] text-slate">cost so far {formatUsd(stream.costMicro, { precision: 4 })}</p>
            </Bubble>
          </div>
        )}

        {notice && (
          <div
            role="alert"
            className={cn(
              "rounded-xl border p-3 text-sm",
              notice.kind === "error" && "border-danger/40 bg-danger/10 text-[#ffb3c1]",
              notice.kind === "info" && "border-line bg-charcoal text-slate-2",
              notice.kind === "upgrade" && "border-pink/50 bg-pink/10 text-white",
            )}
          >
            {notice.text}
            {notice.kind === "upgrade" && (
              <Link href="/billing" className="btn-primary mt-3 w-full py-2 text-xs">
                Upgrade plan
              </Link>
            )}
          </div>
        )}
      </div>

      <form
        className="border-t border-line-soft p-3"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <div className="rounded-xl border border-line bg-obsidian p-2 transition focus-within:border-pink/70 focus-within:shadow-[0_0_0_3px_rgb(255_19_240/0.12)]">
          <label htmlFor="agent-prompt" className="sr-only">
            Ask Codaq
          </label>
          <textarea
            id="agent-prompt"
            rows={3}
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
            className="block w-full resize-none bg-transparent px-1.5 py-1 text-sm text-white outline-none placeholder:text-slate focus-visible:outline-none"
          />
          <div className="mt-1 flex items-center justify-between">
            <ModelPicker value={model} onChange={setModel} direction="up" />
            {busy ? (
              <button type="button" onClick={onStop} className="btn-outline px-3 py-1.5 text-xs" aria-label="Stop generation">
                <CircleStop className="size-4 text-pink" /> Stop
              </button>
            ) : (
              <button type="submit" disabled={!prompt.trim() || disabled} className="btn-primary p-2" aria-label="Send">
                <ArrowUp className="size-4" />
              </button>
            )}
          </div>
        </div>
      </form>
    </div>
  );
}

function Bubble({ role, live, children }: { role: "user" | "agent"; live?: boolean; children: React.ReactNode }) {
  const Icon = role === "user" ? User : Bot;
  return (
    <div className="flex gap-2.5">
      <span
        className={cn(
          "mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-lg",
          role === "user" ? "bg-white/[0.06] text-slate-2" : "bg-pink/15 text-pink",
          live && "shadow-glow",
        )}
      >
        <Icon className="size-3.5" />
      </span>
      <div className={cn("min-w-0 flex-1 text-sm leading-relaxed", role === "user" ? "text-white" : "text-slate-2")}>{children}</div>
    </div>
  );
}

function FileList({ files }: { files: string[] }) {
  return (
    <ul className="mt-2 space-y-1">
      {files.map((f) => (
        <li key={f} className="flex items-center gap-1.5 font-mono text-[11px] text-slate">
          <FileCode2 className="size-3 text-pink" /> {f}
        </li>
      ))}
    </ul>
  );
}

/** Result of the server-side security scan for one generation. */
function SecurityBadge({ report }: { report: SecurityReport }) {
  const [open, setOpen] = useState(false);
  const { high, medium, low } = report.summary;
  const total = high + medium + low;
  if (total === 0) {
    return (
      <p className="mt-2 inline-flex items-center gap-1.5 text-[11px] text-success">
        <ShieldCheck className="size-3.5" /> Security scan passed
      </p>
    );
  }
  return (
    <div className="mt-2 rounded-lg border border-line-soft bg-obsidian/60">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className={cn("flex w-full items-center gap-1.5 px-2.5 py-1.5 text-left text-[11px]", high ? "text-danger" : "text-warning")}
      >
        <ShieldAlert className="size-3.5" />
        Security scan: {[high && `${high} high`, medium && `${medium} medium`, low && `${low} low`].filter(Boolean).join(", ")}
        <ChevronDown className={cn("ml-auto size-3.5 transition", open && "rotate-180")} />
      </button>
      {open && (
        <ul className="space-y-1.5 border-t border-line-soft px-2.5 py-2">
          {report.findings.map((f, i) => (
            <li key={i} className="text-[11px] leading-snug">
              <span className={cn("mr-1.5 font-semibold", f.severity === "HIGH" ? "text-danger" : f.severity === "MEDIUM" ? "text-warning" : "text-slate")}>
                {f.severity}
              </span>
              <span className="font-mono text-slate">{f.file}:{f.line}</span>
              <span className="block text-slate-2">{f.message}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

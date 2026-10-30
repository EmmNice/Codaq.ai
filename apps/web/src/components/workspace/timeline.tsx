"use client";

/**
 * The task timeline: the agent's short narration, then a "Thought (N) + Tools (M)" card
 * per stretch of work. Open a card for the reasoning (italic) and the tools; open a tool to see what
 * it did (the code it wrote, the diff, the command and its output, what a check found).
 * Same data and grouping as the mobile app (@codaq/core timeline).
 */
import { useState } from "react";
import { groupTimeline, workTitle, type TimelineBlock, type TimelineItem, type ToolDetail } from "@codaq/core";
import { cn } from "@codaq/ui";
import { Check, ChevronDown, ChevronRight, FilePen, FilePlus2, FileSearch, Globe, Hammer, Image as ImageIcon, Loader2, Search, ShieldAlert, Sparkles, SquareTerminal, X } from "lucide-react";
import { Markdown } from "./markdown";

export function Timeline({ items, live, clean }: { items: TimelineItem[]; live?: boolean; clean?: boolean }) {
  const blocks = groupTimeline(items);
  if (!blocks.length) return null;
  return (
    <div className="space-y-2.5">
      {blocks.map((b, i) =>
        b.type === "say" ? (
          <Markdown key={b.id} text={b.text} className={cn("space-y-2 text-[14.5px] leading-relaxed break-words", clean ? "text-white/85" : "text-slate-2")} />
        ) : (
          <WorkCard key={b.id} block={b} live={Boolean(live) && i === blocks.length - 1} clean={clean} />
        ),
      )}
    </div>
  );
}

function WorkCard({ block, live, clean }: { block: Extract<TimelineBlock, { type: "work" }>; live: boolean; clean?: boolean }) {
  // Open by default: the model's thinking and steps are there to read without tapping.
  const [open, setOpen] = useState(true);
  const lastThought = [...block.items].reverse().find((x) => x.kind === "think");
  const current = live ? (block.current ?? (lastThought?.kind === "think" ? "Thinking" : undefined)) : undefined;
  return (
    <div className={cn("overflow-hidden rounded-lg", clean ? "border-l-2 border-pink/70 bg-white/[0.04]" : "border border-line-soft bg-obsidian/60")}>
      <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open} className="flex w-full items-start gap-2 px-3 py-2 text-left text-[13px] text-slate-2 hover:text-white">
        <Sparkles className={cn("mt-0.5 size-3.5 shrink-0 text-pink", live && "animate-pulse")} />
        <span className={cn("min-w-0 flex-1", block.lead ? "line-clamp-2 text-white/85" : current ? "truncate italic text-white/80" : "truncate")}>{block.lead || (current ? `${current}…` : "")}</span>
        <span className="mt-0.5 shrink-0 text-xs text-pink">{workTitle(block)}</span>
        <ChevronDown className={cn("size-3.5 shrink-0 text-pink transition", !open && "-rotate-90")} />
      </button>
      {open && (
        <div className="max-h-[28rem] space-y-1 overflow-y-auto border-t border-white/[0.06] px-3 py-2">
          {block.items.map((it) =>
            it.kind === "think" ? (
              <p key={it.id} className="py-1 text-[13px] leading-relaxed whitespace-pre-wrap text-slate-2 italic">{it.text}</p>
            ) : it.kind === "tool" ? (
              <ToolRow key={it.id} item={it} clean={clean} />
            ) : (
              <p key={it.id} className="flex items-center gap-2 py-0.5 text-[12.5px] text-slate">
                {it.ok === false ? <ShieldAlert className="size-3.5 shrink-0 text-warning" /> : <Check className="size-3.5 shrink-0 text-success" />}
                {it.text}
              </p>
            ),
          )}
        </div>
      )}
    </div>
  );
}

const ICONS: Record<string, typeof Check> = {
  write_file: FilePlus2,
  edit_file: FilePen,
  rename_file: FilePen,
  delete_file: FilePen,
  read_file: FileSearch,
  list_files: FileSearch,
  search_files: Search,
  run_command: SquareTerminal,
  start_server: SquareTerminal,
  server_logs: SquareTerminal,
  http_request: Globe,
  check_build: Hammer,
  check_in_browser: Globe,
  look_at_page: Globe,
  find_images: ImageIcon,
  generate_image: ImageIcon,
  create_graphic: ImageIcon,
  edit_image: ImageIcon,
  create_logo: ImageIcon,
};

function ToolRow({ item, clean }: { item: Extract<TimelineItem, { kind: "tool" }>; clean?: boolean }) {
  const [open, setOpen] = useState(false);
  const Icon = ICONS[item.tool] ?? SquareTerminal;
  // Clean view (what a non-technical person sees): the plain step label only — never the raw
  // command, terminal output, diff or code behind it.
  const can = Boolean(item.detail) && !clean;
  return (
    <div>
      <button
        type="button"
        disabled={!can}
        onClick={() => setOpen((v) => !v)}
        aria-expanded={can ? open : undefined}
        className={cn("flex w-full items-center gap-2 rounded px-1 py-1 text-left text-[13px]", can ? "hover:bg-white/[0.04]" : "cursor-default")}
      >
        {item.status === "running" ? (
          <Loader2 className="size-3.5 shrink-0 animate-spin text-pink" />
        ) : item.status === "error" ? (
          <X className="size-3.5 shrink-0 text-warning" />
        ) : (
          <Icon className="size-3.5 shrink-0 text-success" />
        )}
        <span className={cn("min-w-0 flex-1 truncate font-medium", item.status === "error" ? "text-warning" : "text-white/90")}>{item.label}</span>
        {can && <ChevronRight className={cn("size-3.5 shrink-0 text-slate transition", open && "rotate-90")} />}
      </button>
      {open && item.detail && <DetailView d={item.detail} />}
    </div>
  );
}

/** What a tool did: code, a diff, a command and its output, or what a check found. */
export function DetailView({ d }: { d: ToolDetail }) {
  return (
    <div className="my-1 ml-5 space-y-1.5 overflow-hidden rounded-md border border-white/[0.08] bg-black/40 text-[12px]">
      {d.path && <p className="border-b border-white/[0.06] px-2.5 py-1 font-mono text-[11px] text-slate">{d.path}</p>}
      {d.command && <pre className="overflow-x-auto px-2.5 pt-1.5 font-mono whitespace-pre text-white">$ {d.command}</pre>}
      {d.output && <pre className="max-h-64 overflow-auto px-2.5 font-mono whitespace-pre-wrap text-slate-2">{d.output}</pre>}
      {d.exitCode !== undefined && <p className="px-2.5 font-mono text-[11px] text-slate">Exit code: {d.exitCode}</p>}
      {d.diff && (
        <pre className="max-h-80 overflow-auto px-2.5 py-1.5 font-mono whitespace-pre">
          {d.diff.split("\n").map((l, i) => (
            <span key={i} className={cn("block", l.startsWith("+") && !l.startsWith("+++") ? "bg-success/10 text-success" : l.startsWith("-") && !l.startsWith("---") ? "bg-danger/10 text-[#ffb3c1]" : l.startsWith("@@") ? "text-violet-300" : "text-slate-2")}>
              {l || " "}
            </span>
          ))}
        </pre>
      )}
      {d.code && <pre className="max-h-80 overflow-auto px-2.5 py-1.5 font-mono whitespace-pre text-slate-2">{d.code}</pre>}
      {d.problems && d.problems.length > 0 && (
        <ul className="space-y-0.5 px-2.5 py-1.5 text-warning">
          {d.problems.map((p, i) => (
            <li key={i} className="break-words">• {p}</li>
          ))}
        </ul>
      )}
      {d.text && <p className="px-2.5 py-1.5 whitespace-pre-wrap text-slate-2">{d.text}</p>}
      {d.truncated && <p className="px-2.5 pb-1.5 text-[11px] text-slate">Shortened. The full file is in Code.</p>}
    </div>
  );
}

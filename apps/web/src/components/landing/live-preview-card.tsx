"use client";

import { useEffect, useRef, useState } from "react";
import { Monitor, RefreshCw, Smartphone, Tablet } from "lucide-react";
import { cn } from "@codaq/ui";

type Tok = [string, string];
/** Pre-tokenized so the demo has syntax highlighting without shipping a highlighter. */
const CODE: Tok[][] = [
  [["text-pink-300", "export default function "], ["text-white", "Pricing"], ["text-slate", "() {"]],
  [["text-slate", "  const "], ["text-white", "[annual, setAnnual]"], ["text-slate", " = "], ["text-sky-300", "useState"], ["text-slate", "(false);"]],
  [["text-slate", "  return ("]],
  [["text-slate", "    <"], ["text-pink-300", "section"], ["text-amber-200", " className"], ["text-slate", "="], ["text-emerald-300", "\"grid gap-6\""], ["text-slate", ">"]],
  [["text-slate", "      <"], ["text-pink-300", "Toggle"], ["text-amber-200", " on"], ["text-slate", "={annual} "], ["text-amber-200", "onChange"], ["text-slate", "={setAnnual} />"]],
  [["text-slate", "      {plans."], ["text-sky-300", "map"], ["text-slate", "((p) => ("]],
  [["text-slate", "        <"], ["text-pink-300", "PlanCard"], ["text-amber-200", " key"], ["text-slate", "={p.id} {...p} />"]],
  [["text-slate", "      ))}"]],
  [["text-slate", "    </"], ["text-pink-300", "section"], ["text-slate", ">"]],
  [["text-slate", "  );"]],
  [["text-slate", "}"]],
];

const VIEWPORTS = [
  { id: "desktop", icon: Monitor, width: "100%" },
  { id: "tablet", icon: Tablet, width: "70%" },
  { id: "mobile", icon: Smartphone, width: "42%" },
] as const;

export function LivePreviewCard() {
  // Start fully rendered (never an empty card for no-JS, crawlers or screenshots);
  // the streaming animation replays from line 0 each time the card scrolls into view.
  const [lines, setLines] = useState(CODE.length);
  const [viewport, setViewport] = useState<(typeof VIEWPORTS)[number]["id"]>("desktop");
  const [inView, setInView] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const io = new IntersectionObserver(
      ([e]) => {
        const visible = Boolean(e?.isIntersecting);
        if (visible) setLines(0); // replay the stream on every entry
        setInView(visible);
      },
      { threshold: 0.3 },
    );
    io.observe(el);
    return () => io.disconnect();
  }, []);

  useEffect(() => {
    if (!inView) return;
    const t = setInterval(() => setLines((n) => (n >= CODE.length + 6 ? 0 : n + 1)), 420);
    return () => clearInterval(t);
  }, [inView]);

  const shown = Math.min(lines, CODE.length);
  const done = shown === CODE.length;

  return (
    <div ref={ref} className="grid h-full gap-3 md:grid-cols-2">
      {/* Editor */}
      <div className="overflow-hidden rounded-xl border border-line-soft bg-obsidian">
        <div className="flex items-center gap-2 border-b border-line-soft px-3 py-2 text-xs text-slate">
          <span className="flex gap-1.5">
            <span className="size-2.5 rounded-full bg-[#ff5f57]" />
            <span className="size-2.5 rounded-full bg-[#febc2e]" />
            <span className="size-2.5 rounded-full bg-[#28c840]" />
          </span>
          <span className="ml-2 rounded-md bg-charcoal px-2 py-0.5 font-mono text-slate-2">Pricing.tsx</span>
          <span className={cn("ml-auto flex items-center gap-1.5", done ? "text-success" : "text-pink")}>
            <span className={cn("size-1.5 rounded-full", done ? "bg-success" : "animate-pulse bg-pink")} />
            {done ? "Done" : "Writing…"}
          </span>
        </div>
        <pre className="min-h-[248px] overflow-hidden p-3 font-mono text-[11.5px] leading-[1.7]">
          {CODE.slice(0, shown).map((line, i) => (
            <div
              key={i}
              className={cn("flex rounded-sm transition-colors duration-700", i === shown - 1 && !done && "bg-pink/10")}
            >
              <span className="mr-3 w-4 shrink-0 text-right text-slate/50 select-none">{i + 1}</span>
              <span>
                {line.map(([cls, txt], j) => (
                  <span key={j} className={cls}>
                    {txt}
                  </span>
                ))}
              </span>
            </div>
          ))}
          {!done && <span className="ml-7 inline-block h-3.5 w-1.5 animate-caret bg-pink align-middle" />}
        </pre>
      </div>

      {/* Preview */}
      <div className="flex flex-col overflow-hidden rounded-xl border border-line-soft bg-obsidian">
        <div className="flex items-center gap-2 border-b border-line-soft px-3 py-2">
          <RefreshCw className={cn("size-3.5 text-slate", !done && "animate-spin")} />
          <span className="flex-1 truncate rounded-md bg-charcoal px-2 py-0.5 font-mono text-[11px] text-slate">
            preview.codaq.com
          </span>
          {VIEWPORTS.map(({ id, icon: Icon }) => (
            <button
              key={id}
              type="button"
              aria-label={`${id} preview`}
              aria-pressed={viewport === id}
              onClick={() => setViewport(id)}
              className={cn("rounded p-1 transition", viewport === id ? "bg-pink/15 text-pink" : "text-slate hover:text-white")}
            >
              <Icon className="size-3.5" />
            </button>
          ))}
        </div>
        <div className="flex flex-1 items-start justify-center bg-[radial-gradient(circle_at_top,rgb(255_19_240/0.08),transparent_60%)] p-4">
          <div
            className="w-full space-y-2 transition-all duration-500"
            style={{ width: VIEWPORTS.find((v) => v.id === viewport)!.width }}
          >
            <div className={cn("mx-auto h-2.5 w-24 rounded bg-white/80 transition-opacity", shown < 4 && "opacity-0")} />
            <div className={cn("mx-auto h-4 w-16 rounded-full bg-pink/80 transition-opacity", shown < 5 && "opacity-0")} />
            <div className={cn("grid gap-2 pt-1", viewport === "mobile" ? "grid-cols-1" : "grid-cols-3")}>
              {[0, 1, 2].map((i) => (
                <div
                  key={i}
                  className={cn(
                    "space-y-1.5 rounded-lg border p-2 transition-all duration-500",
                    i === 1 ? "border-pink/60 bg-pink/10" : "border-line bg-charcoal",
                    shown < 7 + i ? "translate-y-2 opacity-0" : "opacity-100",
                  )}
                >
                  <div className="h-1.5 w-8 rounded bg-white/60" />
                  <div className="h-3 w-10 rounded bg-white/90" />
                  <div className="h-1 w-full rounded bg-white/15" />
                  <div className="h-1 w-4/5 rounded bg-white/15" />
                  <div className={cn("mt-2 h-3 rounded", i === 1 ? "bg-pink" : "bg-white/20")} />
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

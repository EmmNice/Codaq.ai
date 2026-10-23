"use client";

import { useEffect, useRef, useState } from "react";
import { Monitor, RefreshCw, Smartphone, Tablet } from "lucide-react";
import { cn } from "@codaq/ui";

type Token = [className: string, text: string];

/** The code that "streams" in the demo. It is the real source of the coffee site shown beside it. */
const CODE: Token[][] = [
  [["text-pink-300", "export default function "], ["text-white", "Home"], ["text-slate", "() {"]],
  [["text-slate", "  return ("]],
  [["text-slate", "    <"], ["text-pink-300", "main"], ["text-amber-200", " className"], ["text-slate", "="], ["text-emerald-300", '"bg-cream"'], ["text-slate", ">"]],
  [["text-slate", "      <"], ["text-pink-300", "Nav"], ["text-amber-200", " brand"], ["text-slate", "="], ["text-emerald-300", '"Ember & Oak"'], ["text-slate", " />"]],
  [["text-slate", "      <"], ["text-pink-300", "Hero"]],
  [["text-amber-200", "        title"], ["text-slate", "="], ["text-emerald-300", '"Coffee roasted the week you drink it."']],
  [["text-amber-200", "        image"], ["text-slate", "="], ["text-emerald-300", '"/beans.jpg"'], ["text-slate", " />"]],
  [["text-slate", "      <"], ["text-pink-300", "Products"], ["text-amber-200", " items"], ["text-slate", "={coffees} />"]],
  [["text-slate", "      <"], ["text-pink-300", "Subscribe"], ["text-amber-200", " plan"], ["text-slate", "="], ["text-emerald-300", '"monthly"'], ["text-slate", " />"]],
  [["text-slate", "    </"], ["text-pink-300", "main"], ["text-slate", ">"]],
  [["text-slate", "  );"]],
  [["text-slate", "}"]],
];

const VIEWPORTS = {
  desktop: { icon: Monitor, width: "100%" },
  tablet: { icon: Tablet, width: "72%" },
  mobile: { icon: Smartphone, width: "44%" },
} as const;

/** How much of the site is visible after N lines of code (it renders top to bottom). */
const REVEAL_AT = [0, 0, 8, 18, 30, 52, 62, 78, 90, 100, 100, 100];

export function LivePreviewCard() {
  const [lines, setLines] = useState(CODE.length);
  const [viewport, setViewport] = useState<keyof typeof VIEWPORTS>("desktop");
  const [inView, setInView] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const io = new IntersectionObserver(
      ([entry]) => {
        const visible = Boolean(entry?.isIntersecting);
        if (visible) setLines(0);
        setInView(visible);
      },
      { threshold: 0.35 },
    );
    io.observe(el);
    return () => io.disconnect();
  }, []);

  useEffect(() => {
    if (!inView) return;
    const t = setInterval(() => setLines((n) => (n >= CODE.length + 8 ? 0 : n + 1)), 450);
    return () => clearInterval(t);
  }, [inView]);

  const shown = Math.min(lines, CODE.length);
  const done = shown === CODE.length;
  const reveal = REVEAL_AT[Math.max(0, shown - 1)] ?? 100;

  return (
    <div ref={ref} className="grid gap-3 lg:grid-cols-[0.9fr_1.1fr]">
      <div className="overflow-hidden rounded-xl border border-white/10 bg-[#0b0b0e]">
        <div className="flex items-center gap-2 border-b border-white/10 px-3 py-2 text-xs text-slate">
          <span className="flex gap-1.5">
            <span className="size-2.5 rounded-full bg-[#ff5f57]" />
            <span className="size-2.5 rounded-full bg-[#febc2e]" />
            <span className="size-2.5 rounded-full bg-[#28c840]" />
          </span>
          <span className="ml-2 font-mono text-slate-2">src/App.jsx</span>
          <span className={cn("ml-auto", done ? "text-success" : "text-pink")}>{done ? "Saved" : "Writing…"}</span>
        </div>
        <pre className="min-h-[300px] overflow-hidden p-4 font-mono text-[11px] leading-[1.75] sm:text-[12px]">
          {CODE.slice(0, shown).map((line, i) => (
            <div key={i} className={cn("flex rounded-sm", i === shown - 1 && !done && "bg-pink/10")}>
              <span className="mr-4 w-4 shrink-0 text-right text-slate/40 select-none">{i + 1}</span>
              <span className="break-all whitespace-pre-wrap sm:break-normal sm:whitespace-pre">
                {line.map(([cls, text], j) => (
                  <span key={j} className={cls}>
                    {text}
                  </span>
                ))}
              </span>
            </div>
          ))}
          {!done && <span className="ml-8 inline-block h-3.5 w-1.5 animate-caret bg-pink align-middle" />}
        </pre>
      </div>

      <div className="flex flex-col overflow-hidden rounded-xl border border-white/10 bg-[#0b0b0e]">
        <div className="flex items-center gap-2 border-b border-white/10 px-3 py-2">
          <RefreshCw className={cn("size-3.5 text-slate", !done && "animate-spin")} />
          <span className="flex-1 truncate rounded-md bg-white/[0.06] px-2.5 py-1 font-mono text-[11px] text-slate">ember-and-oak.codaq.com</span>
          {(Object.keys(VIEWPORTS) as (keyof typeof VIEWPORTS)[]).map((v) => {
            const Icon = VIEWPORTS[v].icon;
            return (
              <button
                key={v}
                type="button"
                aria-label={`${v} preview`}
                aria-pressed={viewport === v}
                onClick={() => setViewport(v)}
                className={cn("rounded p-1 transition", viewport === v ? "bg-white/10 text-white" : "text-slate hover:text-white")}
              >
                <Icon className="size-3.5" />
              </button>
            );
          })}
        </div>
        <div className="flex flex-1 justify-center bg-[#16161d] p-3">
          <div
            className="relative aspect-[4/3] overflow-hidden rounded-md bg-[#f6efe6] shadow-xl transition-[width] duration-500"
            style={{ width: VIEWPORTS[viewport].width }}
          >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src="/images/templates/coffee-landing.jpg"
              alt="Ember & Oak coffee website built with Codaq"
              className="absolute inset-0 size-full object-cover object-top"
              style={{ clipPath: `inset(0 0 ${100 - reveal}% 0)`, transition: "clip-path 450ms ease" }}
            />
          </div>
        </div>
      </div>
    </div>
  );
}

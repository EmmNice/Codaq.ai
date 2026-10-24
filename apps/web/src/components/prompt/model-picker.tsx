"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Check, ChevronDown, Lock, Sparkles } from "lucide-react";
import Link from "next/link";
import { PLANS, SELECTABLE_MODELS, type PlanId } from "@codaq/core";
import { cn } from "@codaq/ui";

export type ModelChoice = "auto" | (typeof SELECTABLE_MODELS)[number]["id"];

const AUTO_OPTION = { id: "auto" as ModelChoice, label: "Auto", hint: "Codaq picks the best model per task" };
const ALL_OPTIONS: { id: ModelChoice; label: string; hint: string }[] = [
  AUTO_OPTION,
  ...SELECTABLE_MODELS.map((m) => ({ id: m.id as ModelChoice, label: m.label, hint: m.description })),
];
/** Signed out (no /me yet): only models AWS has enabled; newer ones appear once the server lists them. */
const DEFAULT_IDS = new Set<string>(SELECTABLE_MODELS.filter((m) => m.access !== "pending").map((m) => m.id));

export function ModelPicker({
  value,
  onChange,
  align = "left",
  direction = "down",
  access,
}: {
  value: ModelChoice;
  onChange: (v: ModelChoice) => void;
  align?: "left" | "right";
  direction?: "up" | "down";
  /** What the account's plan includes (from /me). Locked models show the plan they need. */
  access?: { id: string; available: boolean; minPlan: string }[];
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const menu = useRef<HTMLUListElement>(null);
  // Horizontal nudge so the menu never runs off a narrow screen (the trigger can sit anywhere).
  const [shift, setShift] = useState(0);
  // The server's list is the truth: it leaves out models staff switched off and models AWS
  // hasn't enabled yet. Anything not on it is never offered.
  const OPTIONS = ALL_OPTIONS.filter((o) => o.id === "auto" || (access ? access.some((m) => m.id === o.id) : DEFAULT_IDS.has(o.id)));
  const lockFor = (id: string) => {
    const a = access?.find((m) => m.id === id);
    return a && !a.available ? a.minPlan : null;
  };
  // A saved choice the plan no longer includes (or that is no longer offered) falls back to Auto.
  const current = (!lockFor(value) && OPTIONS.find((o) => o.id === value)) || AUTO_OPTION;

  useLayoutEffect(() => {
    if (!open || !menu.current) return;
    const gap = 12;
    const box = menu.current.getBoundingClientRect();
    const left = box.left - shift;
    const right = left + box.width;
    const next = left < gap ? gap - left : right > window.innerWidth - gap ? window.innerWidth - gap - right : 0;
    // Measured after layout; one extra render at most.
    if (next !== shift) setShift(next);
  }, [open, shift]);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", esc);
    };
  }, [open]);

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="listbox"
        aria-expanded={open}
        className="inline-flex items-center gap-1.5 rounded-full border border-line bg-obsidian/60 px-3 py-1.5 text-xs font-medium text-white transition hover:border-pink/60"
      >
        <span className="relative flex size-2">
          <span className="absolute inline-flex size-full animate-ping rounded-full bg-pink opacity-60" />
          <span className="relative inline-flex size-2 rounded-full bg-pink" />
        </span>
        {current.label}
        <ChevronDown className={cn("size-3.5 text-slate transition", open && "rotate-180")} />
      </button>

      {open && (
        <ul
          ref={menu}
          role="listbox"
          aria-label="AI model"
          style={{ transform: shift ? `translateX(${shift}px)` : undefined }}
          className={cn(
            "absolute z-30 max-h-[min(28rem,70vh)] w-[min(20rem,calc(100vw-1.5rem))] overflow-y-auto overscroll-contain rounded-xl border border-line bg-charcoal p-1 shadow-2xl shadow-black/60",
            align === "right" ? "right-0" : "left-0",
            direction === "up" ? "bottom-full mb-2" : "top-full mt-2",
          )}
        >
          {OPTIONS.map((o) => {
            const lock = lockFor(o.id);
            return (
            <li key={o.id}>
              <button
                type="button"
                role="option"
                aria-selected={o.id === current.id}
                aria-disabled={Boolean(lock)}
                onClick={() => {
                  if (lock) return;
                  onChange(o.id);
                  setOpen(false);
                }}
                className={cn(
                  "flex w-full items-start gap-2.5 rounded-lg px-2.5 py-2 text-left transition",
                  lock ? "cursor-not-allowed opacity-60" : "hover:bg-white/5",
                  o.id === current.id && "bg-pink/10",
                )}
              >
                {o.id === "auto" ? (
                  <Sparkles className="mt-0.5 size-4 shrink-0 text-pink" />
                ) : (
                  <span className="mt-1.5 size-2 shrink-0 rounded-full bg-slate/60" />
                )}
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium text-white">{o.label}</span>
                  <span className="line-clamp-2 block text-xs leading-snug text-slate">{o.hint}</span>
                </span>
                {lock ? (
                  <span className="mt-0.5 inline-flex shrink-0 items-center gap-1 rounded-full bg-pink/15 px-2 py-0.5 text-[10px] font-semibold text-pink">
                    <Lock className="size-3" /> {PLANS[lock as PlanId]?.shortName ?? lock}
                  </span>
                ) : (
                  o.id === current.id && <Check className="mt-0.5 size-4 shrink-0 text-pink" />
                )}
              </button>
            </li>
            );
          })}
          {access?.some((m) => !m.available) && (
            <li className="border-t border-line-soft px-3 pt-2 pb-1.5 text-xs text-slate">
              <Link href="/billing" className="text-pink hover:underline" onClick={() => setOpen(false)}>
                Upgrade
              </Link>{" "}
              to use locked models.
            </li>
          )}
        </ul>
      )}
    </div>
  );
}

"use client";

import { useEffect, useRef, useState } from "react";
import { Check, ChevronDown, Sparkles } from "lucide-react";
import { SELECTABLE_MODELS } from "@codaq/core";
import { cn } from "@codaq/ui";

export type ModelChoice = "auto" | (typeof SELECTABLE_MODELS)[number]["id"];

const OPTIONS: { id: ModelChoice; label: string; hint: string }[] = [
  { id: "auto", label: "Auto", hint: "Codaq picks the best model per task" },
  ...SELECTABLE_MODELS.map((m) => ({ id: m.id as ModelChoice, label: m.label, hint: m.description })),
];

export function ModelPicker({
  value,
  onChange,
  align = "left",
  direction = "down",
}: {
  value: ModelChoice;
  onChange: (v: ModelChoice) => void;
  align?: "left" | "right";
  direction?: "up" | "down";
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const current = OPTIONS.find((o) => o.id === value) ?? OPTIONS[0]!;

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
          role="listbox"
          aria-label="AI model"
          className={cn(
            "absolute z-30 w-72 overflow-hidden rounded-xl border border-line bg-charcoal p-1 shadow-2xl shadow-black/60",
            align === "right" ? "right-0" : "left-0",
            direction === "up" ? "bottom-full mb-2" : "top-full mt-2",
          )}
        >
          {OPTIONS.map((o) => (
            <li key={o.id}>
              <button
                type="button"
                role="option"
                aria-selected={o.id === value}
                onClick={() => {
                  onChange(o.id);
                  setOpen(false);
                }}
                className={cn(
                  "flex w-full items-start gap-2.5 rounded-lg px-3 py-2 text-left transition hover:bg-white/5",
                  o.id === value && "bg-pink/10",
                )}
              >
                {o.id === "auto" ? (
                  <Sparkles className="mt-0.5 size-4 text-pink" />
                ) : (
                  <span className="mt-1.5 size-2 rounded-full bg-slate/60" />
                )}
                <span className="flex-1">
                  <span className="block text-sm font-medium text-white">{o.label}</span>
                  <span className="block text-xs text-slate">{o.hint}</span>
                </span>
                {o.id === value && <Check className="mt-0.5 size-4 text-pink" />}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

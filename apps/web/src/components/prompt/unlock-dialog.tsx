"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Gauge, LayoutGrid, ListChecks, X } from "lucide-react";
import { formatUsd, PLANS, type PlanId } from "@codaq/core";
import { cn } from "@codaq/ui";

type Tab = "models" | "usage" | "features";

/** Small brand mark per model family (no supplier names, just the model's own family). */
function ModelMark({ name }: { name: string }) {
  const family = /^claude/i.test(name) ? "claude" : /^gpt/i.test(name) ? "gpt" : /^llama/i.test(name) ? "llama" : "other";
  const style = { claude: "bg-[#d97757]/15 text-[#d97757]", gpt: "bg-white/10 text-white", llama: "bg-sky-400/15 text-sky-300", other: "bg-pink/15 text-pink" }[family];
  const letter = { claude: "A", gpt: "◎", llama: "L", other: name.slice(0, 1) }[family];
  return <span className={cn("flex size-6 shrink-0 items-center justify-center rounded-md text-[12px] font-bold", style)}>{letter}</span>;
}

/**
 * "Unlock Codaq's full potential": opens when someone taps a mode their plan doesn't include.
 * Shows the models that mode builds with, the extra usage and the plan's features, then upgrade.
 */
export function UnlockDialog({ mode, plan, currentPlan, models, onClose }: { mode: string; plan: PlanId; currentPlan?: PlanId; models: string[]; onClose: () => void }) {
  const [tab, setTab] = useState<Tab>("models");
  const p = PLANS[plan];
  useEffect(() => {
    const esc = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    document.addEventListener("keydown", esc);
    return () => document.removeEventListener("keydown", esc);
  }, [onClose]);
  const tabs: { id: Tab; label: string; icon: typeof Gauge }[] = [
    { id: "models", label: "High power models", icon: LayoutGrid },
    { id: "usage", label: "More usage", icon: Gauge },
    { id: "features", label: "Everything in " + p.name, icon: ListChecks },
  ];
  return (
    <div className="fixed inset-0 z-[60] flex items-end justify-center sm:items-center" role="dialog" aria-modal="true" aria-label={`Unlock ${mode}`}>
      <div className="absolute inset-0 bg-black/60" onClick={onClose} />
      <div className="relative w-full max-w-md rounded-t-3xl border border-line bg-charcoal p-6 shadow-2xl sm:rounded-3xl">
        <button type="button" onClick={onClose} className="absolute top-4 right-4 rounded-full p-1.5 text-slate hover:bg-white/5 hover:text-white" aria-label="Close">
          <X className="size-5" />
        </button>
        <h2 className="pr-8 text-2xl font-semibold text-white">Unlock Codaq&apos;s full potential</h2>

        <div role="tablist" className="no-scrollbar -mx-1 mt-5 flex gap-1 overflow-x-auto px-1">
          {tabs.map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={tab === id}
              onClick={() => setTab(id)}
              className={cn("flex shrink-0 items-center gap-2 rounded-xl px-3 py-2 text-sm whitespace-nowrap transition", tab === id ? "bg-white/[0.07] text-white" : "text-slate-2 hover:text-white")}
            >
              <Icon className="size-4" /> {label}
            </button>
          ))}
        </div>

        <div className="mt-3 min-h-[11rem] rounded-2xl border border-line-soft bg-obsidian p-3">
          {tab === "models" && (
            <ul className="space-y-1">
              {models.length ? (
                models.map((m, i) => (
                  <li key={m} className={cn("flex items-center gap-3 rounded-xl px-3 py-2.5 text-[15px] text-white", i === 0 && "bg-pink/10")}>
                    <ModelMark name={m} /> {m}
                  </li>
                ))
              ) : (
                <li className="px-3 py-2.5 text-sm text-slate">Codaq&apos;s strongest models for this mode.</li>
              )}
            </ul>
          )}
          {tab === "usage" && (
            <ul className="space-y-2 px-2 py-1.5 text-sm text-slate-2">
              <li>
                <span className="font-semibold text-white">{formatUsd(p.creditsMicro)}</span> of AI credit every month
              </li>
              <li>{mode} for the tasks that need it, Auto for everything else</li>
              <li>Buy extra credit any time; what you buy never expires</li>
            </ul>
          )}
          {tab === "features" && (
            <ul className="space-y-1.5 px-2 py-1.5 text-sm text-slate-2">
              {p.features.slice(0, 6).map((f) => (
                <li key={f}>{f}</li>
              ))}
            </ul>
          )}
        </div>

        <p className="mt-4 text-sm leading-relaxed text-slate">
          Upgrade to {p.name} to use {mode} and more powerful models. Choose a mode per task.
        </p>
        <Link href={`/billing?plan=${plan}`} onClick={onClose} className="btn-primary mt-5 w-full py-3 text-base">
          Upgrade to {p.name}
        </Link>
        <button type="button" onClick={onClose} className="mt-2 w-full py-2 text-sm text-slate-2 hover:text-white">
          Stay on {currentPlan ? PLANS[currentPlan].name : "your plan"}
        </button>
      </div>
    </div>
  );
}

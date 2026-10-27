"use client";

import type { PlanModelInfo } from "@codaq/core";
import { cn } from "@codaq/ui";
import { ModelLogo } from "@/components/prompt/model-logo";

/** The AI models a plan includes (live from the server), with each maker's logo. */
export function PlanModelList({ models, className }: { models: PlanModelInfo[] | undefined; className?: string }) {
  if (!models?.length) return null;
  return (
    <div className={cn("rounded-xl border border-line-soft bg-obsidian/60 p-3", className)}>
      <p className="text-xs font-semibold tracking-wide text-slate uppercase">AI models</p>
      <ul className="mt-2 flex flex-wrap gap-1.5" aria-label="AI models in this plan">
        {models.map((m) => (
          <li key={m.id} className="flex items-center gap-1.5 rounded-lg bg-white/[0.04] py-1 pr-2 pl-1 text-xs text-slate-2">
            <ModelLogo name={m.label} className="size-5" /> {m.label}
          </li>
        ))}
      </ul>
    </div>
  );
}

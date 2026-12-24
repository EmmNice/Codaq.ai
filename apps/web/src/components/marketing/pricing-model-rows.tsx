"use client";

import { Check, Minus } from "lucide-react";
import type { PlanId } from "@codaq/core";
import { usePlanModels } from "@/lib/plan-models";

/**
 * The "AI models" rows of the pricing table. The page is built ahead of time, so it starts with
 * the built-in list (`fallback`) and switches to what each plan includes right now as soon as the
 * server answers: a model AWS enables, or one staff add to a plan, appears without a new release.
 */
export function PricingModelRows({ shown, fallback }: { shown: PlanId[]; fallback: { id: string; label: string; plans: PlanId[] }[] }) {
  const live = usePlanModels();
  const rows = live
    ? (() => {
        const byId = new Map<string, { id: string; label: string; plans: PlanId[] }>();
        for (const p of shown) for (const m of live[p] ?? []) (byId.get(m.id) ?? byId.set(m.id, { id: m.id, label: m.label, plans: [] }).get(m.id)!).plans.push(p);
        // Models on the cheapest plans first, like the built-in list.
        return [...byId.values()].sort((a, b) => shown.indexOf(a.plans[0]!) - shown.indexOf(b.plans[0]!));
      })()
    : fallback;
  return (
    <>
      {rows.map((m) => (
        <tr key={m.id}>
          <td className="px-4 py-3 text-white">{m.label}</td>
          {shown.map((p) => (
            <td key={p} className="px-4 py-3 text-center text-slate-2">
              {m.plans.includes(p) ? <Check className="mx-auto size-4 text-pink" aria-label="Included" /> : <Minus className="mx-auto size-4 text-slate/60" aria-label="Not included" />}
            </td>
          ))}
        </tr>
      ))}
    </>
  );
}

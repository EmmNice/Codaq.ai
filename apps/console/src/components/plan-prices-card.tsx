"use client";

import { defaultPlanPrices, MAX_PLAN_USD, MIN_PLAN_USD, PAID_PLANS, PLANS, type PlanPrices } from "@codaq/core";
import { Card, inputClass } from "@/components/ui";
import { cn } from "@codaq/ui";

/** Monthly price and AI credit of each paid plan. Saved with the rest of Settings. */
export function PlanPricesCard({ value, onChange }: { value: PlanPrices | null; onChange: (v: PlanPrices) => void }) {
  const prices = value ?? defaultPlanPrices();
  return (
    <Card title="Plan prices">
      <div className="space-y-3 p-4">
        <div className="grid grid-cols-[1fr_8rem_8rem] items-center gap-2">
          <span className="text-xs font-medium text-slate-2">Plan</span>
          <span className="text-xs font-medium text-slate-2">Price a month ($)</span>
          <span className="text-xs font-medium text-slate-2">AI credit a month ($)</span>
          {PAID_PLANS.map((id) => (
            <div key={id} className="contents">
              <span className="text-sm text-white">{PLANS[id].name}</span>
              {(["priceUsd", "creditUsd"] as const).map((field) => (
                <input
                  key={field}
                  type="number"
                  min={MIN_PLAN_USD}
                  max={MAX_PLAN_USD}
                  step={1}
                  aria-label={`${PLANS[id].name} ${field === "priceUsd" ? "price" : "AI credit"}`}
                  value={Number.isNaN(prices[id][field]) ? "" : prices[id][field]}
                  onChange={(e) => onChange({ ...prices, [id]: { ...prices[id], [field]: e.target.value === "" ? Number.NaN : Number(e.target.value) } })}
                  className={cn(inputClass, "font-mono")}
                />
              ))}
            </div>
          ))}
        </div>
        {PAID_PLANS.some((id) => prices[id].creditUsd > prices[id].priceUsd) && <p className="text-[11px] text-warning">A plan gives more AI credit than it costs.</p>}
        <p className="text-[11px] text-slate">
          New subscribers and plan switches get these. People already subscribed keep their price and credit. Yearly is 12 months with the usual discount. Screens update within about 5 minutes.
        </p>
      </div>
    </Card>
  );
}

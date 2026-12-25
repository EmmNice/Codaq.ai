"use client";

import Link from "next/link";
import { toUsd, yearlyPriceMicro, type PlanId } from "@codaq/core";
import { cn } from "@codaq/ui";
import { usePlans } from "@/lib/plan-models";

const usd = (micro: number) => `$${toUsd(micro).toLocaleString("en-US", { maximumFractionDigits: 2 })}`;

export function PricingCards({ shown }: { shown: PlanId[] }) {
  const plans = usePlans();
  return (
    <div className="grid gap-5 md:grid-cols-2 xl:grid-cols-4">
      {shown.map((id) => {
        const plan = plans[id];
        return (
          <div key={id} className={cn("card flex flex-col p-6", plan.highlighted && "border-pink")}>
            <p className="text-lg font-semibold text-white">{plan.name}</p>
            <p className="mt-1 text-sm text-slate">{plan.tagline}</p>
            <p className="mt-5 text-4xl font-bold text-white">
              {usd(plan.priceMicro)}
              {plan.recurring && <span className="text-sm font-normal text-slate">/month</span>}
            </p>
            <p className="mt-1 text-xs text-slate">{plan.recurring ? `or ${usd(yearlyPriceMicro(plan.priceMicro))} a year` : "No card needed"}</p>
            <Link href={id === "FREE" ? "/signup" : `/signup?plan=${id}`} className={cn("mt-6", plan.highlighted ? "btn-primary" : "btn-outline")}>
              {id === "FREE" ? "Start free" : `Get ${plan.name}`}
            </Link>
          </div>
        );
      })}
    </div>
  );
}

/** A paid plan's monthly credit, e.g. "$20 every month". */
export function PlanCredit({ plan }: { plan: PlanId }) {
  return <>{usd(usePlans()[plan].creditsMicro)} every month</>;
}

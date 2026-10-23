"use client";

import Link from "next/link";
import { useId, useState } from "react";
import { Check, Sparkles } from "lucide-react";
import { ENTERPRISE_FEATURES, ENTERPRISE_RANGE, PLANS, toUsd, type Plan } from "@codaq/core";
import { cn } from "@codaq/ui";

const money = (micro: number) =>
  `$${toUsd(micro).toLocaleString("en-US", { maximumFractionDigits: 0 })}`;

function PlanCard({ plan, cta, href }: { plan: Plan; cta: string; href: string }) {
  return (
    <div
      className={cn(
        "card relative flex flex-col p-7",
        plan.highlighted
          ? "border-pink/70 bg-gradient-to-b from-pink/10 to-charcoal shadow-[0_0_0_1px_rgb(255_19_240/0.35),0_0_70px_-18px_rgb(255_19_240/0.7)]"
          : "card-hover",
      )}
    >
      {plan.highlighted && (
        <span className="absolute -top-3 left-7 inline-flex items-center gap-1 rounded-full bg-pink px-3 py-1 text-xs font-semibold text-white shadow-glow">
          <Sparkles className="size-3" /> Most popular
        </span>
      )}
      <h3 className="text-lg font-semibold text-white">{plan.name}</h3>
      <p className="mt-1 text-sm text-slate">{plan.tagline}</p>
      <p className="mt-6 flex items-baseline gap-1">
        <span className="text-5xl font-bold tracking-tight text-white">{money(plan.priceMicro)}</span>
        <span className="text-sm text-slate">{plan.recurring ? "/month" : ""}</span>
      </p>
      <p className="mt-2 text-sm text-pink-300">
        {plan.recurring ? `${money(plan.creditsMicro)} AI credits / month` : `${money(plan.creditsMicro)} one-time AI credit`}
      </p>
      <Link href={href} className={cn("mt-7 w-full", plan.highlighted ? "btn-primary" : "btn-outline")}>
        {cta}
      </Link>
      <ul className="mt-7 space-y-3 text-sm">
        {plan.features.map((f) => (
          <li key={f} className="flex gap-2.5 text-slate-2">
            <Check className="mt-0.5 size-4 shrink-0 text-pink" />
            {f}
          </li>
        ))}
      </ul>
    </div>
  );
}

function EnterpriseCard() {
  const { minMicro, maxMicro, stepMicro } = ENTERPRISE_RANGE;
  const [price, setPrice] = useState(500_000_000);
  const id = useId();
  const pct = ((price - minMicro) / (maxMicro - minMicro)) * 100;

  return (
    <div className="card card-hover relative flex flex-col p-7">
      <h3 className="text-lg font-semibold text-white">Enterprise</h3>
      <p className="mt-1 text-sm text-slate">For agencies and organizations at scale.</p>
      <p className="mt-6 flex items-baseline gap-1">
        <span className="text-5xl font-bold tracking-tight text-white tabular-nums">{money(price)}</span>
        <span className="text-sm text-slate">/month</span>
      </p>
      <p className="mt-2 text-sm text-pink-300 tabular-nums">{money(price)} AI credits / month</p>

      <div className="mt-6">
        <label htmlFor={id} className="sr-only">
          Monthly credits
        </label>
        <input
          id={id}
          type="range"
          min={minMicro}
          max={maxMicro}
          step={stepMicro}
          value={price}
          onChange={(e) => setPrice(Number(e.target.value))}
          aria-valuetext={`${money(price)} per month`}
          className="h-2 w-full cursor-pointer appearance-none rounded-full bg-line accent-pink [&::-moz-range-thumb]:size-5 [&::-moz-range-thumb]:rounded-full [&::-moz-range-thumb]:border-0 [&::-moz-range-thumb]:bg-pink [&::-webkit-slider-thumb]:size-5 [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-pink [&::-webkit-slider-thumb]:shadow-[0_0_14px_rgb(255_19_240/0.9)]"
          style={{
            background: `linear-gradient(to right, #FF13F0 0%, #FF13F0 ${pct}%, #2A2A36 ${pct}%, #2A2A36 100%)`,
          }}
        />
        <div className="mt-2 flex justify-between text-xs text-slate">
          <span>{money(minMicro)}</span>
          <span>{money(maxMicro)}</span>
        </div>
      </div>

      <Link href={`/signup?plan=ENTERPRISE&price=${toUsd(price)}`} className="btn-outline mt-6 w-full">
        Get Enterprise
      </Link>
      <ul className="mt-7 space-y-3 text-sm">
        {ENTERPRISE_FEATURES.map((f) => (
          <li key={f} className="flex gap-2.5 text-slate-2">
            <Check className="mt-0.5 size-4 shrink-0 text-pink" />
            {f}
          </li>
        ))}
      </ul>
    </div>
  );
}

export function Pricing() {
  return (
    <section id="pricing" className="relative scroll-mt-20 py-24 sm:py-32">
      <div className="mx-auto max-w-7xl px-5 lg:px-8">
        <div data-reveal className="mx-auto max-w-2xl text-center">
          <p className="eyebrow">Pricing</p>
          <h2 className="mt-4 text-4xl font-bold tracking-tight text-white sm:text-5xl">
            Simple plans. Credits you can see.
          </h2>
          <p className="mt-5 text-lg text-slate">
            Every plan includes every model. Your subscription becomes AI credits, and the live counter in the editor
            shows exactly what each generation costs.
          </p>
        </div>

        <div data-reveal className="mt-16 grid gap-5 md:grid-cols-2 xl:grid-cols-4">
          <PlanCard plan={PLANS.FREE} cta="Start free" href="/signup" />
          <PlanCard plan={PLANS.PRO} cta="Get Pro" href="/signup?plan=PRO" />
          <PlanCard plan={PLANS.SCALE} cta="Get Scale" href="/signup?plan=SCALE" />
          <EnterpriseCard />
        </div>

        <p className="mt-8 text-center text-xs text-slate">
          Prices in USD. Paid credits renew each billing month and unused monthly credits do not roll over. Cancel any
          time.
        </p>
      </div>
    </section>
  );
}

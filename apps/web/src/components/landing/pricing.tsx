import Link from "next/link";
import { Check } from "lucide-react";
import { DEFAULT_MARKUP_X, DEFAULT_PAYG_MARKUP_X, PAYG_TOPUP, PLANS, toUsd, type Plan } from "@codaq/core";
import { cn } from "@codaq/ui";

const money = (micro: number) =>
  `$${toUsd(micro).toLocaleString("en-US", { maximumFractionDigits: 0 })}`;

function PlanCard({ plan, cta, href }: { plan: Plan; cta: string; href: string }) {
  return (
    <div
      className={cn(
        "card relative flex flex-col p-7",
        plan.highlighted
          ? "border-pink bg-charcoal"
          : "card-hover",
      )}
    >
      {plan.highlighted && (
        <span className="absolute -top-3 left-7 inline-flex items-center gap-1 rounded-full bg-pink px-3 py-1 text-xs font-semibold text-white">
          Most popular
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

export function Pricing() {
  return (
    <section id="pricing" className="relative scroll-mt-20 py-24 sm:py-32">
      <div className="mx-auto max-w-7xl px-5 lg:px-8">
        <div data-reveal className="mx-auto max-w-2xl text-center">
          <p className="eyebrow">Pricing</p>
          <h2 className="mt-4 text-4xl font-medium tracking-tight text-white sm:text-5xl">Plans and pricing</h2>
          <p className="mt-5 text-lg text-slate">
            Your monthly fee becomes AI credit, and the editor shows what each change costs. Higher plans unlock stronger models,
            more workspaces and collaborators.
          </p>
        </div>

        <div data-reveal className="mt-16 grid gap-5 md:grid-cols-2 xl:grid-cols-4">
          <PlanCard plan={PLANS.FREE} cta="Start free" href="/signup" />
          <PlanCard plan={PLANS.PRO} cta="Get Pro" href="/signup?plan=PRO" />
          <PlanCard plan={PLANS.SCALE} cta="Get Scale" href="/signup?plan=SCALE" />
          <PlanCard plan={PLANS.TEAM} cta="Get Team" href="/signup?plan=TEAM" />
        </div>

        <div data-reveal className="card mt-5 flex flex-col gap-4 p-7 md:flex-row md:items-center md:justify-between">
          <div className="max-w-2xl">
            <h3 className="text-lg font-semibold text-white">{PLANS.PAYG.name}</h3>
            <p className="mt-1 text-sm text-slate">
              No subscription. Buy credit from ${PAYG_TOPUP.minUsd} when you need it; it never expires. You get the agent and the
              Pro models, and the same work costs about {Math.round((DEFAULT_PAYG_MARKUP_X / DEFAULT_MARKUP_X - 1) * 100)}% more
              than on a monthly plan.
            </p>
          </div>
          <Link href="/signup?plan=PAYG" className="btn-outline shrink-0">
            Pay as you go
          </Link>
        </div>

        <p className="mt-8 text-center text-xs text-slate">
          Prices in USD. Monthly plan credit renews each billing period and unused plan credit doesn&apos;t roll over.
          Plans renew until you cancel them, and you can cancel any time from Plans &amp; credits.
        </p>
      </div>
    </section>
  );
}

import type { Metadata } from "next";
import Link from "next/link";
import { Check, Minus } from "lucide-react";
import { defaultPlanModels, FREE_SIGNUP_CREDIT, MODELS, PAID_PLANS, PLAN_LIMITS, PLANS, RUNNER_LIMITS, toUsd, YEARLY_DISCOUNT, yearlyPriceMicro, type PlanId } from "@codaq/core";
import { cn } from "@codaq/ui";
import { MarketingPage } from "@/components/marketing/page-shell";
import { PricingModelRows } from "@/components/marketing/pricing-model-rows";

export const metadata: Metadata = { title: "Pricing", description: "Start free with $5 of AI credit. Paid plans include monthly AI credit, the building agent, stronger models and team features." };

const SHOWN: PlanId[] = ["FREE", ...PAID_PLANS];
const usd = (micro: number) => `$${toUsd(micro).toLocaleString("en-US", { maximumFractionDigits: 0 })}`;
const models = defaultPlanModels();
const MODEL_ROWS = Object.values(MODELS)
  .filter((m) => m.selectable && m.access !== "pending")
  .map((m) => ({ id: m.id, label: m.label, plans: SHOWN.filter((p) => models[p].includes(m.id)) }));
const HUMAN: Record<PlanId, string> = { FREE: "Help assistant", PAYG: "Billing questions", PRO: "Billing questions", SCALE: "Everything", TEAM: "Everything" };

type Cell = string | number | boolean;
const ROWS: { group: string; rows: [string, (p: PlanId) => Cell][] }[] = [
  {
    group: "Credit",
    rows: [
      ["AI credit", (p) => (p === "FREE" ? `${usd(FREE_SIGNUP_CREDIT)} once` : `${usd(PLANS[p].creditsMicro)} every month`)],
      ["Top up when you run out", (p) => p !== "FREE"],
    ],
  },
  {
    group: "Building",
    rows: [
      ["AI chat to plan your app", () => true],
      ["The Codaq agent builds, runs and fixes your app", (p) => PLAN_LIMITS[p].agent],
      ["Tasks running at once", (p) => PLAN_LIMITS[p].parallelTasks],
      ["Boost agent for bigger builds", (p) => PLAN_LIMITS[p].boost],
      ["Console running time per day", (p) => `${RUNNER_LIMITS.dailyMinutes[p]} min`],
      ["Projects", (p) => (p === "FREE" ? 10 : 200)],
    ],
  },
  // Rendered by PricingModelRows (live from the server, this list until it answers).
  { group: "AI models", rows: [] },
  {
    group: "Publishing",
    rows: [
      ["Publish to a public HTTPS address", () => true],
      ["Published apps", (p) => (p === "FREE" ? 3 : "Unlimited")],
      ["Remove the \"Made with Codaq\" badge", (p) => PLAN_LIMITS[p].removeBadge],
      ["Deploy to Vercel, Netlify and Railway", () => true],
      ["Managed databases", (p) => ({ FREE: 1, PAYG: 10, PRO: 10, SCALE: 25, TEAM: 50 })[p]],
    ],
  },
  {
    group: "Teams",
    rows: [
      ["Extra workspaces", (p) => PLAN_LIMITS[p].extraWorkspaces || false],
      ["Collaborators per workspace", (p) => PLAN_LIMITS[p].membersPerWorkspace || false],
    ],
  },
  { group: "Support", rows: [["Help from a person", (p) => HUMAN[p]]] },
];

const FAQ = [
  ["What is AI credit?", "Your plan's monthly fee becomes the same amount of AI credit. Each request uses credit for the work it does, depending on the model and the size of the task, and the editor shows the cost as it happens."],
  ["What happens if I run out of credit?", "On a paid plan you can top up from Plans & credits at any time, or move to a bigger plan. Credit you top up with never expires."],
  ["Does unused credit roll over?", "Plan credit is renewed each billing period and doesn't roll over. Top-up credit is kept until you use it."],
  ["Can I switch plans?", "Yes. A new plan starts straight away with a fresh billing period, and this period's unused credit comes with you."],
  ["How do I cancel?", "Choose Cancel renewal on Plans & credits. Your plan stays active until the end of the period you've paid for. We never cancel a plan for you."],
  ["Is there a discount for paying yearly?", `Yes, yearly billing is ${Math.round(YEARLY_DISCOUNT * 100)}% off and includes twelve months of credit at once.`],
  ["Do you offer refunds?", "Our team reviews refund requests individually. See the Billing, Subscription and Refund Policy."],
] as const;

function Value({ v }: { v: Cell }) {
  if (v === true) return <Check className="mx-auto size-4 text-pink" aria-label="Included" />;
  if (v === false) return <Minus className="mx-auto size-4 text-slate/60" aria-label="Not included" />;
  return <span>{v}</span>;
}

export default function PricingPage() {
  return (
    <MarketingPage eyebrow="Pricing" title="Pay for what you build" intro="Start free with no card. Every paid plan turns its monthly fee into AI credit, so you pay for the work Codaq does, and the editor shows the cost of every change.">
      <section className="mx-auto mt-14 max-w-6xl px-5">
        <div className="grid gap-5 md:grid-cols-2 xl:grid-cols-4">
          {SHOWN.map((id) => {
            const plan = PLANS[id];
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
      </section>

      <section className="mx-auto mt-16 max-w-6xl px-5">
        <h2 className="text-2xl font-semibold text-white">Compare plans</h2>
        <div className="mt-6 overflow-x-auto rounded-2xl border border-line">
          <table className="w-full min-w-[720px] text-sm">
            <thead className="bg-charcoal-2 text-slate-2">
              <tr>
                <th className="px-4 py-3 text-left font-semibold">&nbsp;</th>
                {SHOWN.map((p) => (
                  <th key={p} className="px-4 py-3 text-center font-semibold text-white">{PLANS[p].name}</th>
                ))}
              </tr>
            </thead>
            {ROWS.map((g) => (
              <tbody key={g.group} className="divide-y divide-line-soft">
                <tr className="bg-obsidian/40">
                  <th colSpan={SHOWN.length + 1} className="px-4 pt-5 pb-2 text-left text-xs font-semibold tracking-wide text-pink uppercase">{g.group}</th>
                </tr>
                {g.group === "AI models" && <PricingModelRows shown={SHOWN} fallback={MODEL_ROWS} />}
                {g.rows.map(([label, fn]) => (
                  <tr key={label}>
                    <td className="px-4 py-3 text-white">{label}</td>
                    {SHOWN.map((p) => (
                      <td key={p} className="px-4 py-3 text-center text-slate-2"><Value v={fn(p)} /></td>
                    ))}
                  </tr>
                ))}
              </tbody>
            ))}
          </table>
        </div>
        <p className="mt-3 text-xs text-slate">Prices in US dollars. Newer models are added to Team as they become available.</p>
      </section>

      <section className="mx-auto mt-16 grid max-w-6xl gap-5 px-5 md:grid-cols-3">
        {[
          ["What uses credit", "AI responses, the agent's workspace time while it builds and tests, generated images, Console runs and databases. The assistant, publishing, deploys and storing projects are free."],
          ["You only pay for what's done", "Before a task starts, a budget is set aside. When it ends you're charged for what it actually used and the rest comes back. Stop a task and you pay only for the work so far."],
          ["No surprise bills", "Your balance never goes below zero and nothing is charged beyond your credit. Plans renew until you cancel, and you can cancel any time."],
        ].map(([t, b]) => (
          <div key={t} className="card p-6">
            <p className="font-semibold text-white">{t}</p>
            <p className="mt-2 text-sm leading-relaxed text-slate-2">{b}</p>
          </div>
        ))}
      </section>

      <section className="mx-auto max-w-3xl px-5 py-20">
        <h2 className="text-2xl font-semibold text-white">Questions</h2>
        <dl className="mt-6 divide-y divide-line-soft rounded-2xl border border-line">
          {FAQ.map(([q, a]) => (
            <div key={q} className="px-5 py-4">
              <dt className="font-medium text-white">{q}</dt>
              <dd className="mt-1 text-sm leading-relaxed text-slate-2">{a}</dd>
            </div>
          ))}
        </dl>
        <p className="mt-5 text-sm text-slate">
          Full details: <Link href="/legal/billing" className="text-pink hover:underline">Billing, Subscription and Refund Policy</Link> and <Link href="/docs/billing/credits-and-usage" className="text-pink hover:underline">how credit works</Link>.
        </p>
      </section>
    </MarketingPage>
  );
}

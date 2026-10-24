"use client";

import { useSearchParams } from "next/navigation";
import { Suspense, useEffect, useState } from "react";
import { Check, ExternalLink, Loader2, Sparkles } from "lucide-react";
import { formatUsd, PAID_PLANS, PLANS, toUsd, yearlyPriceMicro, type PaidPlanId } from "@codaq/core";
import { useSession } from "@/components/app/session";
import { Alert } from "@codaq/ui";
import { api } from "@/lib/api";
import { cn } from "@codaq/ui";

interface LedgerEntry {
  kind: string;
  amountUsd: number;
  modelId?: string;
  inputTokens?: number;
  outputTokens?: number;
  createdAt: string;
}

function BillingInner() {
  const { me, refresh } = useSession();
  const params = useSearchParams();
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [ledger, setLedger] = useState<LedgerEntry[]>([]);
  const status = params.get("status");
  const [yearly, setYearly] = useState(false);

  useEffect(() => {
    api<{ paymentsEnabled: boolean }>("/billing").then((r) => setEnabled(r.paymentsEnabled)).catch(() => setEnabled(false));
    api<{ entries: LedgerEntry[] }>("/me/ledger").then((r) => setLedger(r.entries)).catch(() => undefined);
    if (status === "success") {
      // Credits arrive via the Stripe webhook a few seconds after checkout.
      const t = setInterval(() => void refresh(), 3000);
      setTimeout(() => clearInterval(t), 30_000);
      return () => clearInterval(t);
    }
  }, [refresh, status]);

  async function checkout(plan: PaidPlanId) {
    setBusy(plan);
    setError(null);
    try {
      const r = await api<{ url: string }>("/billing/checkout", { body: { plan, interval: yearly ? "year" : "month" } });
      window.location.assign(r.url);
    } catch (e) {
      setError((e as Error).message);
      setBusy(null);
    }
  }

  async function portal() {
    setBusy("portal");
    try {
      const r = await api<{ url: string }>("/billing/portal", { method: "POST" });
      window.location.assign(r.url);
    } catch (e) {
      setError((e as Error).message);
      setBusy(null);
    }
  }

  const tiers = PAID_PLANS.map((id) => ({ id, plan: PLANS[id] }));

  return (
    <div className="mx-auto max-w-5xl px-5 pt-8 pb-16 lg:pt-12">
      <h1 className="text-2xl font-bold text-white">Plans & credits</h1>
      <p className="mt-1 text-sm text-slate">
        You&apos;re on <span className="text-white">{me.plan[0]}{me.plan.slice(1).toLowerCase()}</span> with{" "}
        <span className="font-mono text-pink">{formatUsd(me.balanceMicro)}</span> remaining.
      </p>

      <div className="mt-6 space-y-3">
        {status === "success" && <Alert kind="success">Payment received — your credits will appear in a few seconds.</Alert>}
        {status === "cancelled" && <Alert kind="info">Checkout cancelled. You haven&apos;t been charged.</Alert>}
        {enabled === false && <Alert kind="info">Paid plans are launching soon. You can keep building with your free credits.</Alert>}
        {error && <Alert>{error}</Alert>}
      </div>

      <div className="mt-8 flex justify-end">
        <div className="inline-flex rounded-xl border border-line bg-charcoal p-1" role="tablist" aria-label="Billing period">
          {[false, true].map((y) => (
            <button key={String(y)} type="button" role="tab" aria-selected={yearly === y} onClick={() => setYearly(y)} className={cn("rounded-lg px-4 py-1.5 text-sm transition", yearly === y ? "bg-white/[0.08] text-white" : "text-slate")}>
              {y ? "Yearly" : "Monthly"}
              {y && <span className="ml-1.5 text-xs text-pink">10% off</span>}
            </button>
          ))}
        </div>
      </div>
      <div className="mt-4 grid gap-4 md:grid-cols-3">
        {tiers.map(({ plan, id }) => (
          <div key={id} className={cn("card flex flex-col p-6", plan.highlighted && "border-pink/60 shadow-[0_0_60px_-20px_rgb(255_19_240/0.7)]")}>
            <div className="flex items-center justify-between">
              <h2 className="font-semibold text-white">{plan.name}</h2>
              {plan.highlighted && (
                <span className="inline-flex items-center gap-1 rounded-full bg-pink px-2 py-0.5 text-[10px] font-semibold text-white">
                  <Sparkles className="size-3" /> Popular
                </span>
              )}
            </div>
            <p className="mt-3 text-3xl font-bold text-white">
              ${yearly ? toUsd(yearlyPriceMicro(plan.priceMicro)) : toUsd(plan.priceMicro)}
              <span className="text-sm font-normal text-slate">/{yearly ? "year" : "mo"}</span>
            </p>
            {yearly && <p className="text-xs text-slate">${(toUsd(yearlyPriceMicro(plan.priceMicro)) / 12).toFixed(2)}/mo, 12 months of credit at once</p>}
            <p className="mt-1 text-sm text-pink-300">{formatUsd(plan.creditsMicro)} AI credits / month</p>
            <ul className="mt-5 flex-1 space-y-2 text-sm">
              {plan.features.map((f) => (
                <li key={f} className="flex gap-2 text-slate-2">
                  <Check className="mt-0.5 size-4 shrink-0 text-pink" /> {f}
                </li>
              ))}
            </ul>
            <button
              type="button"
              disabled={!enabled || busy !== null || me.plan === id}
              onClick={() => void checkout(id)}
              className={cn("mt-6 w-full", plan.highlighted ? "btn-primary" : "btn-outline")}
            >
              {busy === id && <Loader2 className="size-4 animate-spin" />}
              {me.plan === id ? "Current plan" : `Get ${plan.name}`}
            </button>
          </div>
        ))}

      </div>

      {me.plan !== "FREE" && (
        <button type="button" onClick={() => void portal()} disabled={busy !== null} className="btn-outline mt-6">
          Manage subscription & invoices <ExternalLink className="size-4" />
        </button>
      )}

      <section className="mt-12">
        <h2 className="text-sm font-semibold text-white">Credit history</h2>
        <div className="mt-3 overflow-x-auto rounded-2xl border border-line-soft">
          <table className="w-full text-left text-sm">
            <thead className="bg-charcoal text-xs text-slate">
              <tr>
                <th className="px-4 py-2.5 font-medium">Date</th>
                <th className="px-4 py-2.5 font-medium">Type</th>
                <th className="px-4 py-2.5 font-medium">Details</th>
                <th className="px-4 py-2.5 text-right font-medium">Amount</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line-soft">
              {ledger.length === 0 ? (
                <tr>
                  <td colSpan={4} className="px-4 py-6 text-center text-slate">
                    No activity yet.
                  </td>
                </tr>
              ) : (
                ledger.map((e, i) => (
                  <tr key={i} className="text-slate-2">
                    <td className="px-4 py-2.5 whitespace-nowrap">{new Date(e.createdAt).toLocaleString()}</td>
                    <td className="px-4 py-2.5">{e.kind.replace(/_/g, " ").toLowerCase()}</td>
                    <td className="px-4 py-2.5 text-xs text-slate">
                      {e.modelId ? `${e.modelId} · ${(e.inputTokens ?? 0).toLocaleString()} in / ${(e.outputTokens ?? 0).toLocaleString()} out` : ""}
                    </td>
                    <td className={cn("px-4 py-2.5 text-right font-mono", e.amountUsd < 0 ? "text-slate-2" : "text-success")}>
                      {e.amountUsd < 0 ? "−" : "+"}${Math.abs(e.amountUsd).toFixed(4)}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}

export default function BillingPage() {
  return (
    <>
      <Suspense>
        <BillingInner />
      </Suspense>
    </>
  );
}

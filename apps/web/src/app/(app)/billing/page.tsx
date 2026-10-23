"use client";

import { useSearchParams } from "next/navigation";
import { Suspense, useEffect, useState } from "react";
import { Check, ExternalLink, Loader2, Sparkles } from "lucide-react";
import { ENTERPRISE_RANGE, formatUsd, PLANS, toUsd } from "@codaq/core";
import { useSession } from "@/components/app/session";
import { AppShell } from "@/components/app/sidebar";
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
  const initialPrice = Number(params.get("price")) || 500;
  const [enterpriseUsd, setEnterpriseUsd] = useState(Math.min(1000, Math.max(150, Math.round(initialPrice / 50) * 50)));
  const status = params.get("status");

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

  async function checkout(plan: "PRO" | "SCALE" | "ENTERPRISE") {
    setBusy(plan);
    setError(null);
    try {
      const r = await api<{ url: string }>("/billing/checkout", { body: { plan, enterpriseUsd: plan === "ENTERPRISE" ? enterpriseUsd : undefined } });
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

  const tiers = [
    { plan: PLANS.PRO, id: "PRO" as const },
    { plan: PLANS.SCALE, id: "SCALE" as const },
  ];

  return (
    <div className="mx-auto max-w-5xl px-5 pt-20 pb-16 lg:pt-12">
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

      <div className="mt-8 grid gap-4 md:grid-cols-3">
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
              ${toUsd(plan.priceMicro)}
              <span className="text-sm font-normal text-slate">/mo</span>
            </p>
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

        <div className="card flex flex-col p-6">
          <h2 className="font-semibold text-white">Enterprise</h2>
          <p className="mt-3 text-3xl font-bold text-white tabular-nums">
            ${enterpriseUsd}
            <span className="text-sm font-normal text-slate">/mo</span>
          </p>
          <p className="mt-1 text-sm text-pink-300 tabular-nums">${enterpriseUsd}.00 AI credits / month</p>
          <label htmlFor="ent" className="sr-only">
            Monthly credits
          </label>
          <input
            id="ent"
            type="range"
            min={toUsd(ENTERPRISE_RANGE.minMicro)}
            max={toUsd(ENTERPRISE_RANGE.maxMicro)}
            step={toUsd(ENTERPRISE_RANGE.stepMicro)}
            value={enterpriseUsd}
            onChange={(e) => setEnterpriseUsd(Number(e.target.value))}
            className="mt-5 w-full accent-pink"
          />
          <div className="mt-1 flex justify-between text-xs text-slate">
            <span>$150</span>
            <span>$1,000</span>
          </div>
          <div className="flex-1" />
          <button type="button" disabled={!enabled || busy !== null} onClick={() => void checkout("ENTERPRISE")} className="btn-outline mt-6 w-full">
            {busy === "ENTERPRISE" && <Loader2 className="size-4 animate-spin" />}
            Get Enterprise
          </button>
        </div>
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
    <AppShell>
      <Suspense>
        <BillingInner />
      </Suspense>
    </AppShell>
  );
}

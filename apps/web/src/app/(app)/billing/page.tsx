"use client";

import { confirmDialog } from "@/components/app/confirm";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useCallback, useEffect, useState } from "react";
import { Check, CreditCard, Loader2 } from "lucide-react";
import { planCreditLine, planFeatures, formatUsd, PAID_PLANS, PLANS, toUsd, yearlyPriceMicro, type PaidPlanId } from "@codaq/core";
import { useSession } from "@/components/app/session";
import { Alert, cn } from "@codaq/ui";
import { api } from "@/lib/api";
import { usePlanModels, usePlans } from "@/lib/plan-models";
import { PlanModelList } from "@/components/plan-model-list";

interface LedgerEntry {
  kind: string;
  amountUsd: number;
  modelId?: string;
  inputTokens?: number;
  outputTokens?: number;
  createdAt: string;
}

interface Subscription {
  plan: PaidPlanId;
  planName: string;
  interval: "month" | "year";
  status: "active" | "past_due" | "canceled" | "ended";
  currency: string;
  amountMinor: number;
  newPriceMicro?: number;
  currentPeriodEnd: string;
  cancelAtPeriodEnd: boolean;
  failedAttempts: number;
  nextAttemptAt: string | null;
  card: { brand: string; last4: string; expMonth: number; expYear: number } | null;
}

interface BillingView {
  paymentsEnabled: boolean;
  subscription: Subscription | null;
  payg?: { available: boolean; minUsd: number; maxUsd: number; presetsUsd: number[]; purchasedMicro: number; currency: string };
  status?: string;
}

function PayAsYouGo({ view, busy, enabled, onBuy, subscribed }: { view: BillingView; busy: string | null; enabled: boolean; onBuy: (usd: number) => void; subscribed: boolean }) {
  const p = view.payg;
  const [amount, setAmount] = useState<string>(String(p?.presetsUsd[1] ?? 25));
  if (!p?.available) return null;
  const value = Number(amount);
  const valid = Number.isFinite(value) && value >= p.minUsd && value <= p.maxUsd && Math.round(value * 100) === value * 100;
  return (
    <section className="card mt-8 p-6" id="payg">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="max-w-xl">
          <h2 className="font-semibold text-white">Pay as you go</h2>
          <p className="mt-1 text-sm text-slate-2">
            {subscribed
              ? "Used up this month's credit? Top up here instead of waiting for your plan to renew. Bought credit is used after your plan's credit and never expires."
              : "Keep building after your plan has ended. Bought credit never expires, and you can choose a plan again at any time."}
          </p>
          {p.purchasedMicro > 0 && <p className="mt-2 text-sm text-white">Bought credit left: <span className="font-mono text-pink">{formatUsd(p.purchasedMicro)}</span></p>}
        </div>
      </div>
      <div className="mt-5 flex flex-wrap items-end gap-2">
        {p.presetsUsd.map((usd) => (
          <button key={usd} type="button" onClick={() => setAmount(String(usd))} className={cn("rounded-xl border px-4 py-2 text-sm", Number(amount) === usd ? "border-pink bg-pink/10 text-white" : "border-line text-slate-2 hover:border-line-soft")}>
            ${usd}
          </button>
        ))}
        <label className="flex items-center gap-1 rounded-xl border border-line px-3 py-2 text-sm text-slate-2">
          $
          <input aria-label="Amount in US dollars" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^\d.]/g, ""))} className="w-20 bg-transparent text-white outline-none" />
        </label>
        <button type="button" className="btn-primary ml-auto px-5 py-2" disabled={!enabled || !valid || busy !== null} onClick={() => onBuy(value)}>
          {busy === "topup" && <Loader2 className="size-4 animate-spin" />} Buy {valid ? `$${value}` : ""} credit
        </button>
      </div>
      <p className="mt-3 text-xs text-slate">
        From ${p.minUsd} to ${p.maxUsd} per purchase. You get the dollar amount as credit. Paid once by card, bank transfer, mobile money or another method; nothing renews.
      </p>
    </section>
  );
}

const date = (iso: string) => new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "long", year: "numeric" });
const amount = (minor: number, currency: string) => (currency === "USD" ? formatUsd(minor * 10_000) : `${(minor / 100).toLocaleString(undefined, { minimumFractionDigits: 2 })} ${currency}`);

function SubscriptionCard({ s, busy, onAction }: { s: Subscription; busy: string | null; onAction: (a: "cancel" | "resume" | "card/remove") => void }) {
  const live = s.status === "active" || s.status === "past_due";
  return (
    <section className="card mt-6 p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="text-xs text-slate">Your plan</p>
          <p className="mt-0.5 text-lg font-semibold text-white">
            {s.planName} <span className="text-sm font-normal text-slate">· {amount(s.amountMinor, s.currency)} per {s.interval}</span>
          </p>
          <p className="mt-1 text-sm text-slate-2">
            {!live ? "Ended." : s.cancelAtPeriodEnd ? `Ends on ${date(s.currentPeriodEnd)}. You won't be charged again.` : `Renews on ${date(s.currentPeriodEnd)}.`}
          </p>
          {live && !s.cancelAtPeriodEnd && s.newPriceMicro !== undefined && (
            <p className="mt-1 text-sm text-warning">The price is changing to {formatUsd(s.newPriceMicro)} per {s.interval}. See the email we sent for the date.</p>
          )}
        </div>
        {s.card && (
          <div className="flex items-center gap-2 rounded-xl border border-line-soft bg-obsidian/60 px-3 py-2 text-sm text-slate-2">
            <CreditCard className="size-4 text-slate" />
            <span className="capitalize">{s.card.brand}</span> •••• {s.card.last4}
            <span className="text-xs text-slate">
              {String(s.card.expMonth).padStart(2, "0")}/{String(s.card.expYear).slice(-2)}
            </span>
          </div>
        )}
      </div>
      {s.status === "past_due" && (
        <div className="mt-4">
          <Alert>
            Your last payment didn&apos;t go through{s.nextAttemptAt ? `. We'll try again on ${date(s.nextAttemptAt)}` : ""}. To use another card, choose your plan below and pay with it.
          </Alert>
        </div>
      )}
      {live && (
        <div className="mt-4 flex flex-wrap gap-2">
          {s.cancelAtPeriodEnd ? (
            s.card && (
              <button type="button" className="btn-outline px-3 py-1.5 text-xs" disabled={busy !== null} onClick={() => onAction("resume")}>
                {busy === "resume" && <Loader2 className="size-3.5 animate-spin" />} Keep my plan
              </button>
            )
          ) : (
            <button type="button" className="btn-outline px-3 py-1.5 text-xs" disabled={busy !== null} onClick={() => onAction("cancel")}>
              {busy === "cancel" && <Loader2 className="size-3.5 animate-spin" />} Cancel renewal
            </button>
          )}
          {s.card && (
            <button type="button" className="btn-ghost px-3 py-1.5 text-xs" disabled={busy !== null} onClick={() => onAction("card/remove")}>
              {busy === "card/remove" && <Loader2 className="size-3.5 animate-spin" />} Remove card
            </button>
          )}
        </div>
      )}
    </section>
  );
}

function BillingInner() {
  const { me, refresh } = useSession();
  const params = useSearchParams();
  const router = useRouter();
  const [view, setView] = useState<BillingView | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [ledger, setLedger] = useState<LedgerEntry[]>([]);
  const [yearly, setYearly] = useState(false);
  const planModels = usePlanModels();
  const plans = usePlans();
  // Bachs sends the customer back with ?checkout_id=….
  const checkoutId = params.get("checkout_id");

  const load = useCallback(async () => {
    const v = await api<BillingView>("/billing").catch(() => ({ paymentsEnabled: false, subscription: null }));
    setView(v);
  }, []);

  useEffect(() => {
    // Loading data on mount; the state is set when the requests resolve.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
    api<{ entries: LedgerEntry[] }>("/me/ledger").then((r) => setLedger(r.entries)).catch(() => undefined);
  }, [load]);

  useEffect(() => {
    if (!checkoutId) return;
    // Bachs just sent the customer back; confirm the payment once (the server re-reads it from Bachs).
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setBusy("verify");
    api<BillingView>("/billing/verify", { body: { checkoutId } })
      .then(async (v) => {
        setView(v);
        if (v.status === "success") setNotice("Payment received. Your credit is ready.");
        else if (v.status === "abandoned") setNotice("No payment was made.");
        else setError("We couldn't confirm the payment yet. If you were charged, it will show here within a few minutes.");
        await refresh();
      })
      .catch((e: Error) => setError(e.message))
      .finally(() => {
        setBusy(null);
        router.replace("/billing");
      });
  }, [checkoutId, refresh, router]);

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

  async function buyCredit(amountUsd: number) {
    setBusy("topup");
    setError(null);
    try {
      const r = await api<{ url: string }>("/billing/topup", { body: { amountUsd } });
      window.location.assign(r.url);
    } catch (e) {
      setError((e as Error).message);
      setBusy(null);
    }
  }

  async function act(action: "cancel" | "resume" | "card/remove") {
    if (action === "card/remove" && !(await confirmDialog({ title: "Remove your card?", body: "Your plan won't renew. It stays active until the end of this period.", confirmLabel: "Remove card", danger: true }))) return;
    setBusy(action);
    setError(null);
    try {
      setView(await api<BillingView>(`/billing/${action}`, { method: "POST" }));
      setNotice(action === "cancel" ? "Renewal cancelled. Your plan stays active until the period ends." : action === "resume" ? "Your plan will renew as usual." : "Card removed.");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  }

  const s = view?.subscription ?? null;
  const live = s && (s.status === "active" || s.status === "past_due");
  const enabled = view?.paymentsEnabled ?? false;

  return (
    <div className="mx-auto max-w-5xl px-5 pt-8 pb-16 lg:pt-12">
      <h1 className="text-2xl font-bold text-white">Plans & credits</h1>
      <p className="mt-1 text-sm text-slate">
        You&apos;re on <span className="text-white">{PLANS[me.plan]?.name ?? me.plan}</span> with{" "}
        <span className="font-mono text-pink">{formatUsd(me.balanceMicro)}</span> remaining.
      </p>

      <div className="mt-6 space-y-3">
        {busy === "verify" && <Alert kind="info">Confirming your payment…</Alert>}
        {notice && <Alert kind="success">{notice}</Alert>}
        {view && !enabled && <Alert kind="info">Paid plans are launching soon. You can keep building with your free credit.</Alert>}
        {error && <Alert>{error}</Alert>}
      </div>

      {s && s.status !== "ended" && <SubscriptionCard s={s} busy={busy} onAction={(a) => void act(a)} />}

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
        {PAID_PLANS.map((id) => {
          const plan = plans[id];
          const current = live && s.plan === id && s.interval === (yearly ? "year" : "month") && s.status === "active";
          return (
            <div key={id} className={cn("card flex flex-col p-6", plan.highlighted && "border-pink/60")}>
              <div className="flex items-center justify-between">
                <h2 className="font-semibold text-white">{plan.name}</h2>
                {plan.highlighted && (
                  <span className="inline-flex items-center gap-1 rounded-full bg-pink px-2 py-0.5 text-[10px] font-semibold text-white">
                    Popular
                  </span>
                )}
              </div>
              <p className="mt-3 text-3xl font-bold text-white">
                ${yearly ? toUsd(yearlyPriceMicro(plan.priceMicro)) : toUsd(plan.priceMicro)}
                <span className="text-sm font-normal text-slate">/{yearly ? "year" : "mo"}</span>
              </p>
              {yearly && <p className="text-xs text-slate">Works out at ${(toUsd(yearlyPriceMicro(plan.priceMicro)) / 12).toFixed(2)} a month, billed once a year</p>}
              <p className="mt-1 text-sm text-pink-300">{planCreditLine(id, yearly ? "year" : "month", (m) => formatUsd(m), plans)}</p>
              <ul className="mt-5 flex-1 space-y-2 text-sm">
                {planFeatures(id, yearly ? "year" : "month", (m) => formatUsd(m), plans).map((f) => (
                  <li key={f} className="flex gap-2 text-slate-2">
                    <Check className="mt-0.5 size-4 shrink-0 text-pink" /> {f}
                  </li>
                ))}
              </ul>
              <PlanModelList models={planModels?.[id]} className="mt-5" />
              <button type="button" disabled={!enabled || busy !== null || Boolean(current)} onClick={() => void checkout(id)} className={cn("mt-6 w-full", plan.highlighted ? "btn-primary" : "btn-outline")}>
                {busy === id && <Loader2 className="size-4 animate-spin" />}
                {current ? "Current plan" : live ? `Switch to ${plan.name}` : `Get ${plan.name}`}
              </button>
            </div>
          );
        })}
      </div>
      <p className="mt-4 text-xs text-slate">
        Payments are secure and your card details never reach Codaq. Your plan renews automatically each {yearly ? "year" : "month"} until you cancel; we never cancel a plan for you. Each renewal replaces unused plan credit. Switching plans starts a new period and brings this period&apos;s unused credit with it. Need more credit before your plan renews? Use Pay as you go below. By subscribing you agree to the{" "}
        <a href="/legal/billing" target="_blank" className="text-pink hover:underline">
          Billing, Subscription and Refund Policy
        </a>
        .
      </p>

      {view && <PayAsYouGo view={view} busy={busy} enabled={enabled} subscribed={Boolean(live)} onBuy={(usd) => void buyCredit(usd)} />}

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
                    <td className="px-4 py-2.5 text-xs text-slate">{e.modelId ? `${e.modelId} · ${(e.inputTokens ?? 0).toLocaleString()} in / ${(e.outputTokens ?? 0).toLocaleString()} out` : ""}</td>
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
    <Suspense>
      <BillingInner />
    </Suspense>
  );
}

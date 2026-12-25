"use client";

import { useEffect, useState } from "react";
import { BILLING_CURRENCIES, type BillingCurrency } from "@codaq/core";
import { Alert, cn } from "@codaq/ui";
import { PlanPricesCard } from "@/components/plan-prices-card";
import { Shell } from "@/components/shell";
import { useStaff } from "@/components/staff-session";
import { Card, ErrorNote, inputClass, Loading, Pill, ReasonDialog, Table, Td, usd, useLoad, when } from "@/components/ui";
import { adminApi, can, type PlatformConfig, type Settings } from "@/lib/admin-api";

function Toggle({ on, onChange, label, disabled }: { on: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!on)}
      className={cn("relative h-6 w-11 shrink-0 rounded-full transition disabled:opacity-50", on ? "bg-accent" : "bg-line")}
    >
      <span className={cn("absolute top-0.5 size-5 rounded-full bg-white transition", on ? "left-[22px]" : "left-0.5")} />
    </button>
  );
}

const isPayments = (d: unknown): d is { secretKey: boolean; webhook?: boolean; mode: "live" | "test" | null } => typeof d === "object" && d !== null && "secretKey" in d;

export default function SettingsPage() {
  const { staff } = useStaff();
  const allowed = can.settings(staff.role);
  const { data, error, loading, refresh } = useLoad(() => (allowed ? adminApi.settings() : Promise.resolve(null)), [allowed]);
  const [draft, setDraft] = useState<PlatformConfig | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    // Seed the editable draft when the server config loads/changes (intentional sync to `data`).
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (data) setDraft(data.config);
  }, [data]);

  if (!allowed) {
    return (
      <Shell title="Platform settings">
        <Alert kind="info">Platform settings require the ADMIN role.</Alert>
      </Shell>
    );
  }

  const dirty = Boolean(data && draft && JSON.stringify(draft) !== JSON.stringify(data.config));
  // Mirrors the server's limits so a bad value is caught before the confirm dialog.
  const invalid = !draft
    ? null
    : draft.billingCurrency !== "USD" && !(draft.usdExchangeRate > 0)
      ? "Enter an exchange rate above 0."
      : draft.bugReportEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(draft.bugReportEmail)
        ? "Enter a valid bug report email."
        : !(draft.supportDailyCapUsd >= 0 && draft.supportDailyCapUsd <= 1000)
          ? "The assistant's daily cap must be between $0 and $1,000."
          : !(draft.spendingCaps.minUsd >= 1 && draft.spendingCaps.maxUsd >= draft.spendingCaps.minUsd)
            ? "The highest customer spending limit must be at least the lowest."
            : draft.spendingCaps.presetsUsd.some((p) => p < draft.spendingCaps.minUsd || p > draft.spendingCaps.maxUsd)
              ? "Every quick choice must be between the lowest and highest limit."
              : null;
  return (
    <Shell
      title="Platform settings"
      actions={
        dirty ? (
          <div className="flex gap-2">
            <button type="button" className="btn-ghost px-3 py-1.5 text-xs" onClick={() => setDraft(data!.config)}>
              Discard
            </button>
            <button type="button" className="btn-primary px-3 py-1.5 text-xs disabled:opacity-50" disabled={Boolean(invalid)} title={invalid ?? undefined} onClick={() => setConfirming(true)}>
              Save changes
            </button>
          </div>
        ) : undefined
      }
    >
      <ErrorNote error={error} />
      <Loading show={!data && loading}>
        {data && draft && (
          <div className="space-y-4 sm:space-y-6">
            {notice && <Alert kind="success">{notice}</Alert>}
            {dirty && invalid && <Alert>{invalid}</Alert>}
            {draft.updatedAt && (
              <p className="text-[11px] text-slate">
                Last changed {when(draft.updatedAt)} by {draft.updatedBy}. Changes reach every server within about 15 seconds.
              </p>
            )}

            {(() => {
              const pay = data.integrations.find((i) => isPayments(i.detail));
              if (!pay || !isPayments(pay.detail)) return null;
              const d = pay.detail;
              return (
                <Card title="Payments (Bachs)" actions={<Pill value={pay.status} />}>
                  <div className="px-4 py-3 text-xs">
                    <p className="text-slate-2">
                      {d.secretKey
                        ? `Connected · ${d.mode === "live" ? "live mode (real charges)" : "sandbox (no real charges)"} · ${d.webhook ? "webhook connected" : "webhook not registered yet"}`
                        : "Not connected. Customers can't pay until a Bachs secret key is added here."}
                    </p>
                    {can.paymentKeys(staff.roles ?? [staff.role]) ? (
                      <ConnectBachs connected={d.secretKey} onSaved={async (m) => (setNotice(m), await refresh())} />
                    ) : (
                      <p className="mt-2 text-slate">Only a Super admin can add or replace the key.</p>
                    )}
                  </div>
                </Card>
              );
            })()}

            <div className="grid gap-4 xl:grid-cols-2">
              <Card title="Feature controls">
                <ul className="divide-y divide-line-soft">
                  {Object.entries(data.features).map(([key, name]) => (
                    <li key={key} className="flex items-center gap-3 px-4 py-3">
                      <div className="min-w-0 flex-1">
                        <p className="text-white">{name}</p>
                        <p className="text-[11px] text-slate">{draft.features[key] ? "On for all customers" : "Off: customers see the maintenance message"}</p>
                      </div>
                      <Toggle label={name} on={draft.features[key] ?? true} onChange={(v) => setDraft({ ...draft, features: { ...draft.features, [key]: v } })} />
                    </li>
                  ))}
                </ul>
                <div className="border-t border-line-soft p-4">
                  <label className="block">
                    <span className="text-xs font-medium text-slate-2">Maintenance message</span>
                    <input value={draft.maintenanceMessage} maxLength={300} onChange={(e) => setDraft({ ...draft, maintenanceMessage: e.target.value })} className={cn(inputClass, "mt-1.5")} />
                  </label>
                </div>
              </Card>

              <div className="space-y-4">
                <Card title="AI models available to customers">
                  <ul className="divide-y divide-line-soft">
                    {data.selectableModels.map((m) => {
                      const on = !draft.disabledModels.includes(m.id);
                      return (
                        <li key={m.id} className="flex items-center gap-3 px-4 py-3">
                          <div className="min-w-0 flex-1">
                            <p className="text-white">{m.label}</p>
                            <p className="text-[11px] text-slate">
                              {m.minPlan === null ? "Not on any plan" : m.minPlan === "FREE" ? "All plans" : `${m.minPlan[0]}${m.minPlan.slice(1).toLowerCase()} and above`}
                              {m.awaitingAccess ? " · waiting for AWS access (hidden from customers)" : ""}
                            </p>
                          </div>
                          <Toggle
                            label={m.label}
                            on={on}
                            onChange={(v) => setDraft({ ...draft, disabledModels: v ? draft.disabledModels.filter((x) => x !== m.id) : [...draft.disabledModels, m.id] })}
                          />
                        </li>
                      );
                    })}
                  </ul>
                  <p className="border-t border-line-soft px-4 py-2 text-[11px] text-slate">A switched-off model disappears from the model picker, and Auto routes around it. Newer models appear by themselves within an hour of AWS enabling them.</p>
                </Card>

                <Card title="Pricing markup">
                  <div className="space-y-3 p-4">
                    <div className="grid grid-cols-2 gap-3">
                      <label className="block">
                        <span className="text-xs font-medium text-slate-2">Markup multiplier</span>
                        <div className="mt-1.5 flex items-center gap-2">
                          <input
                            type="number"
                            min={draft.minMarkupX}
                            max={data.markupBounds.max}
                            step={0.1}
                            value={draft.markupX}
                            onChange={(e) =>
                              setDraft(
                                (d) =>
                                  d && {
                                    ...d,
                                    markupX: Math.min(data.markupBounds.max, Math.max(data.markupBounds.min, Number(e.target.value) || data.markupBounds.min)),
                                  },
                              )
                            }
                            className={cn(inputClass, "font-mono")}
                          />
                          <span className="text-slate">×</span>
                        </div>
                      </label>
                      <label className="block">
                        <span className="text-xs font-medium text-slate-2">Minimum margin floor</span>
                        <div className="mt-1.5 flex items-center gap-2">
                          <input
                            type="number"
                            min={data.markupBounds.min}
                            max={data.markupBounds.max}
                            step={0.1}
                            value={draft.minMarkupX}
                            onChange={(e) =>
                              setDraft(
                                (d) =>
                                  d && {
                                    ...d,
                                    minMarkupX: Math.min(data.markupBounds.max, Math.max(data.markupBounds.min, Number(e.target.value) || data.markupBounds.min)),
                                  },
                              )
                            }
                            className={cn(inputClass, "font-mono")}
                          />
                          <span className="text-slate">×</span>
                        </div>
                      </label>
                    </div>
                    <label className="block">
                      <span className="text-xs font-medium text-slate-2">Pay-as-you-go markup</span>
                      <div className="mt-1.5 flex max-w-[50%] items-center gap-2 pr-1.5">
                        <input
                          type="number"
                          min={draft.markupX}
                          max={data.markupBounds.max}
                          step={0.1}
                          value={draft.paygMarkupX}
                          onChange={(e) => setDraft((d) => d && { ...d, paygMarkupX: Math.min(data.markupBounds.max, Math.max(data.markupBounds.min, Number(e.target.value) || data.markupBounds.min)) })}
                          className={cn(inputClass, "font-mono")}
                        />
                        <span className="text-slate">×</span>
                      </div>
                      <span className="mt-1 block text-[11px] text-slate">Used instead of the markup for accounts on Pay as you go (no subscription). It can&apos;t be lower than the markup above.</span>
                    </label>
                    {draft.paygMarkupX < draft.markupX && <p className="text-[11px] text-danger">The pay-as-you-go markup is below the plan markup. Saving will be rejected.</p>}
                    <div>
                      <span className="text-xs font-medium text-slate-2">Markup per AI mode</span>
                      <div className="mt-1.5 grid grid-cols-3 gap-2">
                        {(["fast", "pro", "max"] as const).map((m) => (
                          <label key={m} className="block">
                            <span className="text-[11px] text-slate">Codaq {m[0]!.toUpperCase() + m.slice(1)}</span>
                            <div className="mt-1 flex items-center gap-1.5">
                              <input
                                type="number"
                                step={0.1}
                                min={Math.max(data.markupBounds.min, draft.minMarkupX)}
                                max={data.markupBounds.max}
                                value={draft.modeMarkupX?.[m] ?? ""}
                                onChange={(e) =>
                                  setDraft((d) => d && { ...d, modeMarkupX: { ...(d.modeMarkupX ?? { fast: 2, pro: 3, max: 5 }), [m]: Math.min(data.markupBounds.max, Math.max(data.markupBounds.min, Number(e.target.value) || data.markupBounds.min)) } })
                                }
                                className={cn(inputClass, "font-mono")}
                              />
                              <span className="text-slate">×</span>
                            </div>
                          </label>
                        ))}
                      </div>
                      <span className="mt-1 block text-[11px] text-slate">
                        Used when a customer picks a mode. Auto and the Free plan use the markup above. Pay as you go keeps its premium on top (mode markup × PAYG markup ÷ markup).
                      </span>
                      {draft.modeMarkupX && (["fast", "pro", "max"] as const).some((m) => draft.modeMarkupX[m] < draft.minMarkupX) && (
                        <p className="text-[11px] text-danger">A mode markup is below the margin floor. Saving will be rejected.</p>
                      )}
                    </div>
                    {draft.markupX < draft.minMarkupX && (
                      <p className="text-[11px] text-danger">Markup is below the margin floor. Saving will be rejected — raise the markup or lower the floor.</p>
                    )}
                    <p className="text-[11px] text-slate">
                      Applied to AI tokens, sandbox and workspace time. Allowed range {data.markupBounds.min}×–{data.markupBounds.max}×. The floor is a hard lower bound — a charge can never fall below it, and nothing is ever sold below raw cost ({data.markupBounds.min}×).
                      A change only affects generations and runs that <span className="text-slate-2">start after</span> it is saved — tasks already running keep the rate they began with, so a customer is never re-priced mid-build.
                    </p>
                  </div>
                </Card>

                <SpendCapsCard data={data} roles={staff.roles ?? [staff.role]} onSaved={async (msg) => { setNotice(msg); await refresh(); }} />
              </div>
            </div>

            <PlanPricesCard value={draft.planPrices} onChange={(planPrices) => setDraft({ ...draft, planPrices })} noticeDays={draft.priceNoticeDays} onNoticeDays={(priceNoticeDays) => setDraft({ ...draft, priceNoticeDays })} />

            <div className="grid gap-4 xl:grid-cols-2">
              <Card title="Billing">
                <div className="space-y-3 p-4">
                  <div className="grid gap-3 sm:grid-cols-2">
                    <label className="block">
                      <span className="text-xs font-medium text-slate-2">Currency customers are charged in</span>
                      <select
                        value={draft.billingCurrency}
                        onChange={(e) => setDraft({ ...draft, billingCurrency: e.target.value as BillingCurrency })}
                        className={cn(inputClass, "mt-1.5")}
                      >
                        {BILLING_CURRENCIES.map((c) => (
                          <option key={c} value={c}>
                            {c}
                          </option>
                        ))}
                      </select>
                    </label>
                    {draft.billingCurrency !== "USD" && (
                      <label className="block">
                        <span className="text-xs font-medium text-slate-2">Exchange rate ({draft.billingCurrency} per US$1)</span>
                        <input
                          type="number"
                          min={0}
                          step="any"
                          value={draft.usdExchangeRate}
                          onChange={(e) => setDraft({ ...draft, usdExchangeRate: Number(e.target.value) })}
                          className={cn(inputClass, "mt-1.5 font-mono")}
                        />
                      </label>
                    )}
                  </div>
                  <p className="text-[11px] text-slate">Prices are set in USD; customers are charged in this currency at this rate. Plans can be bought in USD or NGN (the card is saved for renewals); top-ups in any currency enabled on your Bachs account.</p>
                </div>
              </Card>

              <Card title="Customer spending limits">
                <div className="space-y-3 p-4">
                  <label className="flex items-center gap-2 text-sm text-white">
                    <input type="checkbox" checked={draft.spendingCaps.enabled} onChange={(e) => setDraft({ ...draft, spendingCaps: { ...draft.spendingCaps, enabled: e.target.checked } })} />
                    Customers can set a monthly spending limit
                  </label>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <label className="block">
                      <span className="text-xs font-medium text-slate-2">Quick choices (USD, comma separated)</span>
                      <input
                        value={draft.spendingCaps.presetsUsd.join(", ")}
                        onChange={(e) => setDraft({ ...draft, spendingCaps: { ...draft.spendingCaps, presetsUsd: e.target.value.split(",").map((x) => Number(x.trim())).filter((x) => Number.isFinite(x) && x > 0) } })}
                        className={cn(inputClass, "mt-1.5 font-mono")}
                      />
                    </label>
                    <label className="block">
                      <span className="text-xs font-medium text-slate-2">Default warnings (% of the limit)</span>
                      <input
                        value={draft.spendingCaps.defaultWarnPct.join(", ")}
                        onChange={(e) => setDraft({ ...draft, spendingCaps: { ...draft.spendingCaps, defaultWarnPct: e.target.value.split(",").map((x) => Math.round(Number(x.trim()))).filter((x) => x >= 1 && x <= 100) } })}
                        className={cn(inputClass, "mt-1.5 font-mono")}
                      />
                    </label>
                    <label className="block">
                      <span className="text-xs font-medium text-slate-2">Lowest custom limit ($)</span>
                      <input type="number" min={1} value={draft.spendingCaps.minUsd} onChange={(e) => setDraft({ ...draft, spendingCaps: { ...draft.spendingCaps, minUsd: Number(e.target.value) } })} className={cn(inputClass, "mt-1.5 font-mono")} />
                    </label>
                    <label className="block">
                      <span className="text-xs font-medium text-slate-2">Highest custom limit ($)</span>
                      <input type="number" min={1} value={draft.spendingCaps.maxUsd} onChange={(e) => setDraft({ ...draft, spendingCaps: { ...draft.spendingCaps, maxUsd: Number(e.target.value) } })} className={cn(inputClass, "mt-1.5 font-mono")} />
                    </label>
                    <label className="block">
                      <span className="text-xs font-medium text-slate-2">Most warning levels per customer</span>
                      <input type="number" min={1} max={10} value={draft.spendingCaps.maxWarnings} onChange={(e) => setDraft({ ...draft, spendingCaps: { ...draft.spendingCaps, maxWarnings: Math.round(Number(e.target.value)) } })} className={cn(inputClass, "mt-1.5 font-mono")} />
                    </label>
                    <label className="mt-6 flex items-center gap-2 text-sm text-white">
                      <input type="checkbox" checked={draft.spendingCaps.allowCustom} onChange={(e) => setDraft({ ...draft, spendingCaps: { ...draft.spendingCaps, allowCustom: e.target.checked } })} />
                      Allow a custom amount
                    </label>
                  </div>
                  <label className="block max-w-xs">
                    <span className="text-xs font-medium text-slate-2">&quot;Check project&quot; price (× real AWS cost)</span>
                    <input type="number" min={1} max={10} step={0.5} value={draft.diagnosticsMarkupX} onChange={(e) => setDraft({ ...draft, diagnosticsMarkupX: Number(e.target.value) })} className={cn(inputClass, "mt-1.5 font-mono")} />
                    <span className="mt-1 block text-[11px] text-slate">Charged to the customer&apos;s balance as its own line, outside their spending limit.</span>
                  </label>
                  <fieldset className="space-y-2 rounded-lg border border-line-soft p-3" data-testid="monitoring-agent-settings">
                    <legend className="px-1 text-xs font-medium text-slate-2">Monitoring Agent (fixes errors in published apps, paid plans)</legend>
                    <label className="flex items-center gap-2 text-xs text-slate-2">
                      <input type="checkbox" checked={draft.monitoringAgent.enabled} onChange={(e) => setDraft({ ...draft, monitoringAgent: { ...draft.monitoringAgent, enabled: e.target.checked } })} />
                      On for customers (off stops new fixes; running ones finish)
                    </label>
                    <label className="block max-w-xs">
                      <span className="text-xs text-slate-2">Price (× the plan&apos;s normal rate)</span>
                      <input type="number" min={1} max={10} step={0.5} value={draft.monitoringAgent.priceMultiplier} onChange={(e) => setDraft({ ...draft, monitoringAgent: { ...draft.monitoringAgent, priceMultiplier: Number(e.target.value) } })} className={cn(inputClass, "mt-1.5 font-mono")} />
                    </label>
                    <div className="grid max-w-md grid-cols-2 gap-3">
                      <label className="block">
                        <span className="text-xs text-slate-2">Default daily budget per app (USD)</span>
                        <input type="number" min={1} max={100} step={1} value={draft.monitoringAgent.defaultDailyBudgetUsd} onChange={(e) => setDraft({ ...draft, monitoringAgent: { ...draft.monitoringAgent, defaultDailyBudgetUsd: Number(e.target.value) } })} className={cn(inputClass, "mt-1.5 font-mono")} />
                      </label>
                      <label className="block">
                        <span className="text-xs text-slate-2">Default fixes per app per day</span>
                        <input type="number" min={1} max={20} step={1} value={draft.monitoringAgent.defaultMaxFixesPerDay} onChange={(e) => setDraft({ ...draft, monitoringAgent: { ...draft.monitoringAgent, defaultMaxFixesPerDay: Math.round(Number(e.target.value)) } })} className={cn(inputClass, "mt-1.5 font-mono")} />
                      </label>
                    </div>
                    <span className="block text-[11px] text-slate">At {draft.monitoringAgent.priceMultiplier}×, a fix that would cost $1.00 as a normal task costs ${draft.monitoringAgent.priceMultiplier.toFixed(2)}. Changes apply to fixes that start after saving. Needs billing access.</span>
                  </fieldset>
                  <fieldset className="space-y-2 rounded-lg border border-line-soft p-3">
                    <legend className="px-1 text-xs font-medium text-slate-2">AI video clips (realistic footage)</legend>
                    <label className="flex items-center gap-2 text-xs text-slate-2">
                      <input type="checkbox" checked={draft.videoClips.enabled} onChange={(e) => setDraft({ ...draft, videoClips: { ...draft.videoClips, enabled: e.target.checked } })} />
                      The agent may generate clips
                    </label>
                    <label className="flex items-center gap-2 text-xs text-slate-2">
                      <input type="checkbox" checked={draft.videoClips.allowHd} onChange={(e) => setDraft({ ...draft, videoClips: { ...draft.videoClips, allowHd: e.target.checked } })} />
                      Offer 720p (twice the cost of 540p)
                    </label>
                    <label className="flex items-center gap-2 text-xs text-slate-2">
                      <input type="checkbox" checked={draft.videoClips.paidPlansOnly} onChange={(e) => setDraft({ ...draft, videoClips: { ...draft.videoClips, paidPlansOnly: e.target.checked } })} />
                      Paid plans only
                    </label>
                    <label className="block max-w-xs">
                      <span className="text-xs text-slate-2">Clips per task</span>
                      <input type="number" min={0} max={6} step={1} value={draft.videoClips.maxPerTask} onChange={(e) => setDraft({ ...draft, videoClips: { ...draft.videoClips, maxPerTask: Number(e.target.value) } })} className={cn(inputClass, "mt-1.5 font-mono")} />
                    </label>
                    <label className="block max-w-xs">
                      <span className="text-xs text-slate-2">Clip price (× real AWS cost)</span>
                      <input type="number" min={1} max={10} step={0.5} value={draft.videoClips.markupX} onChange={(e) => setDraft({ ...draft, videoClips: { ...draft.videoClips, markupX: Number(e.target.value) } })} className={cn(inputClass, "mt-1.5 font-mono")} />
                    </label>
                    <span className="block text-[11px] text-slate">
                      Real cost per second of video: $0.75 at 540p, $1.50 at 720p. A 5-second 540p clip is ${(3.75 * draft.videoClips.markupX).toFixed(2)} to the customer at this price. Its own line on their balance; Ask-first tasks ask before each clip. Clips are 5 s at 540p unless the customer asks for longer or HD.
                    </span>
                  </fieldset>
                  <fieldset className="space-y-2 rounded-lg border border-line-soft p-3">
                    <legend className="px-1 text-xs font-medium text-slate-2">Customer email (Email and Outreach)</legend>
                    <label className="block">
                      <span className="text-xs text-slate-2">Company name in the footer</span>
                      <input value={draft.outreach.companyName} onChange={(e) => setDraft({ ...draft, outreach: { ...draft.outreach, companyName: e.target.value } })} className={cn(inputClass, "mt-1.5")} />
                    </label>
                    <label className="block">
                      <span className="text-xs text-slate-2">Postal address in the footer (required before anyone can send)</span>
                      <textarea value={draft.outreach.postalAddress} onChange={(e) => setDraft({ ...draft, outreach: { ...draft.outreach, postalAddress: e.target.value } })} className={cn(inputClass, "mt-1.5 min-h-16")} />
                    </label>
                    <div className="grid grid-cols-2 gap-3">
                      <label className="block">
                        <span className="text-xs text-slate-2">Most recipients per campaign</span>
                        <input type="number" min={1} max={50000} value={draft.outreach.maxRecipientsPerCampaign} onChange={(e) => setDraft({ ...draft, outreach: { ...draft.outreach, maxRecipientsPerCampaign: Number(e.target.value) } })} className={cn(inputClass, "mt-1.5 font-mono")} />
                      </label>
                      <label className="block">
                        <span className="text-xs text-slate-2">Most emails per sender per day</span>
                        <input type="number" min={1} max={50000} value={draft.outreach.maxPerSenderPerDay} onChange={(e) => setDraft({ ...draft, outreach: { ...draft.outreach, maxPerSenderPerDay: Number(e.target.value) } })} className={cn(inputClass, "mt-1.5 font-mono")} />
                      </label>
                      <label className="block text-xs text-slate-2">
                        Promotional emails per customer per week
                        <input type="number" min={1} max={20} value={draft.outreach.maxPromoPerCustomerPerWeek ?? 3} onChange={(e) => setDraft({ ...draft, outreach: { ...draft.outreach, maxPromoPerCustomerPerWeek: Number(e.target.value) } })} className={cn(inputClass, "mt-1.5 font-mono")} />
                      </label>
                      <label className="block text-xs text-slate-2">
                        Announcements come from (empty = news@ on the email domain)
                        <input type="email" value={draft.outreach.announcementFrom ?? ""} onChange={(e) => setDraft({ ...draft, outreach: { ...draft.outreach, announcementFrom: e.target.value.trim() } })} placeholder="news@getcodaq.com" className={cn(inputClass, "mt-1.5 font-mono")} />
                      </label>
                    </div>
                    <span className="block text-[11px] text-slate">Every email ends with this name and address. Promotional emails also get an Unsubscribe link, and customers who unsubscribed from a topic (or from all promotional email) are left out. Important notices (super admins only) always arrive.</span>
                  </fieldset>
                  <label className="block max-w-xs">
                    <span className="text-xs font-medium text-slate-2">Long tasks: parts per task</span>
                    <input type="number" min={1} max={6} step={1} value={draft.longTaskParts} onChange={(e) => setDraft({ ...draft, longTaskParts: Number(e.target.value) })} className={cn(inputClass, "mt-1.5 font-mono")} />
                    <span className="mt-1 block text-[11px] text-slate">A task that runs out of time (about 15 minutes) carries on in a new run, up to this many runs in all (a hard limit, fixed when the task starts; lowering it also applies to tasks already running). Each run is reserved and charged like a task and counts toward spending limits. 1 = never continue.</span>
                  </label>
                  <label className="block max-w-xs">
                    <span className="text-xs font-medium text-slate-2">Long tasks: most a task may be charged before another part (USD)</span>
                    <input type="number" min={1} max={500} step={1} value={draft.longTaskMaxUsd} onChange={(e) => setDraft({ ...draft, longTaskMaxUsd: Number(e.target.value) })} className={cn(inputClass, "mt-1.5 font-mono")} />
                    <span className="mt-1 block text-[11px] text-slate">Once all parts of a task together reach this, no further part starts; the work so far is saved and the customer can ask to continue.</span>
                  </label>
                  <fieldset className="space-y-2 rounded-lg border border-line-soft p-3">
                    <legend className="px-1 text-xs font-medium text-slate-2">Regression runs (recorded agent tasks)</legend>
                    {(
                      [
                        ["afterDeploy", "After each deploy that changes the code"],
                        ["scheduled", "On a timer"],
                      ] as const
                    ).map(([k, label]) => (
                      <label key={k} className="block max-w-xs">
                        <span className="text-xs text-slate-2">{label}</span>
                        <select value={draft.regression[k]} onChange={(e) => setDraft({ ...draft, regression: { ...draft.regression, [k]: e.target.value as "off" | "quick" | "full" } })} className={cn(inputClass, "mt-1.5")}>
                          <option value="off">Off</option>
                          <option value="quick">Quick check (cheap, fast tasks)</option>
                          <option value="full">Full suite (every task, incl. full builds)</option>
                        </select>
                      </label>
                    ))}
                    <label className="block max-w-xs">
                      <span className="text-xs text-slate-2">Timer: every (hours)</span>
                      <input type="number" min={6} max={720} step={1} value={draft.regression.everyHours} onChange={(e) => setDraft({ ...draft, regression: { ...draft.regression, everyHours: Number(e.target.value) } })} className={cn(inputClass, "mt-1.5 font-mono")} />
                    </label>
                    <label className="block max-w-xs">
                      <span className="text-xs text-slate-2">Budget per run (USD charged)</span>
                      <input type="number" min={1} max={200} step={1} value={draft.regression.maxUsdPerRun} onChange={(e) => setDraft({ ...draft, regression: { ...draft.regression, maxUsdPerRun: Number(e.target.value) } })} className={cn(inputClass, "mt-1.5 font-mono")} />
                    </label>
                    <label className="flex items-center gap-2 text-xs text-slate-2">
                      <input type="checkbox" checked={draft.regression.retryFailures} onChange={(e) => setDraft({ ...draft, regression: { ...draft.regression, retryFailures: e.target.checked } })} />
                      Run a failed task once more (passing the second time marks it flaky)
                    </label>
                    <span className="block text-[11px] text-slate">
                      Runs use a throwaway test account with test credit, so the charge is real AI cost times the markup. The run stops starting tasks at the budget. A task that passed last time and fails now emails the alert list. Results are in AI operations.
                    </span>
                  </fieldset>
                  <p className="text-[11px] text-slate">Customers pick their own monthly AI limit from these options in Settings → Usage. It&apos;s enforced on the server for every task (including several at once), and AI tasks pause when it&apos;s reached. Free security fixes don&apos;t count.</p>
                </div>
              </Card>

              <Card title="Support">
                <div className="space-y-3 p-4">
                  <label className="block">
                    <span className="text-xs font-medium text-slate-2">Bug report email</span>
                    <input
                      type="email"
                      value={draft.bugReportEmail}
                      onChange={(e) => setDraft({ ...draft, bugReportEmail: e.target.value.trim() })}
                      placeholder="bugs@yourcompany.com"
                      className={cn(inputClass, "mt-1.5")}
                    />
                    <span className="mt-1 block text-[11px] text-slate">Bug reports land in the support inbox and are also emailed here.</span>
                  </label>
                  <label className="block">
                    <span className="text-xs font-medium text-slate-2">Contact form email</span>
                    <input
                      type="email"
                      value={draft.contactEmail ?? ""}
                      onChange={(e) => setDraft({ ...draft, contactEmail: e.target.value.trim() })}
                      placeholder="support@yourcompany.com"
                      className={cn(inputClass, "mt-1.5")}
                    />
                    <span className="mt-1 block text-[11px] text-slate">Messages from the website&apos;s contact form land in the support inbox and are also emailed here.</span>
                  </label>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <label className="block">
                      <span className="text-xs font-medium text-slate-2">Support assistant model</span>
                      <select value={draft.supportModel} onChange={(e) => setDraft({ ...draft, supportModel: e.target.value })} className={cn(inputClass, "mt-1.5")}>
                        {!data.selectableModels.some((m) => m.id === draft.supportModel) && <option value={draft.supportModel}>{draft.supportModel}</option>}
                        {data.selectableModels.map((m) => (
                          <option key={m.id} value={m.id}>
                            {m.label}
                            {m.awaitingAccess ? " (waiting for AWS)" : ""}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="block">
                      <span className="text-xs font-medium text-slate-2">Assistant daily spend cap</span>
                      <div className="mt-1.5 flex items-center gap-2">
                        <span className="text-slate">$</span>
                        <input
                          type="number"
                          min={0}
                          max={1000}
                          step={1}
                          value={draft.supportDailyCapUsd}
                          onChange={(e) => setDraft({ ...draft, supportDailyCapUsd: Number(e.target.value) })}
                          className={cn(inputClass, "font-mono")}
                        />
                      </div>
                    </label>
                  </div>
                  <p className="text-[11px] text-slate">Raw AWS cost per UTC day. Past the cap, the assistant points people to email instead.</p>
                </div>
              </Card>
            </div>

            <Card title="Integrations & service status" actions={<button type="button" className="text-xs text-accent-300 hover:underline" onClick={() => void refresh()}>Check again</button>}>
              <ul className="divide-y divide-line-soft">
                {data.integrations.map((i) => (
                  <li key={i.name} className="px-4 py-3">
                    <div className="flex items-center gap-3">
                      <span className="flex-1 text-white">{i.name}</span>
                      <Pill value={i.status} />
                    </div>
                    {isPayments(i.detail) && (
                      <>
                        <p className="mt-1 text-[11px] text-slate">
                          {i.detail.secretKey
                            ? `API key set · ${i.detail.mode === "live" ? "live mode" : "sandbox (no real charges)"}${i.detail.webhook ? " · webhook connected" : " · webhook not registered"}`
                            : "Not connected yet."}
                        </p>
                        <p className="mt-1 text-[11px] text-slate">Add or replace the key in Payments (Bachs) at the top of this page.</p>
                      </>
                    )}
                    {Array.isArray(i.detail) && (
                      <ul className="mt-2 flex flex-wrap gap-2">
                        {(i.detail as { label: string; access: string }[]).map((d) => (
                          <li key={d.label} className={cn("rounded-md border px-2 py-0.5 text-[11px]", d.access === "available" ? "border-success/30 text-success" : "border-warning/40 text-warning")}>
                            {d.label}: {d.access}
                          </li>
                        ))}
                      </ul>
                    )}
                  </li>
                ))}
                {Boolean(data.newModels?.length) && (
                  <li className="px-4 py-3">
                    <p className="text-white">Models not in Codaq&rsquo;s list</p>
                    <p className="mt-0.5 text-[11px] text-slate">
                      Checked hourly with a real call. A model that answers still needs a label, a verified price and a plan before customers can use it.
                    </p>
                    <ul className="mt-2 flex flex-wrap gap-2">
                      {data.newModels!.map((m) => (
                        <li key={m.id} title={`${m.id} · checked ${new Date(m.checkedAt).toLocaleString()}`} className={cn("rounded-md border px-2 py-0.5 text-[11px]", m.ok ? "border-success/30 text-success" : "border-white/10 text-slate")}>
                          {m.provider ? `${m.provider} ` : ""}{m.name}: {m.ok ? "answers, ready to add" : "not open to this account"}
                        </li>
                      ))}
                    </ul>
                  </li>
                )}
                {data.alarms.map((a) => (
                  <li key={a.name} className="flex items-center gap-3 px-4 py-3">
                    <div className="min-w-0 flex-1">
                      <p className="truncate font-mono text-xs text-white">{a.name}</p>
                      <p className="truncate text-[11px] text-slate">{a.description}</p>
                    </div>
                    <Pill value={a.state} />
                  </li>
                ))}
              </ul>
            </Card>

            <div className="grid gap-4 xl:grid-cols-2">
              <Card title={`Staff accounts (${data.staff.length})`}>
                <Table head={["Email", "Role", "Status", "Added"]} empty={data.staff.length === 0 && "No staff found."} minWidth={520}>
                  {data.staff.map((s) => (
                    <tr key={s.email}>
                      <Td className="text-white">
                        {s.email}
                        {s.email === staff.email && <span className="ml-2 text-[11px] text-slate">(you)</span>}
                      </Td>
                      <Td className="text-xs">{s.role}</Td>
                      <Td>
                        <Pill value={s.enabled ? "active" : "off"} />
                      </Td>
                      <Td className="text-xs text-slate">{when(s.createdAt)}</Td>
                    </tr>
                  ))}
                </Table>
                <p className="border-t border-line-soft px-4 py-2 text-[11px] text-slate">
                  Staff are invited by an AWS administrator (see docs/OPERATIONS.md) and must use an authenticator app. Staff accounts are separate from customer accounts.
                </p>
              </Card>
              <Card title="Role permissions">
                <ul className="divide-y divide-line-soft">
                  {data.permissions.map((p) => (
                    <li key={p.action} className="px-4 py-2.5">
                      <p className="text-slate-2">{p.action}</p>
                      <p className="mt-0.5 text-[11px] text-slate">{p.roles.join(" · ")}</p>
                    </li>
                  ))}
                </ul>
              </Card>
            </div>
          </div>
        )}
      </Loading>

      <ReasonDialog
        open={confirming}
        title="Save platform settings?"
        description="These changes apply to every customer within about 15 seconds. The before and after values are saved to the audit log."
        confirmLabel="Save"
        onClose={() => setConfirming(false)}
        onConfirm={async (reason) => {
          // planModels is owned by Plans & models; leaving it out means the server keeps the stored value.
          // Spend caps are saved from their own card (with their own permissions).
          const { updatedAt: _u, updatedBy: _b, planModels: _p, globalDailyRawCapUsd: _g, freeDailyRawCapUsd: _f, ...config } = draft!;
          await adminApi.saveSettings({ ...config, reason });
          setNotice("Settings saved.");
          await refresh();
        }}
      />
    </Shell>
  );
}

type CapKey = "globalDailyRawCapUsd" | "freeDailyRawCapUsd";

/**
 * Daily AI spend caps. Anyone with cap access can lower them (an emergency brake); only owners and
 * admins can raise them, up to the deployed ceiling. The server enforces the same rules.
 */
function SpendCapsCard({ data, roles, onSaved }: { data: Settings; roles: string[]; onSaved: (message: string) => Promise<void> }) {
  const canLower = can.lowerCaps(roles);
  const canRaise = can.raiseCaps(roles);
  const inForce = { globalDailyRawCapUsd: data.effectiveCaps.globalDailyRawCapMicro / 1e6, freeDailyRawCapUsd: data.effectiveCaps.freeDailyRawCapMicro / 1e6 };
  const defaults = { globalDailyRawCapUsd: data.capDefaults.globalDailyRawCapMicro / 1e6, freeDailyRawCapUsd: data.capDefaults.freeDailyRawCapMicro / 1e6 };
  const ceilings = { globalDailyRawCapUsd: data.capCeilings.globalDailyRawCapMicro / 1e6, freeDailyRawCapUsd: data.capCeilings.freeDailyRawCapMicro / 1e6 };
  const [values, setValues] = useState<Record<CapKey, string>>({ globalDailyRawCapUsd: String(inForce.globalDailyRawCapUsd), freeDailyRawCapUsd: String(inForce.freeDailyRawCapUsd) });
  const [confirming, setConfirming] = useState(false);
  useEffect(() => {
    // Re-seed after a save or refresh (intentional sync to the server values).
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setValues({ globalDailyRawCapUsd: String(data.effectiveCaps.globalDailyRawCapMicro / 1e6), freeDailyRawCapUsd: String(data.effectiveCaps.freeDailyRawCapMicro / 1e6) });
  }, [data.effectiveCaps.globalDailyRawCapMicro, data.effectiveCaps.freeDailyRawCapMicro]);

  const parsed = (k: CapKey) => (values[k].trim() === "" ? defaults[k] : Number(values[k]));
  const keys: CapKey[] = ["globalDailyRawCapUsd", "freeDailyRawCapUsd"];
  const changed = keys.some((k) => parsed(k) !== inForce[k]);
  const raising = keys.some((k) => parsed(k) > inForce[k]);
  const problem = keys
    .map((k) => {
      const v = parsed(k);
      if (!Number.isFinite(v) || v < 0) return "Enter an amount of $0 or more.";
      if (v > ceilings[k]) return `${k === "globalDailyRawCapUsd" ? "All customers" : "Free"} can't go above ${usd(ceilings[k] * 1e6, 0)} a day from here.`;
      if (v > inForce[k] && !canRaise) return "Only an owner or admin can raise a cap. You can lower it.";
      return null;
    })
    .find(Boolean);
  const today = data.capsToday;
  const row = (k: CapKey, label: string, usedMicro: number | undefined) => (
    <label className="block">
      <span className="text-xs font-medium text-slate-2">{label}</span>
      <div className="mt-1.5 flex items-center gap-2">
        <span className="text-slate">$</span>
        <input
          type="number"
          inputMode="decimal"
          min={0}
          step={1}
          max={canRaise ? ceilings[k] : inForce[k]}
          disabled={!canLower}
          value={values[k]}
          placeholder={String(defaults[k])}
          onChange={(e) => setValues((v) => ({ ...v, [k]: e.target.value }))}
          className={cn(inputClass, "font-mono")}
        />
        <span className="shrink-0 text-xs text-slate">/ day</span>
      </div>
      <span className="mt-1 block text-[11px] text-slate">
        In force {usd(inForce[k] * 1e6, 0)}
        {usedMicro != null && <> · used today {usd(usedMicro, 2)} ({inForce[k] > 0 ? Math.round((usedMicro / (inForce[k] * 1e6)) * 100) : 0}%)</>} · default {usd(defaults[k] * 1e6, 0)} · {canRaise ? <>can go up to {usd(ceilings[k] * 1e6, 0)}</> : <>you can lower it</>}
      </span>
    </label>
  );

  return (
    <Card title="Daily AI spend caps">
      <div className="space-y-4 p-4">
        {row("globalDailyRawCapUsd", "All customers (AI cost to Codaq per UTC day)", today?.rawCostMicro)}
        {row("freeDailyRawCapUsd", "Free accounts combined", today?.freeRawCostMicro)}
        <p className="text-[11px] text-slate">
          When a cap is reached, new AI requests pause until midnight UTC. Staff get an alert at 80% and at 100%. Empty a box to go back to the default.
          {!canLower && " Your role can view these caps but not change them."}
        </p>
        {changed && problem && <Alert>{problem}</Alert>}
        {canLower && (
          <div className="flex justify-end gap-2">
            {changed && (
              <button type="button" className="btn-ghost px-3 py-1.5 text-xs" onClick={() => setValues({ globalDailyRawCapUsd: String(inForce.globalDailyRawCapUsd), freeDailyRawCapUsd: String(inForce.freeDailyRawCapUsd) })}>
                Discard
              </button>
            )}
            <button type="button" className="btn-primary px-3 py-1.5 text-xs disabled:opacity-50" disabled={!changed || Boolean(problem)} onClick={() => setConfirming(true)}>
              {raising ? "Raise caps" : "Save caps"}
            </button>
          </div>
        )}
      </div>
      <ReasonDialog
        open={confirming}
        title={raising ? "Raise the daily spend caps?" : "Lower the daily spend caps?"}
        description={
          <>
            All customers {usd(inForce.globalDailyRawCapUsd * 1e6, 0)} → {usd(parsed("globalDailyRawCapUsd") * 1e6, 0)}, Free {usd(inForce.freeDailyRawCapUsd * 1e6, 0)} → {usd(parsed("freeDailyRawCapUsd") * 1e6, 0)}. Applies within about 15 seconds and is saved to the audit log
            {raising ? "; on-call staff are emailed." : "."}
          </>
        }
        confirmLabel={raising ? "Raise caps" : "Lower caps"}
        onClose={() => setConfirming(false)}
        onConfirm={async (reason) => {
          const send = (k: CapKey) => (values[k].trim() === "" || parsed(k) === defaults[k] ? null : parsed(k));
          await adminApi.saveCaps({ globalDailyRawCapUsd: send("globalDailyRawCapUsd"), freeDailyRawCapUsd: send("freeDailyRawCapUsd"), reason });
          await onSaved(raising ? "Spend caps raised." : "Spend caps saved.");
        }}
      />
    </Card>
  );
}

/**
 * Paste the Bachs secret key (super and technical admins; on-call staff are alerted). The server checks it with Bachs, stores it, registers
 * the webhook and stores its signing secret. The key never comes back to the browser.
 */
function ConnectBachs({ connected, onSaved }: { connected: boolean; onSaved: (message: string) => Promise<void> }) {
  const [open, setOpen] = useState(!connected);
  const [key, setKey] = useState("");
  const [confirming, setConfirming] = useState(false);
  const valid = /^sk_(live|sandbox)_[A-Za-z0-9_-]{8,}$/.test(key.trim());
  if (!open) {
    return (
      <button type="button" className="mt-2 text-xs text-accent-300 hover:underline" onClick={() => setOpen(true)}>
        Replace the Bachs key
      </button>
    );
  }
  return (
    <div className="mt-3 space-y-2 rounded-lg border border-line-soft p-3">
      <label className="block text-xs text-slate-2">
        Bachs secret key
        <input
          type="password"
          autoComplete="off"
          spellCheck={false}
          value={key}
          onChange={(e) => setKey(e.target.value)}
          placeholder="sk_live_…"
          className={cn(inputClass, "mt-1.5 font-mono")}
        />
      </label>
      <p className="text-[11px] text-slate">
        In Bachs: Developer Portal → API keys → copy the secret key (live mode for real payments). Saving checks the key with Bachs, connects Codaq&apos;s webhook for you and turns payments on within 5 minutes.
        The key is stored encrypted and is never shown again.
      </p>
      <div className="flex gap-2">
        <button type="button" disabled={!valid} onClick={() => setConfirming(true)} className="rounded-lg bg-accent px-3 py-1.5 text-xs font-medium text-white disabled:opacity-40">
          Connect Bachs
        </button>
        {connected && (
          <button type="button" onClick={() => (setOpen(false), setKey(""))} className="rounded-lg px-3 py-1.5 text-xs text-slate hover:text-white">
            Cancel
          </button>
        )}
      </div>
      <ReasonDialog
        open={confirming}
        title="Connect Bachs?"
        description="Codaq will take payments into the Bachs account this key belongs to. The change is written to the audit log (only the key's last 4 characters) and on-call staff get an email alert."
        confirmLabel="Connect"
        onClose={() => setConfirming(false)}
        onConfirm={async (reason) => {
          // Errors (wrong key, missing permission) are shown in the dialog.
          const r = await adminApi.connectBachs({ secretKey: key.trim(), reason });
          setKey("");
          setOpen(false);
          const missing = r.webhook.missingEvents.length ? ` Add these webhook events in Bachs: ${r.webhook.missingEvents.join(", ")}.` : "";
          await onSaved(`Bachs connected (${r.mode}, key ending ${r.keyEnding}); webhook ${r.webhook.action}. Payments are on within ${r.activeWithinMinutes} minutes.${missing}`);
        }}
      />
    </div>
  );
}

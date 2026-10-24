"use client";

import { useEffect, useState } from "react";
import { BILLING_CURRENCIES, type BillingCurrency } from "@codaq/core";
import { Alert, cn } from "@codaq/ui";
import { Shell } from "@/components/shell";
import { useStaff } from "@/components/staff-session";
import { Card, ErrorNote, inputClass, Loading, Pill, ReasonDialog, Table, Td, usd, useLoad, when } from "@/components/ui";
import { adminApi, can, type PlatformConfig } from "@/lib/admin-api";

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

const isPaystack = (d: unknown): d is { secretKey: boolean; mode: "live" | "test" | null } => typeof d === "object" && d !== null && "secretKey" in d;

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
          : null;
  const capInput = (key: "globalDailyRawCapUsd" | "freeDailyRawCapUsd", hardMicro: number, label: string) => (
    <label className="block">
      <span className="text-xs font-medium text-slate-2">{label}</span>
      <div className="mt-1.5 flex items-center gap-2">
        <span className="text-slate">$</span>
        <input
          type="number"
          min={0}
          step={1}
          max={hardMicro / 1e6}
          value={draft?.[key] ?? ""}
          placeholder={String(hardMicro / 1e6)}
          onChange={(e) => setDraft((d) => d && { ...d, [key]: e.target.value === "" ? null : Number(e.target.value) })}
          className={cn(inputClass, "font-mono")}
        />
      </div>
      <span className="mt-1 block text-[11px] text-slate">Deployed hard cap {usd(hardMicro, 0)}/day. You can only lower it here; leave empty to use the hard cap.</span>
    </label>
  );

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
                    {draft.markupX < draft.minMarkupX && (
                      <p className="text-[11px] text-danger">Markup is below the margin floor. Saving will be rejected — raise the markup or lower the floor.</p>
                    )}
                    <p className="text-[11px] text-slate">
                      Applied to AI tokens, sandbox and workspace time. Allowed range {data.markupBounds.min}×–{data.markupBounds.max}×. The floor is a hard lower bound — a charge can never fall below it, and nothing is ever sold below raw cost ({data.markupBounds.min}×).
                      A change only affects generations and runs that <span className="text-slate-2">start after</span> it is saved — tasks already running keep the rate they began with, so a customer is never re-priced mid-build.
                    </p>
                  </div>
                </Card>

                <Card title="Daily AI spend caps">
                  <div className="space-y-4 p-4">
                    {capInput("globalDailyRawCapUsd", data.hardCaps.globalDailyRawCapMicro, "All customers (raw AWS cost per UTC day)")}
                    {capInput("freeDailyRawCapUsd", data.hardCaps.freeDailyRawCapMicro, "Free tier (raw AWS cost per UTC day)")}
                    <p className="text-[11px] text-slate">
                      In force now: all customers {usd(data.effectiveCaps.globalDailyRawCapMicro, 0)} · free tier {usd(data.effectiveCaps.freeDailyRawCapMicro, 0)}
                    </p>
                  </div>
                </Card>
              </div>
            </div>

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
                  <p className="text-[11px] text-slate">Prices are set in USD; customers are charged in this currency at this rate. The currency must be enabled on your Paystack account.</p>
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
                    {isPaystack(i.detail) && (
                      <p className="mt-1 text-[11px] text-slate">
                        {i.detail.secretKey ? `Secret key set · ${i.detail.mode === "live" ? "live mode" : "test mode (no real charges)"}` : "No secret key: add paystackSecretKey to the app secret."}
                      </p>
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
          const { updatedAt: _u, updatedBy: _b, planModels: _p, ...config } = draft!;
          await adminApi.saveSettings({ ...config, reason });
          setNotice("Settings saved.");
          await refresh();
        }}
      />
    </Shell>
  );
}

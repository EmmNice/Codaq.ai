"use client";

import { useEffect, useMemo, useState } from "react";
import { Loader2 } from "lucide-react";
import { Alert, cn } from "@codaq/ui";
import { Shell } from "@/components/shell";
import { useStaff } from "@/components/staff-session";
import { Card, ErrorNote, inputClass, Loading, Pill, RefreshButton, Table, Td, ago, num, usd, useLoad } from "@/components/ui";
import { adminApi, can, type Plan, type PlanChange } from "@/lib/admin-api";

type Matrix = Record<Plan, string[]>;
const PLANS: Plan[] = ["FREE", "PAYG", "PRO", "SCALE", "TEAM"];

/** Per-plan added/removed model labels between two matrices. */
function diff(from: Matrix, to: Matrix, label: (id: string) => string, planName: (p: Plan) => string): PlanChange[] {
  return PLANS.map((p) => ({
    planName: planName(p),
    added: to[p].filter((m) => !from[p].includes(m)).map(label),
    removed: from[p].filter((m) => !to[p].includes(m)).map(label),
  })).filter((c) => c.added.length || c.removed.length);
}

export default function PlansPage() {
  const { staff } = useStaff();
  const allowed = can.has(staff.role, ["plans:write", "billing:read", "ai:read"]);
  const canWrite = can.writePlans(staff.role);
  const { data, error, loading, refresh } = useLoad(() => (allowed ? adminApi.plans() : Promise.resolve(null)), [allowed]);
  const [draft, setDraft] = useState<Matrix | null>(null);
  const [reason, setReason] = useState("");
  const [notify, setNotify] = useState(true);
  const [busy, setBusy] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const current = useMemo(() => (data ? (Object.fromEntries(data.plans.map((p) => [p.id, p.models])) as Matrix) : null), [data]);
  useEffect(() => {
    // Seed the editable draft from the server (intentional sync to `data`).
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (current) setDraft(current);
  }, [current]);

  if (!allowed) {
    return (
      <Shell title="Plans & models">
        <Alert kind="info">Your role doesn&apos;t include plans and models.</Alert>
      </Shell>
    );
  }

  const label = (id: string) => data?.models.find((m) => m.id === id)?.label ?? id;
  const planName = (p: Plan) => data?.plans.find((x) => x.id === p)?.name ?? p;
  const changes = current && draft ? diff(current, draft, label, planName) : [];
  const dirty = changes.length > 0;
  const toggle = (plan: Plan, id: string, on: boolean) => setDraft((d) => d && { ...d, [plan]: on ? [...d[plan], id] : d[plan].filter((m) => m !== id) });

  const save = async () => {
    if (!draft) return;
    setBusy(true);
    setSaveError(null);
    try {
      const r = await adminApi.savePlanModels({ planModels: draft, notifyCustomers: notify, reason: reason.trim() });
      setNotice(r.broadcast ? "Saved. Customers are being emailed about the change." : "Saved. Customers were not emailed.");
      setReason("");
      await refresh();
    } catch (e) {
      setSaveError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Shell title="Plans & models" actions={<RefreshButton onClick={() => void refresh()} loading={loading} />}>
      <ErrorNote error={error} />
      <Loading show={!data && loading}>
        {data && draft && (
          <div className="space-y-4 sm:space-y-6">
            {notice && <Alert kind="success">{notice}</Alert>}
            <p className="text-xs text-slate-2">
              Which AI models each plan includes. Changes apply to new requests within seconds.{" "}
              {data.usingDefaults ? "Currently using the built-in defaults." : "Customised from the defaults."}
            </p>

            <Card title="Models per plan">
              <Table head={["Model", ...data.plans.map((p) => `${p.name}${p.priceMicro ? ` · ${usd(p.priceMicro, 0)}` : ""}`)]} minWidth={720}>
                {data.models.map((m) => (
                  <tr key={m.id} className={cn(m.disabled && "opacity-60")}>
                    <Td>
                      <p className="text-white">{m.label}</p>
                      <p className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] text-slate">
                        {m.provider} · {m.tier}
                        {m.awaitingAccess && <span className="rounded border border-warning/40 px-1.5 text-warning">waiting for AWS</span>}
                        {m.disabled && <span className="rounded border border-danger/40 px-1.5 text-danger">switched off</span>}
                      </p>
                    </Td>
                    {data.plans.map((p) => {
                      const on = draft[p.id].includes(m.id);
                      const changed = on !== current![p.id].includes(m.id);
                      return (
                        <Td key={p.id} className={cn(changed && "bg-accent/[0.06]")}>
                          <input
                            type="checkbox"
                            className="size-4 accent-accent"
                            checked={on}
                            disabled={!canWrite || busy}
                            aria-label={`${m.label} on ${p.name}`}
                            onChange={(e) => toggle(p.id, m.id, e.target.checked)}
                          />
                        </Td>
                      );
                    })}
                  </tr>
                ))}
              </Table>
              <p className="border-t border-line-soft px-4 py-2 text-[11px] text-slate">
                Free has no building agent; models there are chat only. &ldquo;Waiting for AWS&rdquo; models can be added now; customers see them once AWS enables access. Switched-off models (Platform settings) stay hidden whatever the plan.
              </p>
            </Card>

            {canWrite ? (
              <div className="grid gap-4 xl:grid-cols-2">
                <Card title={dirty ? `Changes (${changes.length} plan${changes.length === 1 ? "" : "s"})` : "Changes"}>
                  {dirty ? (
                    <ul className="divide-y divide-line-soft">
                      {changes.map((c) => (
                        <li key={c.planName} className="px-4 py-3 text-xs">
                          <p className="font-medium text-white">{c.planName}</p>
                          {c.added.length > 0 && <p className="mt-1 text-success">+ {c.added.join(", ")}</p>}
                          {c.removed.length > 0 && <p className="mt-1 text-danger">− {c.removed.join(", ")}</p>}
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="px-4 py-6 text-center text-xs text-slate">Tick or untick models above to change a plan.</p>
                  )}
                </Card>
                <Card title="Save">
                  <div className="space-y-3 p-4">
                    {saveError && <Alert>{saveError}</Alert>}
                    <label className="block">
                      <span className="text-xs font-medium text-slate-2">Reason (required, saved to the audit log)</span>
                      <textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={2} maxLength={500} className={cn(inputClass, "mt-1.5")} placeholder="e.g. Adding the new Sonnet to Pro" />
                    </label>
                    <label className="flex items-center gap-2 text-xs text-slate-2">
                      <input type="checkbox" checked={notify} onChange={(e) => setNotify(e.target.checked)} /> Email every customer about this change
                    </label>
                    <div className="flex flex-wrap gap-2">
                      <button type="button" disabled={!dirty || busy || reason.trim().length < 3} onClick={() => void save()} className="btn-primary px-4 py-2 text-xs disabled:opacity-50">
                        {busy && <Loader2 className="size-3.5 animate-spin" />} Save
                      </button>
                      {dirty && (
                        <button type="button" disabled={busy} onClick={() => setDraft(current)} className="btn-ghost px-3 py-2 text-xs">
                          Discard
                        </button>
                      )}
                      <button type="button" disabled={busy} onClick={() => setDraft(data.defaults)} className="btn-ghost px-3 py-2 text-xs">
                        Reset to defaults
                      </button>
                    </div>
                    <p className="text-[11px] text-slate">Reset only fills in the defaults above; nothing changes until you save.</p>
                  </div>
                </Card>
              </div>
            ) : (
              <p className="text-[11px] text-slate">Read-only: your role can view plans but not change them.</p>
            )}

            <Card title="Recent announcements">
              <Table head={["When", "Changes", "By", "Status", "Sent", "Skipped", "Failed"]} empty={data.broadcasts.length === 0 && "No plan changes have been announced yet."} minWidth={760}>
                {data.broadcasts.map((b) => (
                  <tr key={b.id}>
                    <Td className="text-xs whitespace-nowrap text-slate">{ago(b.createdAt)}</Td>
                    <Td className="max-w-sm text-xs text-slate-2">
                      {b.changes.map((c) => [c.planName, c.added.length ? `+${c.added.join(", ")}` : "", c.removed.length ? `−${c.removed.join(", ")}` : ""].filter(Boolean).join(" ")).join(" · ")}
                    </Td>
                    <Td className="text-xs">{b.createdBy}</Td>
                    <Td>
                      <Pill value={b.status} />
                    </Td>
                    <Td mono>{num(b.sent)}</Td>
                    <Td mono>{num(b.skipped)}</Td>
                    <Td mono className={b.failed ? "text-danger" : undefined}>
                      {num(b.failed)}
                    </Td>
                  </tr>
                ))}
              </Table>
            </Card>
          </div>
        )}
      </Loading>
    </Shell>
  );
}

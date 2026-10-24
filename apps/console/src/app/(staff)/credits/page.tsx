"use client";

import { useMemo, useState } from "react";
import { Alert, cn } from "@codaq/ui";
import { Shell } from "@/components/shell";
import { useStaff } from "@/components/staff-session";
import { Card, ErrorNote, inputClass, Loading, Pill, ReasonDialog, Table, Tabs, Td, usd, useLoad, when } from "@/components/ui";
import { adminApi, can, type CreditRequest, type CreditRequestStatus } from "@/lib/admin-api";

const STATUSES: { id: CreditRequestStatus | "all"; label: string }[] = [
  { id: "pending", label: "Pending" },
  { id: "approved", label: "Approved" },
  { id: "rejected", label: "Rejected" },
  { id: "expired", label: "Expired" },
  { id: "revoked", label: "Revoked" },
  { id: "all", label: "All" },
];

const defaultExpiry = () => {
  const d = new Date(Date.now() + 30 * 86_400_000);
  return d.toISOString().slice(0, 10);
};

export default function CreditsPage() {
  const { staff } = useStaff();
  const allowed = can.creditAlloc(staff.role);
  const [tab, setTab] = useState<CreditRequestStatus | "all">("pending");
  const { data, error, loading, refresh } = useLoad(
    () => (allowed ? adminApi.creditRequests(tab === "all" ? {} : { status: tab }) : Promise.resolve(null)),
    [allowed, tab],
  );

  const [form, setForm] = useState({ targetSub: "", amountUsd: "", reason: "", expiresAt: defaultExpiry() });
  const [formError, setFormError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [action, setAction] = useState<{ id: string; kind: "approve" | "reject" | "revoke" } | null>(null);
  // Earliest allowed expiry = tomorrow; intentionally derived from the current clock.
  // eslint-disable-next-line react-hooks/purity
  const minExpiry = useMemo(() => new Date(Date.now() + 86_400_000).toISOString().slice(0, 10), []);

  if (!allowed) {
    return (
      <Shell title="Credit allocations">
        <Alert kind="info">Credit allocation requires the ADMIN role.</Alert>
      </Shell>
    );
  }

  const submit = async () => {
    setFormError(null);
    const amountUsd = Number(form.amountUsd);
    if (!form.targetSub.trim()) return setFormError("Enter the customer ID (cdq_…) or the customer's email.");
    if (!(amountUsd > 0)) return setFormError("Enter an amount greater than $0.");
    if (!form.reason.trim() || form.reason.trim().length < 3) return setFormError("A reason of at least 3 characters is required.");
    if (!form.expiresAt) return setFormError("An expiration date is required.");
    setBusy(true);
    try {
      await adminApi.createCreditRequest({
        targetSub: form.targetSub.trim(),
        amountUsd,
        reason: form.reason.trim(),
        expiresAt: new Date(`${form.expiresAt}T23:59:59Z`).toISOString(),
      });
      setForm({ targetSub: "", amountUsd: "", reason: "", expiresAt: defaultExpiry() });
      setNotice("Request created. A different admin must approve it before credits are issued.");
      await refresh();
    } catch (e) {
      setFormError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const dialogFor = (r: CreditRequest, kind: "approve" | "reject" | "revoke") => {
    const isMine = r.requestedBySub === staff.sub;
    return {
      title:
        kind === "approve" ? `Approve ${usd(r.amountMicro)} for ${r.targetEmail ?? r.targetSub}?`
        : kind === "reject" ? "Reject this credit request?"
        : `Revoke ${usd(r.amountMicro)} allocation?`,
      description:
        kind === "approve" ? (isMine ? "You created this request, so you cannot approve it — four-eyes requires a different admin." : "This issues the credit to the customer's balance immediately. The action is recorded in the audit log.")
        : kind === "reject" ? "The request is declined and no credit is issued."
        : "Any unspent portion of this allocation is clawed back from the customer's balance (never below zero). Recorded in the audit log.",
      danger: kind !== "approve",
      confirmLabel: kind === "approve" ? "Approve & issue" : kind === "reject" ? "Reject" : "Revoke",
    };
  };

  const run = async (reason: string) => {
    if (!action) return;
    const { id, kind } = action;
    if (kind === "approve") await adminApi.approveCredit(id, reason);
    else if (kind === "reject") await adminApi.rejectCredit(id, reason);
    else await adminApi.revokeCredit(id, reason);
    setNotice(`Request ${kind}d.`);
    await refresh();
  };

  const current = data?.requests.find((r) => r.id === action?.id);

  return (
    <Shell title="Credit allocations">
      <ErrorNote error={error} />
      <div className="space-y-4 sm:space-y-6">
        {notice && <Alert kind="success">{notice}</Alert>}

        <Card title="Request a credit allocation (Four-Eyes)">
          <div className="space-y-3 p-4">
            <p className="text-[11px] text-slate">
              Every allocation needs a second, different admin to approve it before credits are issued. You cannot approve your own request. The expiration is mandatory — unspent credit is reclaimed when it expires.
            </p>
            {formError && <Alert kind="error">{formError}</Alert>}
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="block">
                <span className="text-xs font-medium text-slate-2">Customer ID or email</span>
                <input value={form.targetSub} onChange={(e) => setForm({ ...form, targetSub: e.target.value })} placeholder="cdq_7Kp4N9xQ2mR8 or name@example.com" className={cn(inputClass, "mt-1.5 font-mono")} />
              </label>
              <label className="block">
                <span className="text-xs font-medium text-slate-2">Amount (USD)</span>
                <input type="number" min={0.01} step={0.01} max={1000} value={form.amountUsd} onChange={(e) => setForm({ ...form, amountUsd: e.target.value })} className={cn(inputClass, "mt-1.5 font-mono")} />
              </label>
              <label className="block">
                <span className="text-xs font-medium text-slate-2">Expires on</span>
                <input type="date" min={minExpiry} value={form.expiresAt} onChange={(e) => setForm({ ...form, expiresAt: e.target.value })} className={cn(inputClass, "mt-1.5")} />
              </label>
              <label className="block">
                <span className="text-xs font-medium text-slate-2">Reason</span>
                <input value={form.reason} maxLength={500} onChange={(e) => setForm({ ...form, reason: e.target.value })} placeholder="Why these credits are granted" className={cn(inputClass, "mt-1.5")} />
              </label>
            </div>
            <button type="button" disabled={busy} onClick={submit} className="btn-primary px-4 py-2 text-xs disabled:opacity-50">
              {busy ? "Submitting…" : "Submit request"}
            </button>
          </div>
        </Card>

        <div className="flex items-center justify-between gap-3">
          <Tabs value={tab} options={STATUSES} onChange={setTab} />
          <button type="button" className="text-xs text-accent-300 hover:underline" onClick={() => void refresh()}>Refresh</button>
        </div>

        <Loading show={!data && loading}>
          {data && (
            <Card title={`${STATUSES.find((s) => s.id === tab)?.label} requests`}>
              <Table head={["Recipient", "Amount", "Status", "Requested by", "Approved/Decided by", "Expires", "Reason", ""]} empty={data.requests.length === 0 && "No requests."} minWidth={1040}>
                {data.requests.map((r) => {
                  const isMine = r.requestedBySub === staff.sub;
                  return (
                    <tr key={r.id}>
                      <Td className="text-white">{r.targetEmail ?? r.targetSub}</Td>
                      <Td className="font-mono">{usd(r.amountMicro)}{r.reclaimedMicro ? <span className="text-[11px] text-slate"> (−{usd(r.reclaimedMicro)})</span> : null}</Td>
                      <Td><Pill value={r.status} /></Td>
                      <Td className="text-xs">{r.requestedByEmail}{isMine && <span className="ml-1 text-[11px] text-slate">(you)</span>}</Td>
                      <Td className="text-xs text-slate">{r.approvedByEmail ?? r.rejectedByEmail ?? r.revokedByEmail ?? "—"}</Td>
                      <Td className="text-xs text-slate">{when(r.expiresAt)}</Td>
                      <Td className="max-w-[220px] truncate text-xs text-slate" title={r.reason}>{r.reason}</Td>
                      <Td>
                        <div className="flex justify-end gap-1.5">
                          {r.status === "pending" && (
                            <>
                              <button
                                type="button"
                                disabled={isMine}
                                title={isMine ? "You created this request — a different admin must approve it" : undefined}
                                onClick={() => setAction({ id: r.id, kind: "approve" })}
                                className="rounded-md border border-success/40 px-2 py-1 text-[11px] text-success hover:bg-success/10 disabled:cursor-not-allowed disabled:opacity-40"
                              >
                                Approve
                              </button>
                              <button type="button" onClick={() => setAction({ id: r.id, kind: "reject" })} className="rounded-md border border-line px-2 py-1 text-[11px] text-slate-2 hover:bg-line/40">
                                Reject
                              </button>
                            </>
                          )}
                          {r.status === "approved" && (
                            <button type="button" onClick={() => setAction({ id: r.id, kind: "revoke" })} className="rounded-md border border-danger/40 px-2 py-1 text-[11px] text-danger hover:bg-danger/10">
                              Revoke
                            </button>
                          )}
                        </div>
                      </Td>
                    </tr>
                  );
                })}
              </Table>
            </Card>
          )}
        </Loading>
      </div>

      <ReasonDialog
        open={Boolean(action && current)}
        title={current && action ? dialogFor(current, action.kind).title : ""}
        description={current && action ? dialogFor(current, action.kind).description : ""}
        confirmLabel={current && action ? dialogFor(current, action.kind).confirmLabel : "Confirm"}
        danger={current && action ? dialogFor(current, action.kind).danger : false}
        onClose={() => setAction(null)}
        onConfirm={run}
      />
    </Shell>
  );
}

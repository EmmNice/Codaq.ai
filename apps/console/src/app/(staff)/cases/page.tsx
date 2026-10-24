"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Loader2, Plus } from "lucide-react";
import { Alert, cn } from "@codaq/ui";
import { Shell } from "@/components/shell";
import { useStaff } from "@/components/staff-session";
import { Card, ErrorNote, inputClass, LoadMore, Pill, RefreshButton, Table, Tabs, Td, ago, usePaged } from "@/components/ui";
import { SEVERITIES, Severity } from "@/components/cases";
import { adminApi, can, type Case, type CaseSeverity, type CaseStatus } from "@/lib/admin-api";

const TABS: { id: CaseStatus | "all"; label: string }[] = [
  { id: "open", label: "Open" },
  { id: "investigating", label: "Investigating" },
  { id: "solved", label: "Solved" },
  { id: "all", label: "All" },
];

export default function CasesPage() {
  const { staff } = useStaff();
  const allowed = can.readCases(staff.role);
  const canWrite = can.writeCases(staff.role);
  const [tab, setTab] = useState<CaseStatus | "all">("open");
  const [creating, setCreating] = useState(false);
  const { items, cursor, error, loading, reload, more } = usePaged<Case>(
    async (c) => {
      if (!allowed) return { items: [], cursor: null };
      const r = await adminApi.cases({ status: tab, cursor: c });
      return { items: r.cases, cursor: r.cursor };
    },
    [allowed, tab],
  );

  if (!allowed) {
    return (
      <Shell title="Cases">
        <Alert kind="info">Your role doesn&apos;t include cases.</Alert>
      </Shell>
    );
  }

  return (
    <Shell
      title="Cases"
      actions={
        <>
          <RefreshButton onClick={() => void reload()} loading={loading} />
          {canWrite && !creating && (
            <button type="button" className="btn-primary px-3 py-1.5 text-xs" onClick={() => setCreating(true)}>
              <Plus className="size-3.5" /> New case
            </button>
          )}
        </>
      }
    >
      <ErrorNote error={error} />
      <div className="space-y-4">
        <p className="text-xs text-slate-2">Investigations that outlive a single ticket: a bug several customers hit, an incident, a billing problem.</p>
        {creating && <NewCase onCancel={() => setCreating(false)} />}
        <Tabs value={tab} options={TABS} onChange={setTab} />
        <Card>
          <Table head={["Ref", "Title", "Severity", "Status", "Assignee", "Customers", "Updated"]} empty={!loading && items.length === 0 && "No cases here."} minWidth={900}>
            {items.map((c) => (
              <tr key={c.id} className="hover:bg-white/[0.02]">
                <Td mono>
                  <Link href={`/cases/view?id=${encodeURIComponent(c.id)}`} className="text-accent-300 hover:underline">
                    #{c.ref}
                  </Link>
                </Td>
                <Td className="max-w-[320px]">
                  <Link href={`/cases/view?id=${encodeURIComponent(c.id)}`} className="block truncate text-white hover:text-accent-300">
                    {c.title}
                  </Link>
                  {c.tickets.length > 0 && <p className="text-[11px] text-slate">{c.tickets.length} linked ticket{c.tickets.length === 1 ? "" : "s"}</p>}
                </Td>
                <Td>
                  <Severity value={c.severity} />
                </Td>
                <Td>
                  <Pill value={c.status} />
                </Td>
                <Td className="text-xs">{c.assignee ?? <span className="text-slate">Unassigned</span>}</Td>
                <Td className="max-w-[200px] truncate text-xs">{c.customers.map((x) => x.customerId ?? x.email).join(", ") || <span className="text-slate">—</span>}</Td>
                <Td className="text-xs whitespace-nowrap text-slate">{ago(c.updatedAt)}</Td>
              </tr>
            ))}
          </Table>
          <LoadMore cursor={cursor} loading={loading} onClick={() => void more()} />
        </Card>
      </div>
    </Shell>
  );
}

function NewCase({ onCancel }: { onCancel: () => void }) {
  const router = useRouter();
  const [form, setForm] = useState({ title: "", description: "", severity: "medium" as CaseSeverity, customer: "", ticketId: "" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const valid = form.title.trim().length >= 4 && form.description.trim().length >= 4;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const { case: c } = await adminApi.createCase({
        title: form.title.trim(),
        description: form.description.trim(),
        severity: form.severity,
        customer: form.customer.trim() || undefined,
        ticketId: form.ticketId.trim() || undefined,
      });
      router.push(`/cases/view?id=${encodeURIComponent(c.id)}`);
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  };

  return (
    <Card title="New case">
      <form className="space-y-3 p-4" onSubmit={submit}>
        {error && <Alert>{error}</Alert>}
        <div className="grid gap-3 sm:grid-cols-[1fr_180px]">
          <label className="block">
            <span className="text-xs font-medium text-slate-2">Title</span>
            <input value={form.title} maxLength={160} onChange={(e) => setForm({ ...form, title: e.target.value })} className={cn(inputClass, "mt-1.5")} placeholder="e.g. Preview fails for Go projects" />
          </label>
          <label className="block">
            <span className="text-xs font-medium text-slate-2">Severity</span>
            <select value={form.severity} onChange={(e) => setForm({ ...form, severity: e.target.value as CaseSeverity })} className={cn(inputClass, "mt-1.5 capitalize")}>
              {SEVERITIES.map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </select>
          </label>
        </div>
        <label className="block">
          <span className="text-xs font-medium text-slate-2">What&apos;s happening</span>
          <textarea value={form.description} rows={4} maxLength={8000} onChange={(e) => setForm({ ...form, description: e.target.value })} className={cn(inputClass, "mt-1.5 resize-y")} />
        </label>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="block">
            <span className="text-xs font-medium text-slate-2">Customer ID or email (optional)</span>
            <input value={form.customer} onChange={(e) => setForm({ ...form, customer: e.target.value })} className={cn(inputClass, "mt-1.5 font-mono")} placeholder="cdq_… or name@example.com" />
          </label>
          <label className="block">
            <span className="text-xs font-medium text-slate-2">Support ticket ID (optional)</span>
            <input value={form.ticketId} maxLength={64} onChange={(e) => setForm({ ...form, ticketId: e.target.value })} className={cn(inputClass, "mt-1.5 font-mono")} />
          </label>
        </div>
        <div className="flex justify-end gap-2">
          <button type="button" className="btn-ghost px-3 py-2 text-xs" onClick={onCancel} disabled={busy}>
            Cancel
          </button>
          <button type="submit" className="btn-primary px-4 py-2 text-xs disabled:opacity-50" disabled={busy || !valid}>
            {busy && <Loader2 className="size-3.5 animate-spin" />} Open case
          </button>
        </div>
      </form>
    </Card>
  );
}

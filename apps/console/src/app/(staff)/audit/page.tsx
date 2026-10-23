"use client";

import { useCallback, useEffect, useState } from "react";
import { Alert, Spinner } from "@codaq/ui";
import { Card, Shell } from "@/components/shell";
import { useStaff } from "@/components/staff-session";
import { adminApi, can, type AuditEntry } from "@/lib/admin-api";

const today = () => new Date().toISOString().slice(0, 10);

export default function AuditPage() {
  const { staff } = useStaff();
  const [day, setDay] = useState(today());
  const [entries, setEntries] = useState<AuditEntry[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async (d: string, c?: string) => {
    setLoading(true);
    try {
      const r = await adminApi.audit({ day: d, cursor: c });
      setEntries((prev) => (c ? [...prev, ...r.entries] : r.entries));
      setCursor(r.cursor);
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!can.audit(staff.role)) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load(day);
  }, [day, load, staff.role]);

  if (!can.audit(staff.role)) {
    return (
      <Shell title="Audit log">
        <Alert kind="info">The audit log requires the ADMIN role.</Alert>
      </Shell>
    );
  }

  return (
    <Shell
      title="Audit log"
      actions={
        <input type="date" value={day} max={today()} onChange={(e) => e.target.value && setDay(e.target.value)} aria-label="Day"
          className="rounded-lg border border-line bg-obsidian px-3 py-1.5 text-xs text-white outline-none focus:border-pink/60 [color-scheme:dark]" />
      }
    >
      {error && <Alert>{error}</Alert>}
      <Card>
        <div className="overflow-x-auto">
        <table className="min-w-[560px] w-full text-left">
          <thead className="text-xs text-slate">
            <tr className="border-b border-line-soft">
              <th className="px-4 py-2.5 font-medium">Time (UTC)</th>
              <th className="px-4 py-2.5 font-medium">Actor</th>
              <th className="px-4 py-2.5 font-medium">Action</th>
              <th className="px-4 py-2.5 font-medium">Target</th>
              <th className="px-4 py-2.5 font-medium">Details</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line-soft text-xs text-slate-2">
            {!loading && entries.length === 0 && (
              <tr>
                <td colSpan={5} className="px-4 py-12 text-center text-slate">
                  No audit events on {day}.
                </td>
              </tr>
            )}
            {entries.map((e) => (
              <tr key={e.SK}>
                <td className="px-4 py-2 font-mono whitespace-nowrap">{e.createdAt.slice(11, 19)}</td>
                <td className="px-4 py-2 font-mono">{String(e.details?.staffEmail ?? e.actor)}</td>
                <td className="px-4 py-2 text-white">{e.action}</td>
                <td className="px-4 py-2 font-mono">{e.target ? `${e.target.slice(0, 18)}${e.target.length > 18 ? "…" : ""}` : "—"}</td>
                <td className="max-w-md truncate px-4 py-2 font-mono text-[11px] text-slate" title={JSON.stringify(e.details)}>
                  {JSON.stringify(e.details ?? {})}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        </div>
        <div className="flex justify-center border-t border-line-soft p-3">
          {loading ? <Spinner /> : cursor ? <button type="button" className="btn-ghost text-xs" onClick={() => void load(day, cursor)}>Load more</button> : <span className="text-xs text-slate">{entries.length} events</span>}
        </div>
      </Card>
    </Shell>
  );
}

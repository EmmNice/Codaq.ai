"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { Alert, cn, Spinner } from "@codaq/ui";
import { Card, Shell, StatusPill } from "@/components/shell";
import { useStaff } from "@/components/staff-session";
import { adminApi, can, type FraudAlert } from "@/lib/admin-api";

const KIND_LABEL: Record<string, string> = {
  PROMPT_RATE: "Prompt flood (>10/min)",
  SIGNUP_IP_RATE: "Sign-up burst from one IP",
  LOOP_BREAKER: "AI fix loop stopped",
  DUPLICATE_EMAIL: "Duplicate email",
  DISPOSABLE_EMAIL: "Disposable email",
};

export default function FraudPage() {
  const { staff } = useStaff();
  const [status, setStatus] = useState<"OPEN" | "RESOLVED" | "ALL">("OPEN");
  const [alerts, setAlerts] = useState<FraudAlert[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async (s: typeof status) => {
    setLoading(true);
    try {
      setAlerts((await adminApi.fraud({ status: s })).alerts);
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load(status);
  }, [load, status]);

  async function resolve(a: FraudAlert) {
    const reason = prompt("Resolution note (saved to the audit log):");
    if (!reason || reason.trim().length < 3) return;
    try {
      await adminApi.resolveFraud(a.id, reason.trim());
      await load(status);
    } catch (e) {
      setError((e as Error).message);
    }
  }

  return (
    <Shell
      title="FraudShield"
      actions={
        <div className="flex rounded-lg border border-line-soft bg-obsidian p-0.5 text-xs" role="tablist">
          {(["OPEN", "RESOLVED", "ALL"] as const).map((s) => (
            <button key={s} type="button" role="tab" aria-selected={status === s} onClick={() => setStatus(s)}
              className={cn("rounded-md px-3 py-1 transition", status === s ? "bg-white/[0.08] text-white" : "text-slate hover:text-white")}>
              {s.toLowerCase()}
            </button>
          ))}
        </div>
      }
    >
      {error && <Alert>{error}</Alert>}
      <Card className="mt-0">
        {loading ? (
          <div className="flex justify-center py-16">
            <Spinner />
          </div>
        ) : (
          <div className="overflow-x-auto">
          <table className="min-w-[560px] w-full text-left">
            <thead className="text-xs text-slate">
              <tr className="border-b border-line-soft">
                <th className="px-4 py-2.5 font-medium">When</th>
                <th className="px-4 py-2.5 font-medium">Signal</th>
                <th className="px-4 py-2.5 font-medium">Subject</th>
                <th className="px-4 py-2.5 font-medium">Details</th>
                <th className="px-4 py-2.5 font-medium">Status</th>
                <th className="px-4 py-2.5" />
              </tr>
            </thead>
            <tbody className="divide-y divide-line-soft text-slate-2">
              {alerts.length === 0 && (
                <tr>
                  <td colSpan={6} className="px-4 py-12 text-center text-slate">
                    No {status === "ALL" ? "" : status.toLowerCase()} alerts.
                  </td>
                </tr>
              )}
              {alerts.map((a) => (
                <tr key={a.id}>
                  <td className="px-4 py-2.5 text-xs whitespace-nowrap">{new Date(a.createdAt).toLocaleString()}</td>
                  <td className="px-4 py-2.5 text-white">{KIND_LABEL[a.kind] ?? a.kind}</td>
                  <td className="px-4 py-2.5 font-mono text-xs">
                    {a.sub ? (
                      <Link href={`/users/view?sub=${encodeURIComponent(a.sub)}`} className="text-pink hover:underline">
                        {a.sub.slice(0, 13)}…
                      </Link>
                    ) : (
                      a.ip
                    )}
                  </td>
                  <td className="max-w-sm truncate px-4 py-2.5 font-mono text-[11px] text-slate" title={JSON.stringify(a.details)}>
                    {a.resolution ? `Resolved by ${a.resolvedBy}: ${a.resolution}` : JSON.stringify(a.details ?? {})}
                  </td>
                  <td className="px-4 py-2.5">
                    <StatusPill value={a.status} />
                  </td>
                  <td className="px-4 py-2.5 text-right">
                    {a.status === "OPEN" && can.act(staff.role) && (
                      <button type="button" className="btn-outline px-3 py-1 text-xs" onClick={() => void resolve(a)}>
                        Resolve
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        )}
      </Card>
    </Shell>
  );
}

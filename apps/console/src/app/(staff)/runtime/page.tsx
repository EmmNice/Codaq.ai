"use client";

import Link from "next/link";
import { useState } from "react";
import { FileText, Square, X } from "lucide-react";
import { Alert, Spinner } from "@codaq/ui";
import { Shell } from "@/components/shell";
import { useStaff } from "@/components/staff-session";
import { Card, ErrorNote, LoadMore, Metric, MetricGrid, Pill, ReasonDialog, Table, Tabs, Td, ago, num, shortId, usd, useLoad, usePaged, when } from "@/components/ui";
import { adminApi, can, type RunSummary, type Runs } from "@/lib/admin-api";

export default function RuntimePage() {
  const { staff } = useStaff();
  const [scope, setScope] = useState<"active" | "recent">("active");
  const [meta, setMeta] = useState<Pick<Runs, "limits" | "last30d"> | null>(null);
  const [stopping, setStopping] = useState<RunSummary | null>(null);
  const [logsFor, setLogsFor] = useState<RunSummary | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const { items, cursor, error, loading, more, reload } = usePaged<RunSummary>(
    async (c) => {
      const r = await adminApi.runs({ scope, cursor: c });
      setMeta({ limits: r.limits, last30d: r.last30d });
      return { items: r.runs, cursor: r.cursor };
    },
    [scope],
  );

  return (
    <Shell title="Runtime & previews" actions={<Tabs value={scope} options={[{ id: "active", label: "Running now" }, { id: "recent", label: "History" }]} onChange={setScope} />}>
      <div className="space-y-4 sm:space-y-6">
        <ErrorNote error={error} />
        {notice && <Alert kind="success">{notice}</Alert>}
        {meta && (
          <MetricGrid>
            <Metric label="Runs (30 days)" value={num(meta.last30d.finished)} hint={`Python ${num(meta.last30d.byLanguage.python)} · Node ${num(meta.last30d.byLanguage.node)} · Go ${num(meta.last30d.byLanguage.go)}`} />
            <Metric label="Container minutes (30 days)" value={num(meta.last30d.minutes)} hint={`${meta.limits.cpu} · ${meta.limits.memory} · ${meta.limits.architecture}`} />
            <Metric label="Auto-stopped" value={num(meta.last30d.autoStopped)} hint={`Idle ${meta.limits.idleMinutes} min or ${meta.limits.maxSessionMinutes} min session limit`} />
            <Metric label="Failed" value={num(meta.last30d.failed)} tone={meta.last30d.failed ? "warn" : "good"} hint="Crashed or couldn't start" />
          </MetricGrid>
        )}

        <Card title={scope === "active" ? "Running now" : "Recent runs"}>
          <Table head={["Started", "Language", "Status", "Customer / project", "Last activity", "Minutes", "Charged", "Stop reason", ""]} empty={!loading && items.length === 0 && (scope === "active" ? "No containers running." : "No runs yet.")} minWidth={960}>
            {items.map((r) => (
              <tr key={r.runId}>
                <Td className="text-xs whitespace-nowrap">{when(r.startedAt)}</Td>
                <Td className="font-mono text-xs">{r.language}</Td>
                <Td>
                  <Pill value={r.status} />
                </Td>
                <Td className="text-xs">
                  {r.sub && (
                    <Link href={`/projects/view?sub=${encodeURIComponent(r.sub)}&id=${encodeURIComponent(r.projectId)}`} className="text-accent-300 hover:underline">
                      project {shortId(r.projectId)}
                    </Link>
                  )}
                </Td>
                <Td className="text-xs text-slate">{ago(r.lastActivityAt)}</Td>
                <Td mono>{r.minutes ?? "—"}</Td>
                <Td mono>{r.chargedMicro != null ? usd(r.chargedMicro, 4) : "—"}</Td>
                <Td className="max-w-[16rem] text-xs text-slate">{r.stopReason ?? (r.maxEndsAt ? `ends by ${new Date(r.maxEndsAt).toLocaleTimeString()}` : "—")}</Td>
                <Td className="whitespace-nowrap">
                  {can.readLogs(staff.role) && r.sub && (
                    <button type="button" className="btn-ghost px-2 py-1 text-xs" onClick={() => setLogsFor(r)}>
                      <FileText className="size-3.5" /> Logs
                    </button>
                  )}
                  {can.stopRun(staff.role) && r.sub && ["STARTING", "RUNNING"].includes(r.status) && (
                    <button type="button" className="btn-ghost px-2 py-1 text-xs text-danger" onClick={() => setStopping(r)}>
                      <Square className="size-3.5" /> Stop
                    </button>
                  )}
                </Td>
              </tr>
            ))}
          </Table>
          <LoadMore cursor={cursor} loading={loading} onClick={() => void more()} />
        </Card>
        {meta && (
          <p className="text-[11px] text-slate">
            Containers run in an isolated network with no access to Codaq systems. Daily minutes per plan: {Object.entries(meta.limits.dailyMinutes).map(([p, m]) => `${p} ${m}`).join(" · ")}. One run at a time per customer.
          </p>
        )}
      </div>

      <ReasonDialog
        open={Boolean(stopping)}
        title="Stop this run?"
        description="The container is stopped now and the customer is billed for the minutes used so far."
        confirmLabel="Stop run"
        danger
        onClose={() => setStopping(null)}
        onConfirm={async (reason) => {
          await adminApi.stopRun(stopping!.sub!, stopping!.runId, reason);
          setNotice("Run stopped. The action is in the audit log.");
          await reload();
        }}
      />
      {logsFor && <RunLogs run={logsFor} onClose={() => setLogsFor(null)} />}
    </Shell>
  );
}

function RunLogs({ run, onClose }: { run: RunSummary; onClose: () => void }) {
  const { data, error } = useLoad(() => adminApi.runLogs(run.sub!, run.runId), [run.runId]);
  return (
    <div className="fixed inset-0 z-50 flex justify-end" role="dialog" aria-modal="true" aria-label="Run logs">
      <button type="button" aria-label="Close" className="absolute inset-0 bg-black/60" onClick={onClose} />
      <aside className="relative h-full w-full max-w-2xl overflow-y-auto border-l border-line bg-charcoal">
        <div className="sticky top-0 flex items-center justify-between border-b border-line-soft bg-charcoal px-4 py-3">
          <h3 className="font-semibold text-white">Container output · {run.language}</h3>
          <button type="button" onClick={onClose} aria-label="Close" className="rounded-md p-1 text-slate hover:text-white">
            <X className="size-5" />
          </button>
        </div>
        {error && (
          <div className="p-4">
            <Alert>{error}</Alert>
          </div>
        )}
        {!data && !error ? (
          <div className="flex justify-center py-16">
            <Spinner className="size-6" />
          </div>
        ) : (
          <pre className="p-4 font-mono text-[11px] break-words whitespace-pre-wrap text-slate-2">{data?.logs.length ? data.logs.map((l) => l.message).join("\n") : "No output (logs are kept for 7 days)."}</pre>
        )}
      </aside>
    </div>
  );
}

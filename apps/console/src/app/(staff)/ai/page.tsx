"use client";

import Link from "next/link";
import { useState } from "react";
import { Shell } from "@/components/shell";
import { Card, ErrorNote, Loading, Metric, MetricGrid, Pill, RefreshButton, Table, Td, num, pct, usd, useLoad, when } from "@/components/ui";
import { useStaff } from "@/components/staff-session";
import { adminApi, can } from "@/lib/admin-api";

export default function AiOperationsPage() {
  const { staff } = useStaff();
  const { data, error, loading, refresh } = useLoad(() => Promise.all([adminApi.ai(), adminApi.evals()]), []);
  const [ai, evals] = data ?? [];
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const start = async (suite: "quick" | "full") => {
    setBusy(true);
    try {
      await adminApi.runRegression(suite);
      setNotice(`${suite === "full" ? "Full suite" : "Quick check"} started. It takes a few minutes to show up here.`);
      setTimeout(() => void refresh(), 8000);
    } catch (e) {
      setNotice((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const stop = async (runId: string) => {
    setBusy(true);
    try {
      await adminApi.stopRegression(runId);
      await refresh();
    } catch (e) {
      setNotice((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const builds = ai ? ai.quality.buildPassed + ai.quality.buildFailed : 0;
  const totalRouted = ai ? ai.routing.chat + ai.routing.agent : 0;

  return (
    <Shell title="AI operations" actions={<RefreshButton onClick={() => void refresh()} loading={loading} />}>
      <ErrorNote error={error} />
      <Loading show={!data && loading}>
        {ai && evals && (
          <div className="space-y-4 sm:space-y-6">
            <MetricGrid>
              <Metric label="AI requests (30 days)" value={num(totalRouted)} hint={`${num(ai.routing.chat)} chat · ${num(ai.routing.agent)} agent`} />
              <Metric label="Build success" value={pct(builds ? Math.round((ai.quality.buildPassed / builds) * 1000) / 10 : null)} hint={`${num(ai.quality.buildPassed)} passed · ${num(ai.quality.buildFailed)} failed`} />
              <Metric label="Model fallbacks" value={num(ai.routing.fallbacks)} hint="Auto switched to a cheaper model because one was unavailable" tone={ai.routing.fallbacks ? "warn" : undefined} />
              <Metric label="Unverified claims" value={num(ai.quality.repliesWithUnverifiedClaims)} hint="Replies saying something worked without proof" tone={ai.quality.repliesWithUnverifiedClaims ? "warn" : "good"} />
            </MetricGrid>

            <Card
              title="Models"
              actions={
                can.settings(staff.role) ? (
                  <Link href="/settings" className="text-xs text-accent-300 hover:underline">
                    Enable / disable in Platform settings
                  </Link>
                ) : undefined
              }
            >
              <Table head={["Model", "Status", "Price / 1M tokens (in · out)", "Requests 30d", "Avg latency", "Charged 30d", "Errors 30d"]} minWidth={860}>
                {ai.models.map((m) => (
                  <tr key={m.id}>
                    <Td>
                      <p className="text-white">{m.label}</p>
                      <p className="font-mono text-[11px] text-slate">{m.bedrockModelId}</p>
                    </Td>
                    <Td>{m.selectable ? <Pill value={m.enabled ? "on" : "off"} /> : <span className="text-xs text-slate">router only</span>}</Td>
                    <Td mono>
                      ${m.inputUsdPerM.toFixed(2)} · ${m.outputUsdPerM.toFixed(2)}
                    </Td>
                    <Td mono>{num(m.requests30d)}</Td>
                    <Td mono>{m.avgLatencyMs == null ? "—" : `${(m.avgLatencyMs / 1000).toFixed(1)}s`}</Td>
                    <Td mono>{usd(m.chargedMicro30d, 4)}</Td>
                    <Td mono className={m.errors30d ? "text-warning" : undefined}>
                      {num(m.errors30d)}
                    </Td>
                  </tr>
                ))}
              </Table>
              <p className="border-t border-line-soft px-4 py-2 text-[11px] text-slate">Prices are what AWS charges Codaq. Customers pay exactly 3× this.</p>
            </Card>

            <div className="grid gap-4 lg:grid-cols-2">
              <Card title="Routing (30 days)">
                <ul className="divide-y divide-line-soft">
                  {ai.routing.intents.map((i) => (
                    <li key={i.intent} className="flex items-center gap-3 px-4 py-2.5">
                      <span className="w-28 text-white capitalize">{i.intent}</span>
                      <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-line">
                        <div className="h-full rounded-full bg-accent" style={{ width: `${totalRouted ? (i.count / totalRouted) * 100 : 0}%` }} />
                      </div>
                      <span className="w-14 text-right font-mono text-xs text-slate">{num(i.count)}</span>
                    </li>
                  ))}
                </ul>
                <div className="space-y-1 border-t border-line-soft px-4 py-3 text-[11px] text-slate">
                  <p>Intent classifier: {ai.routing.routerModel}</p>
                  <p>{ai.routing.autoTable}</p>
                </div>
              </Card>
              <Card title="Quality signals (30 days)">
                <ul className="divide-y divide-line-soft text-sm">
                  {[
                    ["HIGH security findings in generated code", ai.quality.securityHighFindings],
                    ["Replies with unverified claims", ai.quality.repliesWithUnverifiedClaims],
                    ["Stopped: customer out of credit", ai.quality.stoppedForBalance],
                    ["Stopped: hit output length limit", ai.quality.stoppedAtLengthLimit],
                  ].map(([k, v]) => (
                    <li key={String(k)} className="flex items-center justify-between px-4 py-2.5">
                      <span className="text-slate-2">{k}</span>
                      <span className="font-mono text-white">{num(Number(v))}</span>
                    </li>
                  ))}
                </ul>
              </Card>
            </div>

            {ai.longTasks && (() => {
              const lt = ai.longTasks!;
              const ended = lt.finished + lt.unfinished + lt.stopped;
              return (
                <Card title="Long tasks (30 days)">
                  <div className="p-4">
                    <MetricGrid>
                      <Metric label="Multi-part tasks" value={num(ended)} hint={`${num(lt.handoffs)} hand-offs · ${ended ? (lt.parts / ended).toFixed(1) : "0"} parts on average`} />
                      <Metric label="Finished" value={pct(ended ? Math.round((lt.finished / ended) * 1000) / 10 : null)} hint={`${num(lt.finished)} finished · ${num(lt.unfinished)} out of time · ${num(lt.stopped)} stopped`} tone={ended && lt.unfinished / ended > 0.3 ? "warn" : undefined} />
                      <Metric label="Avg per task" value={ended ? usd(Math.round(lt.chargedMicro / ended)) : "—"} hint={`real cost ${ended ? usd(Math.round(lt.rawMicro / ended)) : "—"} · ${ended ? Math.round(lt.ms / ended / 60_000) : 0} min`} />
                      <Metric label="Agent errors (all tasks)" value={num(lt.agentErrors)} hint={`${num(lt.timeStops)} parts stopped for time`} tone={lt.agentErrors ? "warn" : undefined} />
                    </MetricGrid>
                  </div>
                </Card>
              );
            })()}

            <Card
              title={`Regression runs (${evals.runs.length})`}
              actions={
                can.runRegression(staff.role) && !evals.active ? (
                  <div className="flex gap-2">
                    <button type="button" disabled={busy} onClick={() => void start("quick")} className="rounded-md border border-line-soft px-2 py-1 text-xs text-white hover:bg-white/5 disabled:opacity-50">
                      Run quick check
                    </button>
                    <button type="button" disabled={busy} onClick={() => void start("full")} className="rounded-md border border-line-soft px-2 py-1 text-xs text-white hover:bg-white/5 disabled:opacity-50">
                      Run full suite
                    </button>
                  </div>
                ) : undefined
              }
            >
              {notice && <p className="border-b border-line-soft px-4 py-2 text-xs text-slate-2">{notice}</p>}
              {evals.active && (
                <div className="flex flex-wrap items-center gap-3 border-b border-line-soft px-4 py-3 text-xs">
                  <Pill value="running" />
                  <span className="text-slate-2">
                    {evals.active.suite === "full" ? "Full suite" : "Quick check"} ({evals.active.trigger}) · {evals.active.done} of {evals.active.total} tasks done, {evals.active.passed} passed
                    {evals.active.current ? ` · now: ${evals.active.current}` : ""} · charged {usd(evals.active.chargedMicro)} · started {when(evals.active.startedAt)}
                  </span>
                  {can.runRegression(staff.role) && !evals.active.stopRequested && (
                    <button type="button" disabled={busy} onClick={() => void stop(evals.active!.runId)} className="ml-auto rounded-md border border-warning/40 px-2 py-1 text-warning hover:bg-warning/10 disabled:opacity-50">
                      Stop after this task
                    </button>
                  )}
                  {evals.active.stopRequested && <span className="ml-auto text-warning">Stopping after this task…</span>}
                </div>
              )}
              <Table
                head={["When", "Run", "Tasks", "Passed", "Newly failing", "Flaky", "Charged", "Real cost", "Time", "p50 / p90"]}
                empty={evals.runs.length === 0 && "No runs yet. They start after the next deploy that changes the code, or use Run quick check."}
                minWidth={980}
              >
                {evals.runs.map((r) => (
                  <tr key={r.createdAt}>
                    <Td className="text-xs whitespace-nowrap">{when(r.createdAt)}</Td>
                    <Td className="text-xs whitespace-nowrap">
                      {r.suite ? (r.suite === "full" ? "Full" : "Quick") : String(r.metrics.split)} · {r.trigger ?? "manual"}
                    </Td>
                    <Td mono>{String(r.metrics.cases)}</Td>
                    <Td mono>{String(r.metrics.taskSuccess)}</Td>
                    <Td mono className={r.regressions?.length ? "text-danger" : undefined}>
                      {r.regressions ? (r.regressions.length ? r.regressions.join(", ") : "none") : "-"}
                    </Td>
                    <Td mono>{r.metrics.flaky === undefined ? "-" : String(r.metrics.flaky)}</Td>
                    <Td mono>{String(r.metrics.chargedTotal ?? "-")}</Td>
                    <Td mono>{typeof r.metrics.rawCostMicro === "number" ? usd(r.metrics.rawCostMicro) : "-"}</Td>
                    <Td mono>{typeof r.metrics.durationS === "number" ? `${Math.round(r.metrics.durationS / 60)} min` : "-"}</Td>
                    <Td mono>
                      {String(r.metrics.latencyP50s)}s / {String(r.metrics.latencyP90s)}s
                    </Td>
                  </tr>
                ))}
              </Table>
              {evals.runs[0]?.note && <p className="border-t border-line-soft px-4 py-2 text-xs text-slate">Latest run: {evals.runs[0].note}</p>}
              {evals.runs[0] && evals.runs[0].results.some((x) => !x.passed) && (
                <div className="border-t border-line-soft px-4 py-3 text-xs">
                  <p className="mb-1.5 text-slate">Failures in the latest run:</p>
                  <ul className="space-y-1">
                    {evals.runs[0].results
                      .filter((x) => !x.passed)
                      .map((x) => (
                        <li key={x.id}>
                          <span className="font-mono text-warning">{x.id}</span> <span className="text-slate-2">{x.failures.join("; ")}</span>
                        </li>
                      ))}
                  </ul>
                </div>
              )}
            </Card>
          </div>
        )}
      </Loading>
    </Shell>
  );
}

"use client";

import Link from "next/link";
import { Shell } from "@/components/shell";
import { Card, ErrorNote, Loading, Metric, MetricGrid, Pill, RefreshButton, Table, Td, num, pct, usd, useLoad, when } from "@/components/ui";
import { useStaff } from "@/components/staff-session";
import { adminApi, can } from "@/lib/admin-api";

export default function AiOperationsPage() {
  const { staff } = useStaff();
  const { data, error, loading, refresh } = useLoad(() => Promise.all([adminApi.ai(), adminApi.evals()]), []);
  const [ai, evals] = data ?? [];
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
              <p className="border-t border-line-soft px-4 py-2 text-[11px] text-slate">Prices are what AWS charges Codaq. Customers pay exactly 2.5× this.</p>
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

            <Card title={`Agent evaluation runs (${evals.runs.length})`}>
              <Table head={["When", "Split", "Cases", "Task success", "Build pass", "Unverified claims", "p50 / p90", "Avg cost"]} empty={evals.runs.length === 0 && "No eval runs recorded yet. Run: STACK=Codaq<Stage> npm run eval (services/api)."} minWidth={820}>
                {evals.runs.map((r) => (
                  <tr key={r.createdAt}>
                    <Td className="text-xs whitespace-nowrap">{when(r.createdAt)}</Td>
                    <Td>{String(r.metrics.split)}</Td>
                    <Td mono>{String(r.metrics.cases)}</Td>
                    <Td mono>{String(r.metrics.taskSuccess)}</Td>
                    <Td mono>{String(r.metrics.buildPassRate)}</Td>
                    <Td mono>{String(r.metrics.casesWithUnverifiedClaims)}</Td>
                    <Td mono>
                      {String(r.metrics.latencyP50s)}s / {String(r.metrics.latencyP90s)}s
                    </Td>
                    <Td mono>{String(r.metrics.avgChargedPerTask)}</Td>
                  </tr>
                ))}
              </Table>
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

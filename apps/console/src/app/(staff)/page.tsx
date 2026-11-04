"use client";

import Link from "next/link";
import { AlertTriangle, CheckCircle2 } from "lucide-react";
import { cn } from "@codaq/ui";
import { Shell } from "@/components/shell";
import { Bars, Card, ErrorNote, Loading, Metric, MetricGrid, Pill, RefreshButton, num, pct, usd, useLoad } from "@/components/ui";
import { adminApi } from "@/lib/admin-api";

function CapBar({ label, used, cap }: { label: string; used: number; cap: number }) {
  const ratio = cap > 0 ? Math.min(100, (used / cap) * 100) : 0;
  const hit = cap > 0 && used >= cap;
  return (
    <div>
      <div className="flex items-center justify-between gap-2 text-xs">
        <span className="text-slate-2">{label}</span>
        <span className="font-mono text-slate">
          {usd(used)} / {usd(cap, 0)}
        </span>
      </div>
      <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-line">
        <div className={cn("h-full rounded-full", hit ? "bg-danger" : ratio > 75 ? "bg-warning" : "bg-success")} style={{ width: `${ratio}%` }} />
      </div>
      {hit && <p className="mt-1 text-[11px] text-danger">Cap reached: AI generation is paused until 00:00 UTC.</p>}
    </div>
  );
}

export default function OverviewPage() {
  const { data, error, loading, refresh } = useLoad(() => adminApi.overview(), [], 60_000);
  const h = data?.health;
  const alarmsFiring = h?.alarms.filter((a) => a.state === "ALARM") ?? [];
  const healthy = h && !h.generationPaused && !h.alarmsUnavailable && alarmsFiring.length === 0 && h.featuresOff.length === 0;

  return (
    <Shell title="Overview" actions={<RefreshButton onClick={() => void refresh()} loading={loading} />}>
      <ErrorNote error={error} />
      <Loading show={!data && loading}>
        {data && h && (
          <div className="space-y-4 sm:space-y-6">
            <Card className={cn("flex flex-wrap items-center gap-3 px-4 py-3", !healthy && "border-warning/40")}>
              {healthy ? <CheckCircle2 className="size-5 text-success" /> : <AlertTriangle className="size-5 text-warning" />}
              <div className="min-w-0 flex-1">
                <p className="font-medium text-white">{healthy ? "All systems normal" : "Needs attention"}</p>
                <p className="text-xs text-slate">
                  {h.alarmsUnavailable ? "Alarm status couldn't be read · " : ""}
                  {alarmsFiring.length ? `${alarmsFiring.length} alarm(s) firing · ` : ""}
                  {h.featuresOff.length ? `Switched off: ${h.featuresOff.join(", ")} · ` : ""}
                  {h.generationPaused ? "AI generation paused · " : ""}
                  {num(h.activeRuns)} active run(s) · {num(h.openFraudAlerts)} open fraud alert(s)
                </p>
              </div>
              {h.openFraudAlerts > 0 && (
                <Link href="/security" className="btn-outline px-3 py-1.5 text-xs">
                  Review alerts
                </Link>
              )}
            </Card>

            <MetricGrid>
              <Metric
                label="Customers"
                value={num(data.users.total)}
                hint={[
                  data.users.signups30d != null ? `${num(data.users.signups30d)} signed up in 30 days` : null,
                  data.users.closing ? `${num(data.users.closing)} closing` : null,
                  data.users.everSignedUp > data.users.total ? `${num(data.users.everSignedUp - data.users.total)} deleted` : null,
                ]
                  .filter(Boolean)
                  .join(" · ") || "Accounts that exist now"}
              />
              <Metric label="Revenue (30 days)" value={usd(data.revenue.last30dMicro)} hint={`${num(data.revenue.invoices30d)} paid invoices · all time ${usd(data.revenue.totalMicro)}`} />
              <Metric label="AWS cost (30 days)" value={usd(data.ai.last30dRawMicro)} hint={`AI models, build containers, images · charged ${usd(data.ai.last30dChargedMicro)} · Free plan ${usd(data.ai.last30dFreeRawMicro)}`} />
              <Metric
                label="Build success (30 days)"
                value={pct(data.agent.buildSuccessPct)}
                tone={data.agent.buildSuccessPct == null ? undefined : data.agent.buildSuccessPct >= 90 ? "good" : data.agent.buildSuccessPct >= 75 ? "warn" : "bad"}
                hint={`${num(data.agent.builds30d)} checked builds · ${num(data.agent.requests30d)} AI requests`}
              />
              <Metric label="Gross margin (all time)" value={pct(data.ai.grossMarginPct)} hint={data.ai.shortfallMicro ? `Shortfall ${usd(data.ai.shortfallMicro, 4)}` : "No shortfall"} />
              <Metric label="Usage charged (all time)" value={usd(data.ai.chargedMicro)} hint={`AWS cost ${usd(data.ai.rawCostMicro)}`} />
              <Metric label="Free credit granted (all time)" value={usd(data.ai.creditsGrantedMicro)} hint={`$5 once per verified email, incl. deleted accounts · unused now ${usd(data.ai.outstandingCreditMicro)}`} />
              <Metric
                label="Failed AI tasks (30 days)"
                value={num(data.agent.modelErrors30d)}
                tone={data.agent.modelErrors30d ? "warn" : undefined}
                hint={`Model ${num(data.agent.errors30d.model)} · agent ${num(data.agent.errors30d.agent)} · timed out ${num(data.agent.errors30d.worker)}`}
              />
            </MetricGrid>

            <div className="grid gap-4 xl:grid-cols-[1fr_360px]">
              <Card title="Last 30 days: usage charged vs AWS cost">
                <Bars data={data.daily} a="chargedMicro" b="rawCostMicro" labelA="Charged" labelB="AWS cost" format={(n) => usd(n, 4)} />
              </Card>
              <Card title="Spend safeguards (today, UTC)">
                <div className="space-y-4 p-4">
                  <CapBar label="All customers" used={h.todayRawMicro} cap={h.globalCapMicro} />
                  <CapBar label="Free tier" used={h.todayFreeRawMicro} cap={h.freeCapMicro} />
                  <p className="text-[11px] text-slate">Raw AWS AI spend. When a cap is reached, new generations are refused until midnight UTC. Caps can be lowered in Platform settings.</p>
                </div>
              </Card>
            </div>

            <div className="grid gap-4 lg:grid-cols-2">
              <Card title="Daily web builds">
                <Bars data={data.daily} a="buildPassed" b="buildFailed" labelA="Passed" labelB="Failed" format={(n) => num(n)} />
              </Card>
              <Card title={`Alarms (${h.alarms.length})`}>
                <ul className="divide-y divide-line-soft">
                  {h.alarms.length === 0 && <li className="px-4 py-6 text-center text-slate">No alarms found for this stage.</li>}
                  {h.alarms.map((a) => (
                    <li key={a.name} className="flex items-center gap-3 px-4 py-2.5">
                      <div className="min-w-0 flex-1">
                        <p className="truncate font-mono text-xs text-white">{a.name}</p>
                        {a.description && <p className="truncate text-[11px] text-slate">{a.description}</p>}
                      </div>
                      <Pill value={a.state} />
                    </li>
                  ))}
                </ul>
              </Card>
            </div>
          </div>
        )}
      </Loading>
    </Shell>
  );
}

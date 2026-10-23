"use client";

import { useEffect, useState } from "react";
import { AlertOctagon, CheckCircle2, RefreshCw } from "lucide-react";
import { formatUsd } from "@codaq/core";
import { Alert, cn, Spinner } from "@codaq/ui";
import { Card, Shell } from "@/components/shell";
import { adminApi, type Health, type Stats } from "@/lib/admin-api";

function Metric({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <Card className="p-4">
      <p className="text-xs text-slate">{label}</p>
      <p className="mt-2 font-mono text-2xl text-white tabular-nums">{value}</p>
      {hint && <p className="mt-1 text-[11px] text-slate">{hint}</p>}
    </Card>
  );
}

function CapBar({ label, used, cap, paused }: { label: string; used: number; cap: number; paused: boolean }) {
  const pct = cap > 0 ? Math.min(100, (used / cap) * 100) : 0;
  return (
    <div>
      <div className="flex items-center justify-between text-xs">
        <span className="text-slate-2">{label}</span>
        <span className="font-mono text-slate">
          {formatUsd(used, { precision: 2 })} / {formatUsd(cap, { precision: 0 })}
        </span>
      </div>
      <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-line">
        <div className={cn("h-full rounded-full", paused ? "bg-danger" : pct > 75 ? "bg-warning" : "bg-success")} style={{ width: `${pct}%` }} />
      </div>
      {paused && <p className="mt-1 text-[11px] text-danger">Cap reached — generation is paused until 00:00 UTC.</p>}
    </div>
  );
}

export default function OverviewPage() {
  const [stats, setStats] = useState<Stats | null>(null);
  const [health, setHealth] = useState<Health | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    let cancelled = false;
    Promise.all([adminApi.stats(), adminApi.health()])
      .then(([s, h]) => {
        if (cancelled) return;
        setStats(s);
        setHealth(h);
        setError(null);
      })
      .catch((e) => !cancelled && setError((e as Error).message))
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, [tick]);

  // Live-ish dashboard: refresh every 60 seconds.
  useEffect(() => {
    const t = setInterval(() => setTick((n) => n + 1), 60_000);
    return () => clearInterval(t);
  }, []);

  const max = Math.max(1, ...(stats?.daily ?? []).map((d) => d.chargedMicro));
  const caps = health?.spendCaps;

  return (
    <Shell
      title="Overview"
      actions={
        <button type="button" className="btn-ghost px-2.5 py-1.5 text-xs" onClick={() => setTick((n) => n + 1)}>
          <RefreshCw className="size-3.5" /> Refresh
        </button>
      }
    >
      {error && <Alert>{error}</Alert>}
      {loading && !stats ? (
        <div className="flex justify-center py-24">
          <Spinner className="size-7" />
        </div>
      ) : stats ? (
        <div className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <Metric label="Total users" value={stats.totalUsers.toLocaleString()} hint={`${stats.generations.toLocaleString()} generations`} />
            <Metric label="Raw AWS AI cost" value={formatUsd(stats.rawCostMicro, { precision: 2 })} hint={`Free tier: ${formatUsd(stats.freeRawCostMicro, { precision: 2 })}`} />
            <Metric label="Credits charged" value={formatUsd(stats.chargedMicro, { precision: 2 })} hint={`Granted: ${formatUsd(stats.creditsGrantedMicro, { precision: 2 })}`} />
            <Metric label="Gross margin" value={`${stats.grossMarginPct}%`} hint={stats.shortfallMicro ? `Shortfall: ${formatUsd(stats.shortfallMicro, { precision: 4 })}` : "No shortfall"} />
          </div>

          <div className="grid gap-4 xl:grid-cols-[1fr_340px]">
            <Card title="Last 30 days">
              <div className="p-4">
                <div className="flex h-44 items-end gap-1" role="img" aria-label="Daily charged credits and raw cost">
                  {stats.daily.map((d) => (
                    <div key={d.day} className="group relative flex h-full flex-1 flex-col justify-end gap-px">
                      <div className="rounded-t-sm bg-pink/80" style={{ height: `${(d.chargedMicro / max) * 100}%` }} />
                      <div className="bg-slate/50" style={{ height: `${(d.rawCostMicro / max) * 100}%` }} />
                      <div className="pointer-events-none absolute bottom-full left-1/2 z-10 mb-1 hidden -translate-x-1/2 rounded-md border border-line bg-obsidian px-2 py-1 text-[10px] whitespace-nowrap text-white group-hover:block">
                        {d.day} · {d.generations} gen · {formatUsd(d.chargedMicro, { precision: 2 })} / raw {formatUsd(d.rawCostMicro, { precision: 2 })}
                      </div>
                    </div>
                  ))}
                </div>
                <div className="mt-3 flex gap-4 text-[11px] text-slate">
                  <span className="flex items-center gap-1.5"><span className="size-2 rounded-sm bg-pink" /> Charged</span>
                  <span className="flex items-center gap-1.5"><span className="size-2 rounded-sm bg-slate/50" /> Raw AWS cost</span>
                </div>
              </div>
            </Card>

            <Card title="Spend safeguards (today)">
              <div className="space-y-4 p-4">
                {caps ? (
                  <>
                    <div className={cn("flex items-center gap-2 text-xs", caps.generationPaused ? "text-danger" : "text-success")}>
                      {caps.generationPaused ? <AlertOctagon className="size-4" /> : <CheckCircle2 className="size-4" />}
                      {caps.generationPaused ? "Generation paused platform-wide" : "Generation running normally"}
                    </div>
                    <CapBar label="All users" used={caps.globalDailyRawUsedMicro} cap={caps.globalDailyRawCapMicro} paused={caps.generationPaused} />
                    <CapBar label="Free users" used={caps.freeDailyRawUsedMicro} cap={caps.freeDailyRawCapMicro} paused={caps.freeGenerationPaused} />
                    <p className="text-[11px] text-slate">Caps are configured per environment in infra/config/stages.ts.</p>
                  </>
                ) : (
                  <Spinner />
                )}
              </div>
            </Card>
          </div>
        </div>
      ) : null}
    </Shell>
  );
}

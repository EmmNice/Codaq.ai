"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { formatUsd, PLANS } from "@codaq/core";
import { cn, Spinner } from "@codaq/ui";
import { useSession } from "@/components/app/session";
import { api } from "@/lib/api";
import { timeAgo } from "@/lib/time";
import { Panel } from "./ui";

interface LedgerEntry {
  kind: string;
  amountUsd: number;
  modelId?: string;
  createdAt: string;
}

export function UsageSection() {
  const { me } = useSession();
  const [ledger, setLedger] = useState<LedgerEntry[] | null>(null);
  const [spent30, setSpent30] = useState(0);
  useEffect(() => {
    api<{ entries: LedgerEntry[] }>("/me/ledger")
      .then((r) => {
        const since = Date.now() - 30 * 86400_000;
        setLedger(r.entries);
        setSpent30(
          r.entries
            .filter((e) => e.amountUsd < 0 && Date.parse(e.createdAt) >= since)
            .reduce((n, e) => n - e.amountUsd, 0),
        );
      })
      .catch(() => setLedger([]));
  }, []);
  const pct =
    me.periodCreditsMicro > 0
      ? Math.min(
          100,
          Math.round((me.balanceMicro / me.periodCreditsMicro) * 100),
        )
      : 0;
  return (
    <>
      <Panel
        title="Credits"
        footer={
          <Link href="/billing" className="btn-primary px-4 py-2">
            {me.plan === "FREE" ? "Upgrade plan" : "Plans & billing"}
          </Link>
        }
      >
        <div className="grid gap-4 sm:grid-cols-3">
          <div className="rounded-xl border border-line-soft bg-obsidian/60 p-4">
            <p className="text-xs text-slate">Remaining</p>
            <p className="mt-1 font-mono text-xl text-white">
              {formatUsd(me.balanceMicro)}
            </p>
          </div>
          <div className="rounded-xl border border-line-soft bg-obsidian/60 p-4">
            <p className="text-xs text-slate">Used (last 30 days)</p>
            <p className="mt-1 font-mono text-xl text-white">
              ${spent30.toFixed(2)}
            </p>
          </div>
          <div className="rounded-xl border border-line-soft bg-obsidian/60 p-4">
            <p className="text-xs text-slate">Plan</p>
            <p className="mt-1 text-xl text-white">
              {PLANS[me.plan]?.name ?? me.plan}
            </p>
          </div>
        </div>
        {me.periodCreditsMicro > 0 && (
          <div className="mt-4">
            <div className="h-2 overflow-hidden rounded-full bg-white/[0.06]">
              <div
                className="h-full rounded-full bg-pink"
                style={{ width: `${pct}%` }}
              />
            </div>
            <p className="mt-1.5 text-xs text-slate">
              {pct}% of {formatUsd(me.periodCreditsMicro)} left
              {me.currentPeriodEnd
                ? ` · renews ${new Date(me.currentPeriodEnd).toLocaleDateString()}`
                : ""}
            </p>
          </div>
        )}
      </Panel>
      <Panel title="Recent activity">
        {ledger === null ? (
          <Spinner />
        ) : ledger.length === 0 ? (
          <p className="text-sm text-slate">No activity yet.</p>
        ) : (
          <ul className="divide-y divide-line-soft">
            {ledger.slice(0, 10).map((e, i) => (
              <li
                key={i}
                className="flex items-center justify-between gap-3 py-2.5 text-sm"
              >
                <span className="min-w-0">
                  <span className="block truncate text-slate-2 capitalize">
                    {e.kind.replace(/_/g, " ").toLowerCase()}
                  </span>
                  <span className="block text-xs text-slate">
                    {timeAgo(e.createdAt)}
                    {e.modelId ? ` · ${e.modelId}` : ""}
                  </span>
                </span>
                <span
                  className={cn(
                    "shrink-0 font-mono",
                    e.amountUsd < 0 ? "text-slate-2" : "text-success",
                  )}
                >
                  {e.amountUsd < 0 ? "−" : "+"}$
                  {Math.abs(e.amountUsd).toFixed(4)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </Panel>
    </>
  );
}

"use client";

import { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { formatUsd } from "@codaq/core";
import { api } from "@/lib/api";
import { Panel, CopyButton } from "./ui";

interface ReferralDashboard {
  welcome: { status: ReferralDashboard["referrals"][number]["status"]; statusText: string; rewardMicro: number; joinedAt: string; activatedAt: string | null } | null;
  code: string;
  link: string;
  rewardMicro: number;
  totals: { signups: number; pending: number; active: number; pendingMicro: number; earnedMicro: number };
  referrals: { email: string; status: "pending" | "review" | "active" | "rejected" | "revoked"; statusText: string; joinedAt: string; activatedAt: string | null; rewardMicro: number }[];
}

const REFERRAL_STATUS: Record<ReferralDashboard["referrals"][number]["status"], { label: string; cls: string }> = {
  pending: { label: "Pending", cls: "text-warning" },
  review: { label: "Checking", cls: "text-warning" },
  active: { label: "Credit added", cls: "text-success" },
  rejected: { label: "Not eligible", cls: "text-slate" },
  revoked: { label: "Removed", cls: "text-danger" },
};

export function ReferralsSection() {
  const [data, setData] = useState<ReferralDashboard | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api<ReferralDashboard>("/me/referrals").then(setData, (e) => setError((e as Error).message));
  }, []);
  if (error) return <Panel title="Referrals"><p className="text-sm text-danger">{error}</p></Panel>;
  if (!data) return <Panel title="Referrals"><Loader2 className="size-4 animate-spin text-slate" /></Panel>;
  const reward = formatUsd(data.rewardMicro, { precision: 0 });
  return (
    <>
      {data.welcome && (
        <Panel title="Your welcome reward" description={`You joined with a friend's link, so ${reward} in building credit is waiting for you. It activates when you subscribe to a paid plan.`}>
          <p className={`text-sm font-medium ${REFERRAL_STATUS[data.welcome.status].cls}`}>{REFERRAL_STATUS[data.welcome.status].label}</p>
          <p className="mt-1 text-sm text-slate-2">{data.welcome.statusText}</p>
        </Panel>
      )}
      <Panel title="Your referral link" description={`Share it with friends. Each friend who joins gets ${reward} when they subscribe. You get ${reward} once they've subscribed and you're on a paid plan too.`}>
        <div className="flex items-center rounded-lg border border-line-soft bg-obsidian/60 px-3 py-2">
          <span className="truncate font-mono text-sm text-white">{data.link}</span>
          <CopyButton value={data.link} />
        </div>
        <p className="mt-2 text-xs text-slate">Code: <span className="font-mono text-slate-2">{data.code}</span></p>
      </Panel>
      <Panel title="Your referrals">
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          {[
            ["Sign-ups", String(data.totals.signups)],
            ["Pending", `${data.totals.pending} (${formatUsd(data.totals.pendingMicro, { precision: 0 })})`],
            ["Activated", String(data.totals.active)],
            ["Credit earned", formatUsd(data.totals.earnedMicro, { precision: 0 })],
          ].map(([label, value]) => (
            <div key={label} className="rounded-lg border border-line-soft bg-obsidian/60 p-3">
              <p className="text-xs text-slate">{label}</p>
              <p className="mt-1 font-mono text-lg text-white">{value}</p>
            </div>
          ))}
        </div>
        {data.referrals.length === 0 ? (
          <p className="mt-4 text-sm text-slate">No one has signed up with your link yet.</p>
        ) : (
          <ul className="mt-4 divide-y divide-line-soft">
            {data.referrals.map((r, i) => (
              <li key={i} className="flex items-start justify-between gap-3 py-2.5 text-sm">
                <div className="min-w-0">
                  <p className="truncate text-white">{r.email}</p>
                  <p className="text-xs text-slate">{r.statusText}</p>
                </div>
                <div className="shrink-0 text-right">
                  <p className={`text-xs font-medium ${REFERRAL_STATUS[r.status].cls}`}>{REFERRAL_STATUS[r.status].label}</p>
                  <p className="text-[11px] text-slate">{new Date(r.activatedAt ?? r.joinedAt).toLocaleDateString()}</p>
                </div>
              </li>
            ))}
          </ul>
        )}
      </Panel>
      <Panel title="How it works">
        <ul className="list-disc space-y-1.5 pl-5 text-sm text-slate-2">
          <li>Each friend who signs up with your link gets {reward} when they subscribe to a paid plan.</li>
          <li>You get {reward} for that friend once they&apos;ve paid and you&apos;re on a paid plan too. If you already pay, yours activates as soon as they pay. Until then it shows as pending.</li>
          <li>The credit is for building on Codaq. It isn&apos;t paid out as cash and stays in your balance when your plan renews.</li>
          <li>If a payment that unlocked a reward is refunded or disputed, that reward is removed. Referring yourself or creating accounts to collect rewards isn&apos;t allowed.</li>
        </ul>
      </Panel>
    </>
  );
}

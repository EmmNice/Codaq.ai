"use client";

import { useCallback, useEffect, useState } from "react";
import { formatUsd } from "@codaq/core";
import { Card } from "@/components/shell";
import { adminApi, type StaffReferral } from "@/lib/admin-api";

const FLAG: Record<string, string> = {
  same_ip: "same sign-up IP as the referrer",
  same_card: "paid with the referrer's own card",
  email_reused: "email had an account before",
  many_signups: "many sign-ups through this link in a day",
  activation_cap: "over the 30-day automatic limit",
  referrer_inactive: "referrer suspended or restricted",
};

/** Staff view of one account's referrals: who referred them, who they referred, and decisions. */
export function ReferralsCard({ sub, canDecide }: { sub: string; canDecide: boolean }) {
  const [data, setData] = useState<{ referredBy: StaffReferral | null; referrals: StaffReferral[] } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => adminApi.referrals(sub).then(setData, (e) => setError((e as Error).message)), [sub]);
  useEffect(() => {
    void load();
  }, [load]);
  const act = async (r: StaffReferral, side: "referrer" | "referee", action: "approve" | "reject" | "revoke") => {
    // Every decision needs a reason: it's written to the audit log.
    const note = (prompt(`Reason to ${action} this reward?`) ?? "").trim();
    if (note.length < 3) return;
    setBusy(r.refereeSub + side + action);
    try {
      await adminApi.referralAction(r.refereeSub, action, note, side);
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  };
  const sideOf = (r: StaffReferral, side: "referrer" | "referee") => r[side] ?? { status: r.status ?? "pending" };
  const total = data?.referrals.filter((r) => sideOf(r, "referrer").status === "active").reduce((t, r) => t + r.rewardMicro, 0) ?? 0;
  const sideRow = (r: StaffReferral, side: "referrer" | "referee", label: string) => {
    const st = sideOf(r, side);
    return (
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-slate-2">
          {label}: <span className="text-white">{st.status}</span>
          {st.activatedAt ? ` · credited ${new Date(st.activatedAt).toLocaleDateString()}` : ""}
          {st.flags?.length ? ` · ${st.flags.map((f) => FLAG[f] ?? f).join("; ")}` : ""}
          {st.note ? ` · ${st.note}` : ""}
          {st.shortfallMicro ? ` · shortfall ${formatUsd(st.shortfallMicro)}` : ""}
        </span>
        {canDecide && (
          <span className="flex gap-1.5">
            {st.status === "review" && <button type="button" className="btn-primary px-2 py-1 text-xs" disabled={!!busy} onClick={() => void act(r, side, "approve")}>Approve</button>}
            {(st.status === "review" || st.status === "pending") && <button type="button" className="btn-outline px-2 py-1 text-xs" disabled={!!busy} onClick={() => void act(r, side, "reject")}>Reject</button>}
            {st.status === "active" && <button type="button" className="btn-outline px-2 py-1 text-xs text-danger" disabled={!!busy} onClick={() => void act(r, side, "revoke")}>Revoke</button>}
          </span>
        )}
      </div>
    );
  };
  const row = (r: StaffReferral, mine: boolean) => (
    <li key={r.refereeSub} className="space-y-1 py-2 text-xs">
      <p className="text-white">
        {mine ? `Referred by ${r.referrerSub}` : r.refereeEmailMasked} <span className="text-slate">· joined {new Date(r.createdAt).toLocaleDateString()}{r.flags?.length ? ` · ${r.flags.map((f) => FLAG[f] ?? f).join("; ")}` : ""}</span>
      </p>
      {sideRow(r, "referrer", "Sharer's $10")}
      {sideRow(r, "referee", "New account's $10")}
    </li>
  );
  return (
    <Card title={`Referrals (${data?.referrals.length ?? 0}) · earned ${formatUsd(total, { precision: 0 })}`}>
      <div className="px-4 py-2">
        {error && <p className="text-xs text-danger">{error}</p>}
        {!data ? <p className="text-xs text-slate">Loading…</p> : (
          <ul className="divide-y divide-line-soft">
            {data.referredBy && row(data.referredBy, true)}
            {data.referrals.map((r) => row(r, false))}
            {!data.referredBy && data.referrals.length === 0 && <li className="py-2 text-xs text-slate">No referrals.</li>}
          </ul>
        )}
      </div>
    </Card>
  );
}

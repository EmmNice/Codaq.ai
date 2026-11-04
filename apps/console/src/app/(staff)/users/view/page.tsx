"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useCallback, useEffect, useState } from "react";
import { ArrowLeft, Ban, ExternalLink, Loader2, PauseCircle, PlayCircle } from "lucide-react";
import { formatUsd } from "@codaq/core";
import { Alert, Spinner } from "@codaq/ui";
import { Card, Shell, StatusPill } from "@/components/shell";
import { useStaff } from "@/components/staff-session";
import { ReferralsCard } from "@/components/referrals-card";
import { adminApi, can, type Plan, type UserAction, type UserDetail } from "@/lib/admin-api";

function UserView() {
  const router = useRouter();
  const sub = useSearchParams().get("sub") ?? "";
  const { staff } = useStaff();
  const [data, setData] = useState<UserDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const [reason, setReason] = useState("");
  const [amount, setAmount] = useState("");
  const [plan, setPlan] = useState<Plan>("FREE");

  const load = useCallback(async () => {
    try {
      const d = await adminApi.user(sub);
      setData(d);
      setPlan(d.user.plan);
    } catch (e) {
      setError((e as Error).message);
    }
  }, [sub]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  async function deleteAccount(permanent: boolean) {
    if (!user) return;
    const typed = prompt(
      permanent
        ? `PERMANENTLY delete ${user.email} now? Projects, apps, databases, files and sign-in are wiped and can't be restored. The ledger is kept. Type the email to confirm.`
        : `Close ${user.email}? Sign-in stops now. Everything is permanently deleted after 14 days unless you restore it. Type the email to confirm.`,
    );
    if (!typed) return;
    setBusy("delete");
    setError(null);
    try {
      await adminApi.act(sub, { action: permanent ? "PURGE_ACCOUNT" : "DELETE_ACCOUNT", reason, confirmEmail: typed.trim() });
      if (permanent) {
        setNotice("Account permanently deleted. Recorded in the audit log.");
        router.replace("/users");
      } else {
        setNotice("Account closed. It will be permanently deleted after 14 days unless restored.");
        await load();
        setBusy(null);
      }
    } catch (e) {
      setError((e as Error).message);
      setBusy(null);
    }
  }

  async function run(key: string, action: UserAction, confirmText: string) {
    if (!confirm(confirmText)) return;
    setBusy(key);
    setError(null);
    setNotice(null);
    try {
      await adminApi.act(sub, action);
      setNotice("Saved. The change is recorded in the audit log.");
      setReason("");
      setAmount("");
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  }

  if (!data) {
    return (
      <Shell title="User">
        {error ? <Alert>{error}</Alert> : <div className="flex justify-center py-24"><Spinner className="size-7" /></div>}
      </Shell>
    );
  }

  const { user } = data;
  // Staff and customer accounts are separate even with the same email, but staff may not change
  // the customer account registered to their own email (the server enforces this too).
  const isSelf = user.email.trim().toLowerCase() === staff.email.trim().toLowerCase();
  const reasonOk = reason.trim().length >= 3;
  const amountNum = Number(amount);
  const limit = can.creditLimitUsd(staff.role);

  return (
    <Shell
      title={user.email}
      actions={
        <Link href="/users" className="btn-ghost px-2.5 py-1.5 text-xs">
          <ArrowLeft className="size-3.5" /> All customers
        </Link>
      }
    >
      <div className="space-y-4">
        {error && <Alert>{error}</Alert>}
        {notice && <Alert kind="success">{notice}</Alert>}
        {user.flaggedReason && <Alert>FraudShield flagged this account: {user.flaggedReason}</Alert>}

        <div className="grid gap-4 xl:grid-cols-[1fr_380px]">
          <div className="space-y-4">
            <Card title="Profile">
              <dl className="grid gap-px bg-line-soft sm:grid-cols-3">
                {[
                  ["Status", <StatusPill key="s" value={user.status} />],
                  ["Plan", user.plan],
                  ["Balance", formatUsd(user.balanceMicro, { precision: 4 })],
                  ["Period credits", formatUsd(user.periodCreditsMicro)],
                  ["Lifetime charged", formatUsd(user.lifetimeSpendMicro, { precision: 4 })],
                  ["Lifetime raw cost", formatUsd(user.lifetimeRawCostMicro, { precision: 4 })],
                  ["Prompts", String(user.promptCount)],
                  ["Sign-up IP", user.signupIp ?? "—"],
                  ["Joined", new Date(user.createdAt).toLocaleString()],
                  ["Customer ID", user.customerId ?? "not assigned yet"],
                  ["Username", user.username ? `@${user.username}` : "not set"],
                  ["Internal ID", user.sub],
                  [
                    "Subscription",
                    can.has(staff.role, "billing:read") ? (
                      <Link key="sub" href="/subscriptions?filter=all" className="text-accent-300 hover:underline">
                        View subscription
                      </Link>
                    ) : (
                      "—"
                    ),
                  ],
                  ["Held for running jobs", formatUsd(user.reservedMicro ?? 0, { precision: 4 })],
                  ["Recent AI requests", `${data.usage.recentGenerations} (${formatUsd(data.usage.recentChargedMicro, { precision: 4 })} incl. runs)`],
                  ["Period ends", user.currentPeriodEnd ? new Date(user.currentPeriodEnd).toLocaleDateString() : "—"],
                ].map(([k, v]) => (
                  <div key={String(k)} className="bg-charcoal px-4 py-3">
                    <dt className="text-[11px] text-slate">{k}</dt>
                    <dd className="mt-0.5 font-mono text-xs break-all text-white">{v}</dd>
                  </div>
                ))}
              </dl>
            </Card>

            <Card title={`Credit ledger (${data.ledger.length})`}>
              <div className="max-h-96 overflow-y-auto">
                <div className="overflow-x-auto">
                <table className="min-w-[560px] w-full text-left text-xs">
                  <thead className="sticky top-0 bg-charcoal text-slate">
                    <tr className="border-b border-line-soft">
                      <th className="px-4 py-2 font-medium">When</th>
                      <th className="px-4 py-2 font-medium">Type</th>
                      <th className="px-4 py-2 font-medium">Details</th>
                      <th className="px-4 py-2 text-right font-medium">Amount</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line-soft text-slate-2">
                    {data.ledger.map((e, i) => (
                      <tr key={i}>
                        <td className="px-4 py-2 whitespace-nowrap">{new Date(e.createdAt).toLocaleString()}</td>
                        <td className="px-4 py-2">{e.kind.replace(/_/g, " ").toLowerCase()}</td>
                        <td className="px-4 py-2 text-slate">
                          {e.modelId ? `${e.modelId} · ${e.inputTokens ?? 0}/${e.outputTokens ?? 0} tok · raw ${formatUsd(e.rawCostMicro ?? 0, { precision: 4 })}` : (e.note ?? "")}
                        </td>
                        <td className="px-4 py-2 text-right font-mono">
                          {e.amountMicro < 0 ? "−" : "+"}
                          {formatUsd(Math.abs(e.amountMicro), { precision: 4 })}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
        </div>
              </div>
            </Card>

            <Card title={`Projects (${data.projects.length})`}>
              <ul className="divide-y divide-line-soft">
                {data.projects.length === 0 && <li className="px-4 py-6 text-center text-slate">No projects.</li>}
                {data.projects.map((p) => (
                  <li key={p.projectId} className="flex items-center gap-3 px-4 py-2.5">
                    <Link href={`/projects/view?sub=${encodeURIComponent(user.sub)}&id=${encodeURIComponent(p.projectId)}`} className="flex-1 truncate text-white hover:text-accent-300">
                      {p.name}
                    </Link>
                    {p.deployments.length > 0 && <span className="text-[11px] text-slate">{p.deployments.join(", ")}</span>}
                    <span className="text-xs text-slate">v{p.version}</span>
                    {p.publishedUrl && (
                      <a href={p.publishedUrl} target="_blank" rel="noreferrer noopener" className="inline-flex items-center gap-1 text-xs text-accent-300">
                        Live <ExternalLink className="size-3" />
                      </a>
                    )}
                  </li>
                ))}
              </ul>
            </Card>

            <Card title={`Code runs (${data.runs.length})`}>
              <ul className="divide-y divide-line-soft">
                {data.runs.length === 0 && <li className="px-4 py-6 text-center text-slate">No runs.</li>}
                {data.runs.map((r) => (
                  <li key={r.runId} className="flex flex-wrap items-center gap-3 px-4 py-2.5 text-xs">
                    <span className="font-mono text-white">{r.language}</span>
                    <StatusPill value={r.status} />
                    <span className="text-slate">{r.minutes ?? 0} min · {r.stopReason ?? "running"}</span>
                    <span className="ml-auto text-slate">{new Date(r.startedAt).toLocaleString()}</span>
                  </li>
                ))}
              </ul>
            </Card>

            <Card title={`Connected clouds (${data.integrations.length})`}>
              <ul className="divide-y divide-line-soft">
                {data.integrations.length === 0 && <li className="px-4 py-6 text-center text-slate">None connected.</li>}
                {data.integrations.map((i) => (
                  <li key={i.provider} className="flex items-center gap-3 px-4 py-2.5 text-xs">
                    <span className="text-white capitalize">{i.provider}</span>
                    <span className="text-slate">{i.account ?? ""}</span>
                    <span className="ml-auto font-mono text-slate">{i.tokenHint}</span>
                  </li>
                ))}
              </ul>
              <p className="border-t border-line-soft px-4 py-2 text-[11px] text-slate">Tokens are encrypted with KMS and are never shown to staff.</p>
            </Card>
          </div>

          <div className="space-y-4">
            <Card title="Actions">
              {!can.act(staff.role) ? (
                <p className="p-4 text-slate">Your role ({staff.role}) is read-only.</p>
              ) : isSelf ? (
                <p className="p-4 text-slate">This customer account uses your own email. Ask another staff member to make changes to it.</p>
              ) : (
                <div className="space-y-5 p-4">
                  <label className="block">
                    <span className="text-xs font-medium text-slate-2">Reason (required, saved to the audit log)</span>
                    <textarea
                      value={reason}
                      onChange={(e) => setReason(e.target.value)}
                      rows={2}
                      maxLength={500}
                      className="mt-1.5 block w-full rounded-lg border border-line bg-obsidian px-3 py-2 text-white outline-none focus:border-accent/70"
                      placeholder="e.g. Ticket #1234 – refund for failed generation"
                    />
                  </label>

                  <div>
                    <p className="text-xs font-medium text-slate-2">Account status</p>
                    <div className="mt-2 grid grid-cols-3 gap-2">
                      <button type="button" disabled={!reasonOk || busy !== null || user.status === "ACTIVE"} className="btn-outline px-2 py-2 text-xs"
                        onClick={() => void run("active", { action: "SET_STATUS", status: "ACTIVE", reason }, `Reactivate ${user.email}?`)}>
                        {busy === "active" ? <Loader2 className="size-3.5 animate-spin" /> : <PlayCircle className="size-3.5 text-success" />} Activate
                      </button>
                      <button type="button" disabled={!reasonOk || busy !== null || user.status === "SUSPENDED"} className="btn-outline px-2 py-2 text-xs"
                        onClick={() => void run("suspend", { action: "SET_STATUS", status: "SUSPENDED", reason }, `Suspend ${user.email}? They will be signed out everywhere.`)}>
                        {busy === "suspend" ? <Loader2 className="size-3.5 animate-spin" /> : <PauseCircle className="size-3.5 text-warning" />} Suspend
                      </button>
                      <button type="button" disabled={!can.ban(staff.role) || !reasonOk || busy !== null || user.status === "BANNED"} className="btn-outline px-2 py-2 text-xs"
                        title={can.ban(staff.role) ? undefined : "Requires ADMIN"}
                        onClick={() => void run("ban", { action: "SET_STATUS", status: "BANNED", reason }, `Ban ${user.email}? This blocks sign-in permanently.`)}>
                        {busy === "ban" ? <Loader2 className="size-3.5 animate-spin" /> : <Ban className="size-3.5 text-danger" />} Ban
                      </button>
                    </div>
                    {can.ban(staff.role) &&
                      (user.status === "PENDING_DELETION" ? (
                        <div className="mt-3 rounded-lg border border-warning/40 bg-warning/10 p-3 text-xs text-slate-2">
                          <p className="font-medium text-warning">
                            Closed{user.deletionRequestedAt ? ` on ${new Date(user.deletionRequestedAt).toLocaleDateString()}` : ""}.{" "}
                            {user.supersededBy ? "A new account was created with this email, so it is being permanently deleted." : user.purgeAfter ? `Permanently deleted on ${new Date(user.purgeAfter).toLocaleString()} unless restored.` : ""}
                          </p>
                          <div className="mt-2 flex flex-wrap gap-3">
                            {!user.supersededBy && (
                              <button type="button" disabled={!reasonOk || busy !== null} onClick={() => void run("restore", { action: "RESTORE_ACCOUNT", reason }, `Restore ${user.email}? They can sign in again with their old password.`)} className="btn-outline px-3 py-1.5 text-xs">
                                {busy === "restore" && <Loader2 className="size-3.5 animate-spin" />} Restore account
                              </button>
                            )}
                            <button type="button" disabled={!reasonOk || busy !== null} onClick={() => void deleteAccount(true)} className="text-xs text-danger hover:underline disabled:opacity-50">
                              Delete permanently now
                            </button>
                          </div>
                        </div>
                      ) : (
                        <button type="button" disabled={!reasonOk || busy !== null} onClick={() => void deleteAccount(false)} className="mt-2 inline-flex items-center gap-1.5 text-xs text-danger hover:underline disabled:opacity-50">
                          {busy === "delete" && <Loader2 className="size-3.5 animate-spin" />} Close account (customer request, 14-day restore window)
                        </button>
                      ))}
                  </div>

                  <div>
                    <p className="text-xs font-medium text-slate-2">Credit adjustment (USD, max ±${limit})</p>
                    <div className="mt-2 flex gap-2">
                      <input type="number" step="0.01" min={-limit} max={limit} value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="5.00"
                        aria-label="Amount in USD" className="w-full rounded-lg border border-line bg-obsidian px-3 py-2 font-mono text-white outline-none focus:border-accent/70" />
                      <button type="button" disabled={!reasonOk || !amountNum || Math.abs(amountNum) > limit || busy !== null} className="btn-primary shrink-0 px-4 py-2 text-xs"
                        onClick={() => void run("credit", { action: "ADJUST_CREDITS", amountUsd: amountNum, reason }, `${amountNum > 0 ? "Add" : "Remove"} $${Math.abs(amountNum).toFixed(2)} ${amountNum > 0 ? "to" : "from"} ${user.email}?`)}>
                        {busy === "credit" && <Loader2 className="size-3.5 animate-spin" />} Apply
                      </button>
                    </div>
                    <p className="mt-1 text-[11px] text-slate">Use a negative amount to deduct. A balance can never go below $0.</p>
                  </div>

                  {can.setPlan(staff.role) && (
                    <div>
                      <p className="text-xs font-medium text-slate-2">Plan override</p>
                      <div className="mt-2 flex gap-2">
                        <select value={plan} onChange={(e) => setPlan(e.target.value as Plan)} aria-label="Plan"
                          className="w-full rounded-lg border border-line bg-obsidian px-3 py-2 text-white outline-none focus:border-accent/70">
                          {(["FREE", "PAYG", "PRO", "SCALE", "TEAM"] as const).map((p) => <option key={p}>{p}</option>)}
                        </select>
                        <button type="button" disabled={!reasonOk || plan === user.plan || busy !== null} className="btn-outline shrink-0 px-4 py-2 text-xs"
                          onClick={() => void run("plan", { action: "SET_PLAN", plan, reason }, `Change ${user.email} to ${plan}?`)}>
                          {busy === "plan" && <Loader2 className="size-3.5 animate-spin" />} Save
                        </button>
                      </div>
                      <p className="mt-1 text-[11px] text-slate">Changes plan features only. Paid subscriptions are managed in Subscriptions.</p>
                    </div>
                  )}
                </div>
              )}
            </Card>

            <ReferralsCard sub={sub} canDecide={can.has(staff.role, "credit:approve")} />
            <Card title={`Fraud alerts (${data.fraudAlerts.length})`}>
              <ul className="divide-y divide-line-soft">
                {data.fraudAlerts.length === 0 && <li className="px-4 py-6 text-center text-slate">None.</li>}
                {data.fraudAlerts.map((a) => (
                  <li key={a.createdAt + a.kind} className="px-4 py-2.5 text-xs">
                    <div className="flex items-center justify-between">
                      <span className="text-white">{a.kind.replace(/_/g, " ").toLowerCase()}</span>
                      <StatusPill value={a.status} />
                    </div>
                    <p className="mt-1 text-slate">{new Date(a.createdAt).toLocaleString()}</p>
                  </li>
                ))}
              </ul>
            </Card>
          </div>
        </div>
      </div>
    </Shell>
  );
}

export default function UserViewPage() {
  return (
    <Suspense>
      <UserView />
    </Suspense>
  );
}

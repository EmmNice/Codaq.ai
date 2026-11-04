"use client";

import Link from "next/link";
import { useState } from "react";
import { ShieldCheck } from "lucide-react";
import { Alert } from "@codaq/ui";
import { Shell } from "@/components/shell";
import { useStaff } from "@/components/staff-session";
import { Card, ErrorNote, inputClass, LoadMore, Loading, Metric, MetricGrid, Pill, ReasonDialog, Table, Tabs, Td, num, useLoad, usePaged, when } from "@/components/ui";
import { adminApi, can, type FraudAlert } from "@/lib/admin-api";
import { PolicyEditor, RiskOverview } from "@/components/security-risk";

const KIND_LABEL: Record<string, string> = {
  PROMPT_RATE: "Prompt flood (temporary throttle)",
  SECURITY_REVIEW: "Security review needed",
  SECURITY_APPEAL: "Customer appeal",
  PAYMENT_DISPUTE: "Payment dispute / chargeback",
  SIGNUP_IP_RATE: "Sign-up flood from one IP",
  DISPOSABLE_EMAIL: "Disposable email",
  DUPLICATE_EMAIL: "Repeat free-credit attempt",
  LOOP_BREAKER: "AI fix loop stopped",
};

function Alerts() {
  const { staff } = useStaff();
  const [status, setStatus] = useState<"OPEN" | "RESOLVED" | "ALL">("OPEN");
  const [resolving, setResolving] = useState<FraudAlert | null>(null);
  const { items, cursor, error, loading, more, reload } = usePaged<FraudAlert>(
    async (c) => {
      const r = await adminApi.fraud({ status, cursor: c });
      return { items: r.alerts, cursor: r.cursor };
    },
    [status],
  );
  return (
    <Card
      title="FraudShield alerts"
      actions={
        <Tabs
          value={status}
          options={[
            { id: "OPEN", label: "Open" },
            { id: "RESOLVED", label: "Resolved" },
            { id: "ALL", label: "All" },
          ]}
          onChange={setStatus}
        />
      }
    >
      <ErrorNote error={error} />
      <Table head={["When", "Signal", "Subject", "Details", "Status", ""]} empty={!loading && items.length === 0 && `No ${status === "ALL" ? "" : status.toLowerCase()} alerts.`} minWidth={820}>
        {items.map((a) => (
          <tr key={a.id}>
            <Td className="text-xs whitespace-nowrap">{when(a.createdAt)}</Td>
            <Td className="text-white">{KIND_LABEL[a.kind] ?? a.kind.replace(/_/g, " ").toLowerCase()}</Td>
            <Td className="font-mono text-xs">
              {a.sub ? (
                <Link href={`/users/view?sub=${encodeURIComponent(a.sub)}`} className="text-accent-300 hover:underline">
                  {a.sub.slice(0, 13)}…
                </Link>
              ) : (
                a.ip
              )}
            </Td>
            <Td className="max-w-sm truncate font-mono text-[11px] text-slate" title={JSON.stringify(a.details)}>
              {a.resolution ? `Resolved by ${a.resolvedBy}: ${a.resolution}` : JSON.stringify(a.details ?? {})}
            </Td>
            <Td>
              <Pill value={a.status} />
            </Td>
            <Td className="text-right">
              {a.status === "OPEN" && can.act(staff.role) && (
                <button type="button" className="btn-outline px-3 py-1 text-xs" onClick={() => setResolving(a)}>
                  Resolve
                </button>
              )}
            </Td>
          </tr>
        ))}
      </Table>
      <LoadMore cursor={cursor} loading={loading} onClick={() => void more()} />
      <ReasonDialog
        open={Boolean(resolving)}
        title="Resolve this alert?"
        description="Resolving records your note; it doesn't change the account. Use Users to reactivate or suspend."
        confirmLabel="Resolve"
        onClose={() => setResolving(null)}
        onConfirm={async (reason) => {
          await adminApi.resolveFraud(resolving!.id, reason);
          await reload();
        }}
      />
    </Card>
  );
}

function IpBlocks() {
  const { staff } = useStaff();
  const { data, error, loading, refresh } = useLoad(() => adminApi.security(), []);
  const [ip, setIp] = useState("");
  const [dialog, setDialog] = useState<{ ip: string; block: boolean } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  return (
    <Loading show={!data && loading}>
      <ErrorNote error={error} />
      {data && (
        <div className="space-y-4">
          {notice && <Alert kind="success">{notice}</Alert>}
          <MetricGrid>
            <Metric label="Blocked IPs" value={num(data.blockedIps.length)} hint="Blocks expire after 7 days" />
            <Metric label="Edge protection (WAF)" value={data.wafEnabled ? "On" : "Off"} tone={data.wafEnabled ? "good" : "warn"} hint={data.wafEnabled ? "Blocked IPs are stopped at AWS WAF" : "Blocks are enforced by the API only on this stage"} />
            <Metric label="High-severity code findings (30d)" value={num(data.last30d.highSeverityFindings)} tone={data.last30d.highSeverityFindings ? "warn" : "good"} hint="In AI-written code; reported to the customer and auto-fixed" />
            <Metric label="Unverified claims (30d)" value={num(data.last30d.unverifiedClaims)} hint="AI replies claiming unproven success" />
          </MetricGrid>

          <Card
            title="Blocked IP addresses"
            actions={
              can.blockIp(staff.role) ? (
                <form
                  className="flex gap-2"
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (ip.trim()) setDialog({ ip: ip.trim(), block: true });
                  }}
                >
                  <input value={ip} onChange={(e) => setIp(e.target.value)} placeholder="IP address to block" aria-label="IP address to block" className={`${inputClass} w-44 py-1 text-xs`} />
                  <button type="submit" className="btn-outline px-3 py-1 text-xs" disabled={!ip.trim()}>
                    Block
                  </button>
                </form>
              ) : undefined
            }
          >
            <Table head={["IP", "Reason", "Blocked by", "Blocked", "Expires", ""]} empty={data.blockedIps.length === 0 && "No IPs are blocked."} minWidth={760}>
              {data.blockedIps.map((b) => (
                <tr key={b.ip}>
                  <Td mono className="text-white">
                    {b.ip}
                  </Td>
                  <Td className="max-w-xs text-xs text-slate-2">{b.reason}</Td>
                  <Td className="text-xs">{b.blockedBy}</Td>
                  <Td className="text-xs whitespace-nowrap">{when(b.blockedAt)}</Td>
                  <Td className="text-xs whitespace-nowrap">{when(b.expiresAt)}</Td>
                  <Td className="text-right">
                    {can.blockIp(staff.role) && (
                      <button type="button" className="btn-ghost px-2 py-1 text-xs" onClick={() => setDialog({ ip: b.ip, block: false })}>
                        Unblock
                      </button>
                    )}
                  </Td>
                </tr>
              ))}
            </Table>
          </Card>

          <Card title="Active protections">
            <ul className="divide-y divide-line-soft">
              {data.protections.map((p) => (
                <li key={p} className="flex items-start gap-2.5 px-4 py-2.5 text-slate-2">
                  <ShieldCheck className="mt-0.5 size-4 shrink-0 text-success" /> {p}
                </li>
              ))}
            </ul>
          </Card>

          <ReasonDialog
            open={Boolean(dialog)}
            title={dialog?.block ? `Block ${dialog.ip}?` : `Unblock ${dialog?.ip}?`}
            description={dialog?.block ? "Sign-ups and sign-ins from this address are refused for 7 days. Use sparingly: one IP is often shared by many real people (offices, campuses, mobile carriers)." : "Requests from this address are allowed again immediately."}
            confirmLabel={dialog?.block ? "Block" : "Unblock"}
            danger={dialog?.block}
            onClose={() => setDialog(null)}
            onConfirm={async (reason) => {
              if (dialog!.block) await adminApi.blockIp(dialog!.ip, reason);
              else await adminApi.unblockIp(dialog!.ip, reason);
              setNotice(dialog!.block ? `${dialog!.ip} blocked.` : `${dialog!.ip} unblocked.`);
              setIp("");
              await refresh();
            }}
          />
        </div>
      )}
    </Loading>
  );
}

export default function SecurityPage() {
  const [tab, setTab] = useState<"risk" | "alerts" | "network" | "policy">("risk");
  return (
    <Shell
      title="FraudShield & security"
      actions={
        <Tabs
          value={tab}
          options={[
            { id: "risk", label: "Risk & restrictions" },
            { id: "alerts", label: "Review cases" },
            { id: "network", label: "IP blocks & protections" },
            { id: "policy", label: "Policy" },
          ]}
          onChange={setTab}
        />
      }
    >
      {tab === "risk" ? <RiskOverview /> : tab === "alerts" ? <Alerts /> : tab === "network" ? <IpBlocks /> : <PolicyEditor />}
    </Shell>
  );
}

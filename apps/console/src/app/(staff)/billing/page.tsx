"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { Alert } from "@codaq/ui";
import { Shell } from "@/components/shell";
import { Bars, Card, ErrorNote, LoadMore, Loading, Metric, MetricGrid, Table, Td, inputClass, num, usd, when } from "@/components/ui";
import { adminApi, type Billing } from "@/lib/admin-api";

const KINDS = [
  { id: "", label: "All transactions" },
  { id: "PLAN_CREDIT", label: "Plan payments" },
  { id: "USAGE", label: "AI & runner usage" },
  { id: "ADMIN_ADJUSTMENT", label: "Staff adjustments" },
  { id: "SIGNUP_CREDIT", label: "Free sign-up credit" },
];

export default function BillingPage() {
  const [kind, setKind] = useState("");
  const [data, setData] = useState<Billing | null>(null);
  const [rows, setRows] = useState<Billing["transactions"]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  async function load(from: string | null) {
    setLoading(true);
    try {
      const r = await adminApi.billing({ kind, cursor: from });
      setData(r);
      setRows((prev) => (from ? [...prev, ...r.transactions] : r.transactions));
      setCursor(r.cursor);
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }
  useEffect(() => {
    // Intentional load on mount / kind change (loading starts true, so this doesn't cascade).
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kind]);

  const c = data?.credits;
  return (
    <Shell title="Billing & credits">
      <ErrorNote error={error} />
      <Loading show={!data && loading}>
        {data && c && (
          <div className="space-y-4 sm:space-y-6">
            {!data.paymentsEnabled && <Alert kind="info">Bachs isn&apos;t connected on this stage yet (add bachsSecretKey to the app secret and run scripts/bachs-webhook.ts), so no payments can be taken.</Alert>}
            <MetricGrid>
              <Metric label="Revenue (30 days)" value={usd(data.revenue.last30dMicro)} hint={`${num(data.revenue.invoices30d)} paid invoices`} />
              <Metric label="Revenue (all time)" value={usd(data.revenue.totalMicro)} />
              <Metric label="Customer credit outstanding" value={usd(c.outstandingCreditMicro)} hint={`Unused credit in ${num(c.counted)} existing account(s) · ${usd(c.reservedMicro, 4)} held for running jobs`} />
              <Metric label="Free credit granted (all time)" value={usd(c.grantedFreeMicro)} hint={`Incl. accounts since deleted · usage charged all time ${usd(c.chargedMicro)}`} />
            </MetricGrid>

            <div className="grid gap-4 xl:grid-cols-[1fr_380px]">
              <Card title="Last 30 days: revenue vs usage charged">
                <Bars data={data.revenue.daily} a="revenueMicro" b="chargedMicro" labelA="Revenue" labelB="Usage charged" format={(n) => usd(n)} />
              </Card>
              <Card title="Plans">
                <Table head={["Plan", "Price", "Credits", "Customers"]} minWidth={340}>
                  {data.plans.map((p) => (
                    <tr key={p.id}>
                      <Td className="text-white">{p.name}</Td>
                      <Td mono>{p.priceMicro ? `${usd(p.priceMicro, 0)}/mo` : "free"}</Td>
                      <Td mono>{usd(p.creditsMicro, 0)}</Td>
                      <Td mono>{num(p.subscribers)}</Td>
                    </tr>
                  ))}
                </Table>
                <p className="border-t border-line-soft px-4 py-2 text-[11px] text-slate">
                  {num(c.counted)} customer accounts counted{c.complete ? "" : " (partial: too many to count in one request)"}. Status: {Object.entries(c.byStatus).map(([s, n]) => `${s.toLowerCase()} ${n}`).join(" · ") || "—"}
                </p>
              </Card>
            </div>

            <Card
              title="Transactions"
              actions={
                <select aria-label="Type" value={kind} onChange={(e) => setKind(e.target.value)} className={`${inputClass} w-auto py-1 text-xs`}>
                  {KINDS.map((k) => (
                    <option key={k.id} value={k.id}>
                      {k.label}
                    </option>
                  ))}
                </select>
              }
            >
              <Table head={["When", "Customer", "Type", "Details", "Credit change", "Paid"]} empty={!loading && rows.length === 0 && "No transactions."} minWidth={820}>
                {rows.map((t, i) => (
                  <tr key={`${t.createdAt}-${i}`}>
                    <Td className="text-xs whitespace-nowrap">{when(t.createdAt)}</Td>
                    <Td className="text-xs">
                      <Link href={`/users/view?sub=${encodeURIComponent(t.sub)}`} className="text-accent-300 hover:underline">
                        account
                      </Link>
                    </Td>
                    <Td className="text-xs">{t.kind.replace(/_/g, " ").toLowerCase()}</Td>
                    <Td className="max-w-xs text-xs text-slate">{[t.plan, t.modelId, t.reason].filter(Boolean).join(" · ") || "—"}</Td>
                    <Td mono className={t.amountMicro < 0 ? "text-slate-2" : "text-success"}>
                      {t.amountMicro < 0 ? "−" : "+"}
                      {usd(Math.abs(t.amountMicro), 4)}
                    </Td>
                    <Td mono>{t.paidMicro ? usd(t.paidMicro) : "—"}</Td>
                  </tr>
                ))}
              </Table>
              <LoadMore cursor={cursor} loading={loading} onClick={() => void load(cursor)} />
            </Card>
          </div>
        )}
      </Loading>
    </Shell>
  );
}

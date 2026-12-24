"use client";

import { useState } from "react";
import { Alert } from "@codaq/ui";
import { Shell } from "@/components/shell";
import { useStaff } from "@/components/staff-session";
import { Bars, Card, ErrorNote, Loading, Metric, MetricGrid, RefreshButton, Table, Tabs, Td, ago, dollars, num, useLoad } from "@/components/ui";
import { adminApi, can } from "@/lib/admin-api";

const RANGES = [
  { id: "7", label: "7 days" },
  { id: "30", label: "30 days" },
  { id: "90", label: "90 days" },
] as const;
type Range = (typeof RANGES)[number]["id"];

export default function AiUsagePage() {
  const { staff } = useStaff();
  const allowed = can.has(staff.role, ["ai:read", "billing:read"]);
  const [range, setRange] = useState<Range>("30");
  const { data, error, loading, refresh } = useLoad(() => (allowed ? adminApi.aiUsage(Number(range)) : Promise.resolve(null)), [allowed, range]);

  if (!allowed) {
    return (
      <Shell title="AI usage on AWS">
        <Alert kind="info">Your role doesn&apos;t include AI usage.</Alert>
      </Shell>
    );
  }

  return (
    <Shell
      title="AI usage on AWS"
      actions={
        <>
          <Tabs value={range} options={RANGES as unknown as { id: Range; label: string }[]} onChange={setRange} />
          <RefreshButton onClick={() => void refresh()} loading={loading} />
        </>
      }
    >
      <ErrorNote error={error} />
      <Loading show={(!data || data.days !== Number(range)) && loading}>
        {data && (
          <div className="space-y-4 sm:space-y-6">
            <MetricGrid>
              <Metric label="Estimated AWS AI cost" value={dollars(data.estimatedTotalUsd)} hint={`Last ${data.days} days, tokens × list price`} />
              <Metric label="Most used model" value={data.mostUsed?.label ?? "—"} hint={data.mostUsed ? `${num(data.mostUsed.invocations)} calls` : undefined} />
              <Metric
                label="Most expensive model"
                value={data.mostExpensive?.label ?? "—"}
                hint={data.mostExpensive?.estimatedCostUsd != null ? `${dollars(data.mostExpensive.estimatedCostUsd)} estimated` : undefined}
              />
              <Metric
                label="Billed by AWS (Cost Explorer)"
                value={data.billed ? dollars(data.billed.usd) : "not available yet"}
                hint={data.billed ? `Checked ${ago(data.billed.at)} · ${data.billed.byService.map((s) => `${s.service} ${dollars(s.usd)}`).join(" · ") || "no Bedrock charges"}` : "AWS can take a day to report costs"}
              />
            </MetricGrid>

            <div className="grid gap-4 xl:grid-cols-[1fr_320px]">
              <Card title="Estimated cost per day">
                {data.daily.length ? <Bars data={data.daily} a="usd" labelA="Estimated cost" format={(n) => dollars(n)} /> : <p className="px-4 py-10 text-center text-slate">No usage in this period.</p>}
              </Card>
              <Card title="Support assistant">
                <dl className="space-y-2.5 p-4 text-xs">
                  <div className="flex justify-between gap-2">
                    <dt className="text-slate">Questions answered</dt>
                    <dd className="font-mono text-white">{num(data.supportAssistant.requests)}</dd>
                  </div>
                  <div className="flex justify-between gap-2">
                    <dt className="text-slate">Raw AWS cost</dt>
                    <dd className="font-mono text-white">{dollars(data.supportAssistant.rawUsd)}</dd>
                  </div>
                  <div className="flex justify-between gap-2">
                    <dt className="text-slate">Handed to a person</dt>
                    <dd className="font-mono text-white">{num(data.supportAssistant.handoffs)}</dd>
                  </div>
                </dl>
              </Card>
            </div>

            <Card title="Per model">
              <Table
                head={["Model", "Calls", "Input tokens", "Output tokens", "Est. cost", "Codaq-billed requests", "Charged to customers", "Throttles / errors"]}
                empty={data.models.length === 0 && "No Bedrock calls in this period."}
                minWidth={1000}
              >
                {data.models.map((m) => (
                  <tr key={m.bedrockModelId}>
                    <Td>
                      <p className="text-white">{m.label}</p>
                      <p className="text-[11px] text-slate" title={m.bedrockModelId}>
                        {m.provider}
                        {!m.id && " · not in Codaq's catalog"}
                      </p>
                    </Td>
                    <Td mono>{num(m.invocations)}</Td>
                    <Td mono>{num(m.inputTokens)}</Td>
                    <Td mono>{num(m.outputTokens)}</Td>
                    <Td mono>{m.estimatedCostUsd == null ? "—" : dollars(m.estimatedCostUsd)}</Td>
                    <Td mono>{num(m.codaqRequests)}</Td>
                    <Td mono>{dollars(m.codaqChargedUsd)}</Td>
                    <Td mono className={m.throttles || m.errors ? "text-warning" : undefined}>
                      {num(m.throttles)} / {num(m.errors)}
                    </Td>
                  </tr>
                ))}
              </Table>
              <p className="border-t border-line-soft px-4 py-2 text-[11px] text-slate">
                Usage comes from Amazon Bedrock&apos;s own metrics, so it includes calls Codaq doesn&apos;t bill (design reviews, evals, the support assistant).
              </p>
            </Card>
          </div>
        )}
      </Loading>
    </Shell>
  );
}

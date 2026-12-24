/**
 * What each AI model consumes on AWS. Bedrock reports every call to CloudWatch (AWS/Bedrock,
 * per ModelId): invocations and input/output tokens. That's the source of truth for usage, so it
 * also counts calls Codaq didn't bill (design reviews, evals, the support assistant, other apps in
 * the account). Cost is tokens × the catalog price; Cost Explorer's billed Bedrock total is shown
 * alongside when AWS returns it (cached, since each Cost Explorer call is charged).
 */
import { CloudWatchClient, GetMetricDataCommand, ListMetricsCommand, type MetricDataQuery } from "@aws-sdk/client-cloudwatch";
import { CostExplorerClient, GetCostAndUsageCommand } from "@aws-sdk/client-cost-explorer";
import { GetCommand, PutCommand } from "@aws-sdk/lib-dynamodb";
import { MODELS, type ModelSpec } from "@codaq/core";
import { ddb, nowIso } from "../lib/db.js";
import { env } from "../lib/env.js";
import { dailyCounters } from "./common.js";

const cw = new CloudWatchClient({});
const ce = new CostExplorerClient({ region: "us-east-1" });
const byBedrockId = new Map<string, ModelSpec>(Object.values(MODELS).map((m) => [m.bedrockModelId, m]));

async function bedrockModelIds(): Promise<string[]> {
  const ids = new Set<string>();
  let token: string | undefined;
  do {
    const r = await cw.send(new ListMetricsCommand({ Namespace: "AWS/Bedrock", MetricName: "Invocations", NextToken: token }));
    for (const m of r.Metrics ?? []) for (const d of m.Dimensions ?? []) if (d.Name === "ModelId" && d.Value) ids.add(d.Value);
    token = r.NextToken;
  } while (token);
  return [...ids];
}

/** Bedrock's billed total for the period from Cost Explorer, cached for six hours. */
async function billedBedrock(start: string, end: string): Promise<{ usd: number; byService: { service: string; usd: number }[]; at: string } | null> {
  const key = { PK: "CACHE", SK: `CE#bedrock#${start}#${end}` };
  const hit = (await ddb.send(new GetCommand({ TableName: env.tableName, Key: key }))).Item;
  if (hit && Date.now() - Date.parse(String(hit.at)) < 6 * 3_600_000) return hit.value as { usd: number; byService: { service: string; usd: number }[]; at: string };
  try {
    const r = await ce.send(
      new GetCostAndUsageCommand({
        TimePeriod: { Start: start, End: end },
        Granularity: "MONTHLY",
        Metrics: ["UnblendedCost"],
        GroupBy: [{ Type: "DIMENSION", Key: "SERVICE" }],
        // Usage only: AWS credits are separate records that would otherwise net the cost to $0.
        Filter: { Dimensions: { Key: "RECORD_TYPE", Values: ["Usage"] } },
      }),
    );
    const totals = new Map<string, number>();
    for (const period of r.ResultsByTime ?? [])
      for (const g of period.Groups ?? []) {
        const service = g.Keys?.[0] ?? "";
        // Bedrock itself plus the model providers' Marketplace listings ("Claude … (Amazon Bedrock Edition)").
        if (/bedrock/i.test(service)) totals.set(service, (totals.get(service) ?? 0) + Number(g.Metrics?.UnblendedCost?.Amount ?? 0));
      }
    const byService = [...totals].map(([service, usd]) => ({ service, usd: Math.round(usd * 100) / 100 })).sort((a, b) => b.usd - a.usd);
    const value = { usd: Math.round(byService.reduce((s, x) => s + x.usd, 0) * 100) / 100, byService, at: nowIso() };
    await ddb.send(new PutCommand({ TableName: env.tableName, Item: { ...key, value, at: value.at, ttl: Math.floor(Date.now() / 1000) + 86_400 } }));
    return value;
  } catch (e) {
    console.warn("cost explorer unavailable", (e as Error).name);
    return (hit?.value as { usd: number; byService: { service: string; usd: number }[]; at: string } | undefined) ?? null;
  }
}

export async function aiUsage(daysParam: number) {
  const days = Math.min(Math.max(Math.round(daysParam) || 30, 1), 90);
  const end = new Date();
  const start = new Date(end.getTime() - days * 86_400_000);
  const ids = await bedrockModelIds();
  const metrics = ["Invocations", "InputTokenCount", "OutputTokenCount", "InvocationThrottles", "InvocationClientErrors", "InvocationServerErrors"] as const;
  const queries: MetricDataQuery[] = ids.flatMap((id, i) =>
    metrics.map((metric, j) => ({ Id: `m${i}_${j}`, MetricStat: { Metric: { Namespace: "AWS/Bedrock", MetricName: metric, Dimensions: [{ Name: "ModelId", Value: id }] }, Period: 86_400, Stat: "Sum" }, ReturnData: true })),
  );
  const values = new Map<string, { timestamps: Date[]; values: number[] }>();
  for (let i = 0; i < queries.length; i += 500) {
    let token: string | undefined;
    do {
      const r = await cw.send(new GetMetricDataCommand({ MetricDataQueries: queries.slice(i, i + 500), StartTime: start, EndTime: end, NextToken: token }));
      for (const m of r.MetricDataResults ?? []) {
        const prev = values.get(m.Id!) ?? { timestamps: [], values: [] };
        values.set(m.Id!, { timestamps: [...prev.timestamps, ...(m.Timestamps ?? [])], values: [...prev.values, ...(m.Values ?? [])] });
      }
      token = r.NextToken;
    } while (token);
  }
  const sum = (id: string) => (values.get(id)?.values ?? []).reduce((s, v) => s + v, 0);

  const { total } = await dailyCounters(days);
  const daily = new Map<string, number>();
  const models = ids
    .map((bedrockId, i) => {
      const spec = byBedrockId.get(bedrockId);
      const [inv, inTok, outTok, throttles, clientErr, serverErr] = metrics.map((_, j) => sum(`m${i}_${j}`));
      const costUsd = spec ? ((inTok ?? 0) * spec.pricing.input + (outTok ?? 0) * spec.pricing.output) / 1e9 : null;
      if (spec) {
        const series = values.get(`m${i}_1`);
        series?.timestamps.forEach((t, k) => {
          const day = t.toISOString().slice(0, 10);
          const out = values.get(`m${i}_2`)?.values[values.get(`m${i}_2`)!.timestamps.findIndex((x) => x.getTime() === t.getTime())] ?? 0;
          daily.set(day, (daily.get(day) ?? 0) + ((series.values[k] ?? 0) * spec.pricing.input + out * spec.pricing.output) / 1e9);
        });
      }
      return {
        bedrockModelId: bedrockId,
        id: spec?.id ?? null,
        label: spec?.label ?? bedrockId,
        provider: spec?.provider ?? bedrockId.replace(/^(us|global)\./, "").split(".")[0],
        invocations: inv ?? 0,
        inputTokens: inTok ?? 0,
        outputTokens: outTok ?? 0,
        throttles: throttles ?? 0,
        errors: (clientErr ?? 0) + (serverErr ?? 0),
        estimatedCostUsd: costUsd === null ? null : Math.round(costUsd * 100) / 100,
        // What Codaq recorded and charged customers for this model (billed requests only).
        codaqRequests: spec ? (total[`model_${spec.id}_count`] ?? 0) : 0,
        codaqChargedUsd: spec ? Math.round((total[`model_${spec.id}_chargedMicro`] ?? 0) / 10_000) / 100 : 0,
      };
    })
    .filter((m) => m.invocations > 0)
    .sort((a, b) => (b.estimatedCostUsd ?? 0) - (a.estimatedCostUsd ?? 0));

  const billed = await billedBedrock(start.toISOString().slice(0, 10), end.toISOString().slice(0, 10));
  const mostUsed = [...models].sort((a, b) => b.invocations - a.invocations)[0] ?? null;
  return {
    days,
    from: start.toISOString(),
    to: end.toISOString(),
    models,
    mostUsed: mostUsed && { label: mostUsed.label, invocations: mostUsed.invocations },
    mostExpensive: models[0] && { label: models[0].label, estimatedCostUsd: models[0].estimatedCostUsd },
    estimatedTotalUsd: Math.round(models.reduce((s, m) => s + (m.estimatedCostUsd ?? 0), 0) * 100) / 100,
    daily: [...daily].sort(([a], [b]) => a.localeCompare(b)).map(([day, usd]) => ({ day, usd: Math.round(usd * 100) / 100 })),
    billed,
    supportAssistant: { requests: total.support_ai_requests ?? 0, rawUsd: Math.round((total.support_ai_raw_micro ?? 0) / 10_000) / 100, handoffs: total.support_ai_handoffs ?? 0 },
  };
}

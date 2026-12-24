/**
 * Daily billing for app databases (Aurora DSQL). Runs shortly after midnight UTC and charges
 * each database's owner for the previous UTC day: TotalDPU (sum) and ClusterStorageSize (average)
 * from CloudWatch, priced with DSQL_PRICE and the platform markup. One ledger entry per database
 * per day (kind DB_USAGE); re-running a day charges nothing twice.
 *
 * Invoke with { "day": "YYYY-MM-DD" } to (re)bill a specific day.
 */
import { CloudWatchClient, GetMetricDataCommand, type MetricDataQuery } from "@aws-sdk/client-cloudwatch";
import { dbDayCharge, rateForPlan, type MarkupRate } from "@codaq/core";
import { listAppDatabases, markDbPaid } from "../lib/app-db.js";
import { chargeUsage, getProfile } from "../lib/ledger.js";
import { platformConfig } from "../lib/platform-config.js";

const cw = new CloudWatchClient({});

function yesterdayUtc(): string {
  return new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
}

/** Usage of up to 250 clusters for one UTC day, in a single CloudWatch call per batch. */
async function usage(clusterIds: string[], day: string): Promise<Map<string, { dpu: number; storageBytes: number }>> {
  const start = new Date(`${day}T00:00:00Z`);
  const end = new Date(start.getTime() + 86_400_000);
  const out = new Map<string, { dpu: number; storageBytes: number }>();
  for (let i = 0; i < clusterIds.length; i += 250) {
    const batch = clusterIds.slice(i, i + 250);
    const queries: MetricDataQuery[] = batch.flatMap((id, n) => [
      { Id: `d${n}`, MetricStat: { Metric: { Namespace: "AWS/AuroraDSQL", MetricName: "TotalDPU", Dimensions: [{ Name: "ClusterId", Value: id }] }, Period: 86_400, Stat: "Sum" } },
      { Id: `s${n}`, MetricStat: { Metric: { Namespace: "AWS/AuroraDSQL", MetricName: "ClusterStorageSize", Dimensions: [{ Name: "ClusterId", Value: id }] }, Period: 86_400, Stat: "Average" } },
    ]);
    let token: string | undefined;
    const values: Record<string, number> = {};
    do {
      const r = await cw.send(new GetMetricDataCommand({ StartTime: start, EndTime: end, MetricDataQueries: queries, NextToken: token }));
      for (const m of r.MetricDataResults ?? []) values[m.Id!] = (values[m.Id!] ?? 0) + (m.Values ?? []).reduce((a, b) => a + b, 0);
      token = r.NextToken;
    } while (token);
    batch.forEach((id, n) => out.set(id, { dpu: values[`d${n}`] ?? 0, storageBytes: values[`s${n}`] ?? 0 }));
  }
  return out;
}

export async function main(event: { day?: string } = {}) {
  const day = event.day && /^\d{4}-\d{2}-\d{2}$/.test(event.day) ? event.day : yesterdayUtc();
  const dbs = await listAppDatabases();
  if (!dbs.length) {
    console.log(JSON.stringify({ job: "db-usage", day, databases: 0 }));
    return { day, databases: 0 };
  }
  const config = await platformConfig();
  // Each database is billed at its owner's rate (Pay as you go accounts have their own markup).
  const rates = new Map<string, MarkupRate>();
  const rateOf = async (sub: string) => {
    if (!rates.has(sub)) rates.set(sub, rateForPlan(config, (await getProfile(sub))?.plan));
    return rates.get(sub)!;
  };
  const used = await usage(
    dbs.map((d) => d.clusterId),
    day,
  );
  let charged = 0;
  let raw = 0;
  let shortfall = 0;
  let billed = 0;
  for (const db of dbs) {
    const u = used.get(db.clusterId) ?? { dpu: 0, storageBytes: 0 };
    const cost = dbDayCharge(u, await rateOf(db.sub));
    if (cost.chargeMicro <= 0) continue;
    try {
      const r = await chargeUsage({
        sub: db.sub,
        kind: "DB_USAGE",
        chargeMicro: cost.chargeMicro,
        rawMicro: cost.rawMicro,
        idempotencyKey: `DB#${db.projectId}#${day}`,
        details: { projectId: db.projectId, day, dpu: Math.round(u.dpu), storageBytes: Math.round(u.storageBytes), note: `Database usage ${day}` },
      });
      if (r.duplicate) continue;
      await markDbPaid(db.projectId, r.shortfall === 0);
      billed++;
      charged += r.charged;
      shortfall += r.shortfall;
      raw += cost.rawMicro;
    } catch (e) {
      console.error("db usage charge failed", { projectId: db.projectId, error: (e as Error).message });
    }
  }
  const summary = { job: "db-usage", day, databases: dbs.length, billed, rawMicro: raw, chargedMicro: charged, shortfallMicro: shortfall };
  console.log(JSON.stringify(summary));
  return summary;
}

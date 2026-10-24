/**
 * What an app's managed database (Aurora DSQL) costs Codaq, per day. Prices from the AWS Price
 * List API, us-east-1 (AuroraDSQL): USE1-DSQL-DistributedProcessingUnits $0.000008 per DPU and
 * USE1-DSQL-Storage-ByteHrs $0.33 per GB-month. Users are charged this raw cost times the
 * platform's markup, once a day, from CloudWatch usage (TotalDPU, ClusterStorageSize).
 */
import type { MarkupRate } from "./billing.js";
import { applyMultiplier } from "./billing.js";

export const DSQL_PRICE = {
  /** $0.000008 per DPU = 8,000 nano-USD. */
  dpuNano: 8_000,
  /** $0.33 per GB-month = 330,000,000 nano-USD. */
  storageGbMonthNano: 330_000_000,
} as const;

/** Hours in the month AWS bills storage by (730 h). */
const HOURS_PER_MONTH = 730;

export interface DbDayUsage {
  /** Sum of TotalDPU over the day. */
  dpu: number;
  /** Average ClusterStorageSize over the day, in bytes. */
  storageBytes: number;
}

/** Raw AWS cost of one database-day, in nano-USD. */
export function dbDayRawNano(u: DbDayUsage): number {
  const dpu = Math.max(0, u.dpu) * DSQL_PRICE.dpuNano;
  const gb = Math.max(0, u.storageBytes) / 1e9;
  const storage = (gb * DSQL_PRICE.storageGbMonthNano * 24) / HOURS_PER_MONTH;
  return Math.ceil(dpu + storage);
}

/** What the user is charged for one database-day (micro-USD, rounded up), and the raw cost. */
export function dbDayCharge(u: DbDayUsage, rate: MarkupRate): { rawMicro: number; chargeMicro: number } {
  const rawNano = dbDayRawNano(u);
  return { rawMicro: Math.ceil(rawNano / 1000), chargeMicro: rawNano > 0 ? applyMultiplier(rawNano, rate) : 0 };
}

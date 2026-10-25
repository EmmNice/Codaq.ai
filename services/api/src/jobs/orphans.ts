/**
 * Settling a task whose worker died (Lambda timeout or crash). Used by the worker's failure
 * handler (immediately, via the async-invoke on-failure destination) and by the sweeper
 * (backstop, for reservations older than RESERVATION_TTL_SECONDS).
 *
 * The task is charged what it had metered so far (model calls, workspace time, design reviews;
 * see onCharge in worker/agent-run.ts), the rest is refunded, and its raw cost enters the day
 * stats that the spend caps read. Settling is idempotent, so both paths can run.
 */
import { ECSClient, StopTaskCommand } from "@aws-sdk/client-ecs";
import { GetCommand } from "@aws-sdk/lib-dynamodb";
import { keys, safeRate } from "@codaq/core";
import { ddb } from "../lib/db.js";
import { env } from "../lib/env.js";
import { getProfile, settle, type SettleResult } from "../lib/ledger.js";

const ecs = new ECSClient({});

export interface ReservationItem {
  sub: string;
  generationId: string;
  amountMicro: number;
  meteredMicro?: number;
  rateNum?: number;
  rateDen?: number;
  modelId: string;
  projectId: string;
  workspaceTaskArn?: string;
  /** Free security-fix task: nothing to charge, but Codaq still paid for it. */
  freeTask?: boolean;
  rawEstMicro?: number;
}

/** Charge for an orphaned reservation: what was metered, never more than was reserved. */
export function orphanCharge(r: Pick<ReservationItem, "amountMicro" | "meteredMicro" | "rateNum" | "rateDen" | "freeTask" | "rawEstMicro">) {
  // A crashed free task: its real cost is unknown, so record its full estimate (fails closed on
  // the platform caps instead of subtracting spend Codaq actually paid for).
  if (r.freeTask) return { chargeMicro: 0, rawCostMicro: Math.max(0, Number(r.rawEstMicro ?? 0)) };
  const chargeMicro = Math.max(0, Math.min(Number(r.meteredMicro ?? 0), Number(r.amountMicro)));
  // Raw cost isn't known after a crash; derive it from the task's own markup.
  const rate = safeRate({ numerator: Number(r.rateNum), denominator: Number(r.rateDen) });
  return { chargeMicro, rawCostMicro: Math.ceil((chargeMicro * rate.denominator) / rate.numerator) };
}

export async function getReservation(sub: string, generationId: string): Promise<ReservationItem | null> {
  const r = await ddb.send(new GetCommand({ TableName: env.tableName, Key: keys.reservation(sub, generationId), ConsistentRead: true }));
  return (r.Item as ReservationItem | undefined) ?? null;
}

export async function settleOrphan(r: ReservationItem, reason: string): Promise<SettleResult> {
  if (r.workspaceTaskArn && env.runnerClusterOrNull) {
    await ecs
      .send(new StopTaskCommand({ cluster: env.runnerClusterOrNull, task: r.workspaceTaskArn, reason: `codaq: ${reason}` }))
      .catch((e) => console.warn("could not stop orphaned workspace", e));
  }
  const profile = await getProfile(String(r.sub));
  const { chargeMicro, rawCostMicro } = orphanCharge(r);
  return settle({
    sub: String(r.sub),
    generationId: String(r.generationId),
    reservedMicro: Number(r.amountMicro),
    chargeMicro,
    rawCostMicro,
    modelId: String(r.modelId),
    projectId: String(r.projectId),
    inputTokens: 0,
    outputTokens: 0,
    plan: profile?.plan ?? "FREE",
    reason,
  });
}

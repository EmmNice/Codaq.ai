/**
 * Run records and billing for the code runner. Shared by the API handler (start/status/stop)
 * and the reaper (idle and time-limit shutdowns).
 *
 * Billing: when a run starts, the cost of its maximum length is reserved from the user's
 * balance (same atomic reservation as AI generations). When it stops, the started minutes are
 * charged at 3x the AWS cost and the rest is refunded.
 */
import { DescribeTasksCommand, ECSClient, StopTaskCommand, type Task } from "@aws-sdk/client-ecs";
import { DeleteCommand, GetCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { runnerChargeMicro, safeRate, type RunLanguage, type RunStatus } from "@codaq/core";
import { ddb, nowIso } from "../lib/db.js";
import { env } from "../lib/env.js";
import { addStats, getProfile, settle } from "../lib/ledger.js";
import { DAY, hit } from "../lib/rate.js";

export const RUNNER_MODEL_ID = "code-runner";
const ecs = new ECSClient({});

export interface RunRecord {
  PK: string;
  SK: string;
  runId: string;
  sub: string;
  projectId: string;
  language: RunLanguage;
  status: RunStatus;
  taskArn: string;
  token: string;
  reservedMicro: number;
  /** Markup rate captured when the run was reserved; the final charge uses this exact rate. */
  rateNum?: number;
  rateDen?: number;
  startedAt: string;
  lastActivityAt: string;
  /** The run is stopped at this time even if it's still in use. */
  maxEndsAt: string;
  privateIp?: string;
  stoppedAt?: string;
  stopReason?: string;
  chargedMicro?: number;
  minutes?: number;
}

export const runKey = (sub: string, runId: string) => ({ PK: `USER#${sub}`, SK: `RUN#${runId}` });
export const tokenKey = (token: string) => ({ PK: `RUNTOKEN#${token}`, SK: "TOKEN" });
/** GSI1 partition listing runs that are not finished yet (used by the reaper). */
export const ACTIVE_RUNS = "RUN#ACTIVE";

export async function getRun(sub: string, runId: string): Promise<RunRecord | null> {
  const r = await ddb.send(new GetCommand({ TableName: env.tableName, Key: runKey(sub, runId), ConsistentRead: true }));
  return (r.Item as RunRecord | undefined) ?? null;
}

export async function describeTask(taskArn: string): Promise<Task | undefined> {
  const r = await ecs.send(new DescribeTasksCommand({ cluster: env.runnerCluster, tasks: [taskArn] }));
  return r.tasks?.[0];
}

export function privateIpOf(task: Task | undefined): string | undefined {
  return task?.attachments?.flatMap((a) => a.details ?? []).find((d) => d.name === "privateIPv4Address")?.value;
}

/** Marks the run as used now (preview request or editor heartbeat). */
export async function touch(run: RunRecord) {
  await ddb.send(
    new UpdateCommand({
      TableName: env.tableName,
      Key: runKey(run.sub, run.runId),
      UpdateExpression: "SET lastActivityAt = :now",
      ConditionExpression: "#s IN (:starting, :running)",
      ExpressionAttributeNames: { "#s": "status" },
      ExpressionAttributeValues: { ":now": nowIso(), ":starting": "STARTING", ":running": "RUNNING" },
    }),
  ).catch(() => undefined);
}

/**
 * Stops the container (if needed) and settles billing exactly once. Safe to call repeatedly:
 * only the caller that flips the record out of STARTING/RUNNING does the settlement.
 */
export async function finishRun(run: RunRecord, reason: string, task?: Task): Promise<RunRecord> {
  try {
    await ddb.send(
      new UpdateCommand({
        TableName: env.tableName,
        Key: runKey(run.sub, run.runId),
        UpdateExpression: "SET #s = :stopping, stopReason = :reason",
        ConditionExpression: "#s IN (:starting, :running)",
        ExpressionAttributeNames: { "#s": "status" },
        ExpressionAttributeValues: { ":stopping": "STOPPING", ":reason": reason, ":starting": "STARTING", ":running": "RUNNING" },
      }),
    );
  } catch {
    return (await getRun(run.sub, run.runId)) ?? run; // someone else is finishing it
  }

  if (task?.lastStatus !== "STOPPED") {
    await ecs.send(new StopTaskCommand({ cluster: env.runnerCluster, task: run.taskArn, reason: `codaq: ${reason}` })).catch((e) => console.warn("stopTask failed", e));
  }

  const startedMs = new Date(task?.startedAt ?? task?.createdAt ?? run.startedAt).getTime();
  const endMs = Math.min(task?.stoppedAt ? new Date(task.stoppedAt).getTime() : Date.now(), new Date(run.maxEndsAt).getTime() + 60_000);
  const minutes = Math.max(1, Math.ceil((endMs - startedMs) / 60_000));
  // Charge at the exact rate the run reserved at (falls back to 3× for older records).
  const { rawMicro, chargeMicro } = runnerChargeMicro(minutes, safeRate({ numerator: run.rateNum, denominator: run.rateDen }));
  const profile = await getProfile(run.sub);

  const settled = await settle({
    sub: run.sub,
    generationId: run.runId,
    reservedMicro: run.reservedMicro,
    chargeMicro,
    rawCostMicro: rawMicro,
    modelId: RUNNER_MODEL_ID,
    projectId: run.projectId,
    inputTokens: 0,
    outputTokens: 0,
    plan: profile?.plan ?? "FREE",
    reason: `run:${reason}`,
  });
  await hit("RUNMIN", run.sub, DAY, minutes);

  await ddb.send(
    new UpdateCommand({
      TableName: env.tableName,
      Key: runKey(run.sub, run.runId),
      UpdateExpression: "SET #s = :stopped, stoppedAt = :now, minutes = :m, chargedMicro = :c REMOVE GSI1PK, GSI1SK",
      ExpressionAttributeNames: { "#s": "status" },
      ExpressionAttributeValues: { ":stopped": "STOPPED", ":now": nowIso(), ":m": minutes, ":c": settled.chargedMicro },
    }),
  );
  await ddb.send(new DeleteCommand({ TableName: env.tableName, Key: tokenKey(run.token) }));
  const outcome = /crash|fail/i.test(reason) ? "failed" : /idle|time limit/i.test(reason) ? "auto_stopped" : "stopped";
  await addStats({ runs_finished: 1, [`runs_${outcome}`]: 1, run_minutes: minutes, [`runs_${run.language}`]: 1 });
  return { ...run, status: "STOPPED", minutes, chargedMicro: settled.chargedMicro, stopReason: reason };
}

/** The user's container in a run task (the hardened task also has a short-lived "init" container). */
export function appContainer(task: { containers?: { name?: string; exitCode?: number }[] } | undefined) {
  return task?.containers?.find((c) => c.name === "app") ?? task?.containers?.[0];
}

/**
 * Runs every minute. Stops runs that:
 *  - have been idle (no preview request, no editor heartbeat) for RUNNER_LIMITS.idleMinutes,
 *  - reached their maximum length, or
 *  - whose container already exited or crashed,
 * and settles their billing.
 */
import { QueryCommand } from "@aws-sdk/lib-dynamodb";
import { RUNNER_LIMITS } from "@codaq/core";
import { ddb } from "../lib/db.js";
import { env } from "../lib/env.js";
import { ACTIVE_RUNS, describeTask, finishRun, type RunRecord, appContainer } from "./runs.js";

export async function main() {
  const res = await ddb.send(
    new QueryCommand({
      TableName: env.tableName,
      IndexName: "GSI1",
      KeyConditionExpression: "GSI1PK = :pk",
      ExpressionAttributeValues: { ":pk": ACTIVE_RUNS },
      Limit: 200,
    }),
  );
  const now = Date.now();
  let stopped = 0;
  for (const run of (res.Items ?? []) as RunRecord[]) {
    if (run.status !== "STARTING" && run.status !== "RUNNING") continue;
    const task = await describeTask(run.taskArn).catch(() => undefined);
    const idleMs = now - new Date(run.lastActivityAt).getTime();
    let reason: string | null = null;
    if (!task || task.lastStatus === "STOPPED") reason = appContainer(task)?.exitCode === 0 ? "exited" : "crashed";
    else if (now >= new Date(run.maxEndsAt).getTime()) reason = "time limit";
    else if (idleMs > RUNNER_LIMITS.idleMinutes * 60_000) reason = "idle";
    if (reason) {
      await finishRun(run, reason, task);
      stopped++;
    }
  }
  console.log(JSON.stringify({ checked: res.Items?.length ?? 0, stopped }));
  return { stopped };
}

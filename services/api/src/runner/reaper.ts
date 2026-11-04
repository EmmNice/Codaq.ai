/**
 * Runs every minute. Stops runs that:
 *  - have been idle (no preview request, no editor heartbeat) for RUNNER_LIMITS.idleMinutes,
 *  - reached their maximum length, or
 *  - whose container already exited or crashed,
 * and settles their billing.
 */
import { RUNNER_LIMITS } from "@codaq/core";
import { ACTIVE_RUNS, describeTask, finishRun, type RunRecord, appContainer } from "./runs.js";
import { queryAllShards } from "../lib/shards.js";

export async function main() {
  // Every active run, across all shards (and the old unsharded key).
  const active = (await queryAllShards({ index: "GSI1", base: ACTIVE_RUNS })) as unknown as RunRecord[];
  const now = Date.now();
  let stopped = 0;
  for (const run of active) {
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
  console.log(JSON.stringify({ checked: active.length, stopped }));
  return { stopped };
}

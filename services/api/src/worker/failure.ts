/**
 * On-failure destination of the generation worker (asynchronous invocations, no retries).
 *
 * Lambda calls this right after the worker is stopped by its timeout or crashes outside its own
 * error handling, when the worker itself can't report anything. It:
 *   1. stops the task's workspace container, if one was started,
 *   2. settles the reservation at the metered amount (charge so far; the rest is refunded) so
 *      the cost reaches the day stats and the spend caps,
 *   3. tells the user's editor that the task was interrupted,
 *   4. logs WORKER_FAILURE (an alarm watches it).
 * The sweeper remains as a backstop; settling is idempotent.
 */
import { pausePhase } from "./phased.js";
import { addStats } from "../lib/ledger.js";
import { send } from "../lib/ws.js";
import { getReservation, settleOrphan } from "../jobs/orphans.js";
import type { GenerateJob } from "./generate.js";
import { s3Drafts } from "../lib/drafts.js";
import { pausePhase } from "./phased.js";

export interface FailureEvent {
  requestContext?: { requestId?: string; condition?: string; approximateInvokeCount?: number };
  requestPayload?: Partial<GenerateJob>;
  responsePayload?: { errorType?: string; errorMessage?: string } | null;
}

export async function main(event: FailureEvent) {
  const job = event.requestPayload ?? {};
  const condition = event.requestContext?.condition ?? "unknown";
  const errorType = event.responsePayload?.errorType ?? "unknown";
  if (!job.sub || !job.generationId) {
    console.error(JSON.stringify({ event: "WORKER_FAILURE", condition, errorType, note: "no job in payload" }));
    return { settled: false };
  }
  const resv = await getReservation(job.sub, job.generationId);
  const result = resv ? await settleOrphan(resv, "worker-failed") : null;
  // Checkpoint recovery (safeDrafts): the work the task saved as it ran is kept as a draft.
  const checkpointId = `cp-${job.generationId}`;
  const kept = job.projectId ? await s3Drafts.mark(job.projectId, checkpointId, "interrupted").then(() => true).catch(() => false) : false;
  // A phase whose run never happened (dropped event, crash) shows as paused, so the editor offers
  // "continue" instead of a "running" phase with nothing running (live, clinic acceptance 2026-10-31).
  if (job.projectId && typeof job.phase?.run === "number") await pausePhase(job.projectId, job.phase.run).catch(() => undefined);
  if (job.connectionId) {
    await send(job.connectionId, {
      type: "error",
      generationId: job.generationId,
      code: "TASK_INTERRUPTED",
      message: kept
        ? "This task was stopped before it finished. You were only charged for the work completed; the rest is refunded. Your project wasn't changed, and the work it had done is kept as a draft: keep fixing it, apply it or discard it from the banner above the preview."
        : "This task was stopped before it finished. You were only charged for the work completed; the rest is refunded. Your project wasn't changed — try again, perhaps with a smaller request.",
      ...(kept ? { draftId: checkpointId } : {}),
      balanceMicro: result?.balanceMicro,
    }).catch(() => undefined);
  }
  await addStats({ worker_failures: 1 }).catch(() => undefined);
  console.error(
    JSON.stringify({
      event: "WORKER_FAILURE",
      condition,
      errorType,
      generationId: job.generationId,
      reservationFound: Boolean(resv),
      chargedMicro: result?.chargedMicro ?? 0,
      alreadySettled: result?.alreadySettled ?? false,
      workspaceStopped: Boolean(resv?.workspaceTaskArn),
      draftKept: kept,
    }),
  );
  return { settled: Boolean(result && !result.alreadySettled), chargedMicro: result?.chargedMicro ?? 0 };
}

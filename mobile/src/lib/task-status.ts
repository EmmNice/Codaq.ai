/**
 * Decides what happened to a task whose live stream went quiet or was lost.
 *
 * The worker posts events to the WebSocket connection that started the task. When the phone
 * drops that connection (backgrounding, network change, a half-open socket that still says
 * OPEN), a new connection doesn't receive them, so the app falls back to the saved state:
 *   - the generation record, written when the task finishes,
 *   - GET /me `activeGenerations`, the account's reserved-and-unsettled task count.
 * Pure so it can be unit-tested (task-status.test.ts).
 */
export interface TaskSnapshot {
  /** Generation id from the "status" event; null if the stream died before it arrived. */
  generationId: string | null;
  /** createdAt of the newest generation that existed when the task was sent. */
  baselineCreatedAt: string | null;
  startedAt: number;
}

export interface Observation {
  generations: { generationId: string; createdAt: string }[];
  /** Undefined when the API doesn't report it (older deploy). */
  activeGenerations: number | undefined;
  now: number;
  /** Consecutive earlier checks that saw activeGenerations === 0 without a saved result. */
  idleChecks: number;
}

export type Outcome = { kind: "running" } | { kind: "finished"; generationId: string } | { kind: "ended-without-result" } | { kind: "gave-up" };

/** Give the async worker time to reserve the task before trusting activeGenerations === 0. */
export const MIN_AGE_FOR_IDLE_MS = 30_000;
/** Two idle checks in a row (a finishing task settles just before its record is readable). */
export const IDLE_CHECKS_NEEDED = 2;

export function taskOutcome(task: TaskSnapshot, obs: Observation, maxTaskMs: number): Outcome {
  const landed = task.generationId
    ? obs.generations.find((g) => g.generationId === task.generationId)
    : obs.generations.find((g) => task.baselineCreatedAt === null || g.createdAt > task.baselineCreatedAt);
  if (landed) return { kind: "finished", generationId: landed.generationId };
  const age = obs.now - task.startedAt;
  if (obs.activeGenerations === 0 && age >= MIN_AGE_FOR_IDLE_MS && obs.idleChecks + 1 >= IDLE_CHECKS_NEEDED) return { kind: "ended-without-result" };
  if (age > maxTaskMs) return { kind: "gave-up" };
  return { kind: "running" };
}

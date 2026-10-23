/**
 * Time limits for agent tasks. The worker Lambda's timeout (infra) and the agent's deadlines
 * (worker) both come from here, so they can't drift apart again: in October 2026 the worker
 * timed out at 600 s while heavy tasks were allowed 1,080 s, and killed tasks were billed $0.
 */
import type { Complexity } from "./router.js";

/** The generation worker Lambda's timeout. 900 s is the Lambda maximum. */
export const WORKER_TIMEOUT_SECONDS = 900;

/** No new model turn starts after this much time (soft deadline). */
export const AGENT_DEADLINE_MS: Record<Complexity, number> = { light: 4 * 60_000, standard: 8 * 60_000, heavy: 10.5 * 60_000 };

/**
 * Kept free at the end of every task for the platform's own work after the model finishes:
 * final verification (two browser checks, design review), saving the version and settling.
 * Nothing the model asks for may run into this reserve (hard deadline).
 */
export const AGENT_FINISH_RESERVE_MS = 150_000;

/**
 * Conservative model output speed (tokens per second) used to cap a model call's output so it
 * finishes before the hard deadline. Measured Bedrock speeds are well above this.
 */
export const MIN_OUTPUT_TOKENS_PER_SEC = 40;

/** Below this many affordable output tokens a model turn isn't worth starting. */
export const MIN_TURN_OUTPUT_TOKENS = 1_024;

/** The hard deadline for a task that started when the Lambda had `remainingMs` left. */
export function hardDeadline(startedAt: number, remainingMs: number): number {
  return startedAt + remainingMs - AGENT_FINISH_RESERVE_MS;
}

/** Output tokens a model call may request so it can finish within `msLeft`. */
export function outputTokensForTime(msLeft: number): number {
  return Math.max(0, Math.floor((msLeft / 1000) * MIN_OUTPUT_TOKENS_PER_SEC));
}

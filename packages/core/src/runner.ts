import { PLATFORM_MULTIPLIER, type MarkupRate } from "./billing.js";
import type { MicroUsd } from "./money.js";
import type { PlanId } from "./plans.js";

/**
 * Code runner (server-side execution in single-use AWS Fargate containers).
 *
 * Size: 0.25 vCPU / 512 MB on ARM. AWS us-east-1 rates:
 *   Fargate ARM   $0.03238 per vCPU-hour, $0.00356 per GB-hour → $0.009875/hour
 *   Public IPv4   $0.005 per hour (the container needs internet to install packages)
 *   Total         $0.014875/hour ≈ 248 µ$ per minute.
 * Users pay the same platform multiplier (3x) as AI usage.
 */
export const RUNNER_TASK = { cpu: 256, memoryMiB: 512 } as const;

/** Raw AWS cost per started minute, in micro-USD (rounded up). */
export const RUNNER_RAW_MICRO_PER_MINUTE = 248;

export function runnerChargeMicro(minutes: number, rate: MarkupRate = PLATFORM_MULTIPLIER): { rawMicro: MicroUsd; chargeMicro: MicroUsd } {
  const m = Math.max(0, Math.ceil(minutes));
  const rawMicro = m * RUNNER_RAW_MICRO_PER_MINUTE;
  return { rawMicro, chargeMicro: Math.ceil((rawMicro * rate.numerator) / rate.denominator) };
}

/**
 * Agent workspace (1 vCPU / 2 GB ARM Fargate, used while the agent builds and tests):
 * $0.03238/vCPU-h + 2 × $0.00356/GB-h ≈ $0.0395/h ≈ 660 µ$/min raw; customers pay the 3x markup.
 */
export const AGENT_WORKSPACE = { cpu: 1024, memoryMiB: 2048, rawMicroPerMinute: 660 } as const;

export function workspaceChargeMicro(seconds: number, rate: MarkupRate = PLATFORM_MULTIPLIER): { rawMicro: MicroUsd; chargeMicro: MicroUsd } {
  const minutes = Math.max(1, Math.ceil(seconds / 60));
  const rawMicro = minutes * AGENT_WORKSPACE.rawMicroPerMinute;
  return { rawMicro, chargeMicro: Math.ceil((rawMicro * rate.numerator) / rate.denominator) };
}

export const RUNNER_LIMITS = {
  /** A run stops after this long without a preview request or a heartbeat from the editor. */
  idleMinutes: 5,
  /** Hard cap on a single run. */
  maxSessionMinutes: 30,
  /** Daily running minutes per plan. */
  dailyMinutes: { FREE: 15, PAYG: 180, PRO: 180, SCALE: 600, TEAM: 1440 } satisfies Record<PlanId, number>,
  /** Concurrent runs per user. */
  concurrent: 1,
} as const;

export type RunLanguage = "python" | "node" | "go";

export type RunStatus = "STARTING" | "RUNNING" | "STOPPING" | "STOPPED" | "FAILED";

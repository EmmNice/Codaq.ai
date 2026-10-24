/**
 * What each plan includes, in one place. Enforced on the server (router, worker, API); the web
 * app reads the same rules to show locks and upgrade prompts.
 *
 *   Free   chat only (no agent), no Claude: Amazon Nova Pro, Llama 4, OpenAI gpt-oss · badge on
 *   Pro    the agent; one strong Claude (Sonnet 4.6) plus Haiku 4.5; more workspaces; badge removable
 *   Scale  + Claude Opus 4.6 and, once AWS enables it, Claude Opus 5.5; team members; Boost agent
 *   Team   + every other newer model as AWS enables it (Sonnet 5.5, Fable 5.1, GPT-6.x); more seats
 */
import { MODELS, SELECTABLE_MODELS, modelReachable, type ModelId } from "./models.js";
import type { PlanId } from "./plans.js";

/**
 * The cheapest plan for each model. Explicit for every model on purpose: a model missing here is
 * Team-only, never Free by accident. Newer models never go to Pro.
 */
export const MODEL_MIN_PLAN: Record<ModelId, PlanId> = {
  "nova-pro": "FREE",
  "llama-4-maverick": "FREE",
  "gpt-oss-120b": "FREE",
  "nova-micro": "FREE",
  "claude-sonnet-4-6": "PRO",
  "claude-haiku-4-5": "PRO",
  "claude-opus-4-6": "SCALE",
  "claude-opus-5-5": "SCALE",
  "claude-sonnet-5-5": "TEAM",
  "claude-fable-5-1": "TEAM",
  "gpt-6-1-sol": "TEAM",
  "gpt-6-astra": "TEAM",
  "gpt-6-luna": "TEAM",
};

const PLAN_ORDER: PlanId[] = ["FREE", "PRO", "SCALE", "TEAM"];
export const planRank = (p: PlanId) => PLAN_ORDER.indexOf(p);
export const atLeast = (plan: PlanId, min: PlanId) => planRank(plan) >= planRank(min);

export const isClaude = (id: string) => (MODELS as Record<string, { provider: string } | undefined>)[id]?.provider === "Anthropic";

/** The cheapest plan that can use a model. */
export function minPlanForModel(id: string): PlanId {
  return (MODEL_MIN_PLAN as Record<string, PlanId | undefined>)[id] ?? "TEAM";
}

export function planAllowsModel(plan: PlanId, id: string): boolean {
  return atLeast(plan, minPlanForModel(id));
}

/** Selectable models this plan may pick (models still awaiting AWS access excluded unless approved). */
export function modelsForPlan(plan: PlanId, approved: readonly string[] = []): ModelId[] {
  return SELECTABLE_MODELS.filter((m) => modelReachable(m.id, approved)).map((m) => m.id).filter((id) => planAllowsModel(plan, id));
}

export interface PlanLimits {
  /** The building agent (writes files, runs commands, checks the app). Free is chat only. */
  agent: boolean;
  /** Workspaces besides the personal one. */
  extraWorkspaces: number;
  /** Members per workspace besides the owner (0 = no invitations). */
  membersPerWorkspace: number;
  /** Published apps may hide the "Made with Codaq" badge. */
  removeBadge: boolean;
  /** Tasks that may run at the same time. */
  parallelTasks: number;
  /** Boost agent: stronger Auto model, larger step budget, extended planning. */
  boost: boolean;
}

export const PLAN_LIMITS: Record<PlanId, PlanLimits> = {
  FREE: { agent: false, extraWorkspaces: 0, membersPerWorkspace: 0, removeBadge: false, parallelTasks: 1, boost: false },
  PRO: { agent: true, extraWorkspaces: 5, membersPerWorkspace: 0, removeBadge: true, parallelTasks: 2, boost: false },
  SCALE: { agent: true, extraWorkspaces: 20, membersPerWorkspace: 5, removeBadge: true, parallelTasks: 4, boost: true },
  TEAM: { agent: true, extraWorkspaces: 100, membersPerWorkspace: 25, removeBadge: true, parallelTasks: 6, boost: true },
};

export const limitsFor = (plan: PlanId | string | undefined): PlanLimits => PLAN_LIMITS[(plan as PlanId) in PLAN_LIMITS ? (plan as PlanId) : "FREE"];

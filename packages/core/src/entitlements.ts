/**
 * What each plan includes, in one place. Enforced on the server (router, worker, API); the web
 * app reads the same rules to show locks and upgrade prompts.
 *
 *   Free   no Claude models (Amazon Nova, Llama), one workspace, "Made with Codaq" badge
 *   Pro    the two strongest Claude models, more workspaces, badge can be removed
 *   Scale  every model, team members and invitations, Boost agent (faster, parallel)
 *   Team   everything in Scale, more members and workspaces
 */
import { MODELS, SELECTABLE_MODELS, type ModelId } from "./models.js";
import type { PlanId } from "./plans.js";

/** Claude models, strongest first. Pro gets the first two; Scale and up get all of them. */
export const CLAUDE_BY_STRENGTH: ModelId[] = ["claude-opus-4-6", "claude-sonnet-4-6", "claude-haiku-4-5"];
const PRO_CLAUDE = 2;

const PLAN_ORDER: PlanId[] = ["FREE", "PRO", "SCALE", "TEAM"];
export const planRank = (p: PlanId) => PLAN_ORDER.indexOf(p);
export const atLeast = (plan: PlanId, min: PlanId) => planRank(plan) >= planRank(min);

const isClaude = (id: string) => (MODELS as Record<string, { provider: string } | undefined>)[id]?.provider === "Anthropic";

/** The cheapest plan that can use a model. */
export function minPlanForModel(id: string): PlanId {
  if (!isClaude(id)) return "FREE";
  const rank = CLAUDE_BY_STRENGTH.indexOf(id as ModelId);
  return rank >= 0 && rank < PRO_CLAUDE ? "PRO" : "SCALE";
}

export function planAllowsModel(plan: PlanId, id: string): boolean {
  return atLeast(plan, minPlanForModel(id));
}

/** Selectable models this plan may pick. */
export function modelsForPlan(plan: PlanId): ModelId[] {
  return SELECTABLE_MODELS.map((m) => m.id).filter((id) => planAllowsModel(plan, id));
}

export interface PlanLimits {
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
  FREE: { extraWorkspaces: 0, membersPerWorkspace: 0, removeBadge: false, parallelTasks: 1, boost: false },
  PRO: { extraWorkspaces: 5, membersPerWorkspace: 0, removeBadge: true, parallelTasks: 2, boost: false },
  SCALE: { extraWorkspaces: 20, membersPerWorkspace: 5, removeBadge: true, parallelTasks: 4, boost: true },
  TEAM: { extraWorkspaces: 100, membersPerWorkspace: 25, removeBadge: true, parallelTasks: 6, boost: true },
};

export const limitsFor = (plan: PlanId | string | undefined): PlanLimits => PLAN_LIMITS[(plan as PlanId) in PLAN_LIMITS ? (plan as PlanId) : "FREE"];

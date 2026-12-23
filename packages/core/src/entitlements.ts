/**
 * What each plan includes, in one place. Enforced on the server (router, worker, API); the web
 * app reads the same rules to show locks and upgrade prompts.
 *
 *   Free   the agent on GPT-OSS 120B (no Claude on Free) with a smaller step budget (paid from the $5 sign-up credit);
 *          chat models Amazon Nova Pro, Llama 4, OpenAI gpt-oss · badge on
 *   PAYG   same as Plus, no subscription: bought credit, usage at the PAYG markup
 *   Plus   the agent; one strong Claude (Sonnet 4.6) plus Haiku 4.5; more workspaces; badge removable
 *   Scale  + Codaq Pro mode; team members; Boost agent
 *   Team   + Claude Opus (Codaq Max) and every newer model as AWS enables it (Sonnet 5.5, Fable 5.1, GPT-6.x); more seats
 */
import { MODELS, SELECTABLE_MODELS, modelReachable, type ModelId } from "./models.js";
import type { PlanId } from "./plans.js";

/**
 * The cheapest plan for each model. Explicit for every model on purpose: a model missing here is
 * Team-only, never Free by accident. Newer models never go to Plus.
 */
export const MODEL_MIN_PLAN: Record<ModelId, PlanId> = {
  "nova-pro": "FREE",
  "llama-4-maverick": "FREE",
  "gpt-oss-120b": "FREE",
  "nova-micro": "FREE",
  "claude-sonnet-4-6": "PAYG",
  "claude-haiku-4-5": "PAYG",
  "claude-opus-4-6": "TEAM",
  "claude-opus-5-6": "TEAM",
  "claude-sonnet-5-6": "PAYG",
  "claude-opus-5-5": "TEAM",
  "claude-sonnet-5-5": "TEAM",
  "claude-fable-5-2": "TEAM",
  "claude-fable-5-1": "TEAM",
  "claude-opus-4-8": "TEAM",
  "claude-opus-4-7": "TEAM",
  "claude-opus-5": "TEAM",
  "claude-sonnet-5": "TEAM",
  "claude-haiku-5-5": "PAYG",
  "claude-fable-5": "TEAM",
  "gpt-6-1-sol": "TEAM",
  "gpt-6-astra": "TEAM",
  "gpt-6-luna": "TEAM",
};

export const PLAN_ORDER: PlanId[] = ["FREE", "PAYG", "PRO", "SCALE", "TEAM"];
export const planRank = (p: PlanId) => PLAN_ORDER.indexOf(p);
export const atLeast = (plan: PlanId, min: PlanId) => planRank(plan) >= planRank(min);

export const isClaude = (id: string) => (MODELS as Record<string, { provider: string } | undefined>)[id]?.provider === "Anthropic";

/**
 * Which models each plan includes. Staff can change this in the console (Plans & models); when
 * they haven't, it follows MODEL_MIN_PLAN (a plan gets its own models and every cheaper plan's).
 */
export type PlanModels = Record<PlanId, ModelId[]>;

export function defaultPlanModels(): PlanModels {
  const ids = SELECTABLE_MODELS.map((m) => m.id);
  return Object.fromEntries(PLAN_ORDER.map((p) => [p, ids.filter((id) => atLeast(p, MODEL_MIN_PLAN[id] ?? "TEAM"))])) as PlanModels;
}

/**
 * Fills plans missing from a stored override with their defaults and drops unknown model ids.
 *
 * `seen`: the models that existed when staff last saved Plans & models. A model added to the
 * catalog after that (e.g. a new Claude release) was never a staff decision, so it goes on its
 * default plans instead of on none. Configs saved before `seen` was recorded count every model in
 * their lists, plus every model that wasn't waiting for AWS, as seen: a model staff took off every
 * plan stays off, and models added to the catalog later still reach their plans.
 */
export function normalizePlanModels(stored: Partial<Record<string, string[]>> | null | undefined, seen?: readonly string[] | null): PlanModels {
  const defaults = defaultPlanModels();
  if (!stored) return defaults;
  const known = new Set<string>(SELECTABLE_MODELS.map((m) => m.id));
  const kept = Object.fromEntries(PLAN_ORDER.map((p) => [p, Array.isArray(stored[p]) ? [...new Set(stored[p]!.filter((id) => known.has(id)))] : defaults[p]])) as PlanModels;
  const saw = new Set<string>(
    seen ?? [...Object.values(stored).flatMap((l) => (Array.isArray(l) ? l : [])), ...SELECTABLE_MODELS.filter((m) => m.access !== "pending").map((m) => m.id)],
  );
  const unseen = SELECTABLE_MODELS.map((m) => m.id).filter((id) => !saw.has(id));
  for (const p of PLAN_ORDER) for (const id of unseen) if (defaults[p].includes(id) && !kept[p].includes(id)) kept[p].push(id);
  return kept;
}

/** The cheapest plan that includes a model, or null when no plan does. */
export function minPlanForModel(id: string, planModels?: PlanModels): PlanId | null {
  if (!planModels) return (MODEL_MIN_PLAN as Record<string, PlanId | undefined>)[id] ?? "TEAM";
  return PLAN_ORDER.find((p) => planModels[p]?.includes(id as ModelId)) ?? null;
}

export function planAllowsModel(plan: PlanId, id: string, planModels?: PlanModels): boolean {
  if (!planModels) return atLeast(plan, minPlanForModel(id) ?? "TEAM");
  return planModels[plan]?.includes(id as ModelId) ?? false;
}

/** Selectable models this plan may pick (models still awaiting AWS access excluded unless approved). */
export function modelsForPlan(plan: PlanId, approved: readonly string[] = [], planModels?: PlanModels): ModelId[] {
  return SELECTABLE_MODELS.filter((m) => modelReachable(m.id, approved)).map((m) => m.id).filter((id) => planAllowsModel(plan, id, planModels));
}

/** What changed between two plan → model mappings, per plan. */
export function planModelChanges(before: PlanModels, after: PlanModels): { plan: PlanId; added: ModelId[]; removed: ModelId[] }[] {
  return PLAN_ORDER.map((plan) => ({
    plan,
    added: after[plan].filter((m) => !before[plan].includes(m)),
    removed: before[plan].filter((m) => !after[plan].includes(m)),
  })).filter((c) => c.added.length || c.removed.length);
}

export interface PlanLimits {
  /** The building agent (writes files, runs commands, checks the app). */
  agent: boolean;
  /**
   * The model the agent always builds with on this plan, whatever the plan's chat models are. Free
   * uses it so new customers can try real builds without Claude being selectable on Free.
   */
  agentModel?: ModelId;
  /** Smaller step budget for the agent (model calls / tool calls per task). */
  agentSteps?: { modelCalls: number; toolCalls: number };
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
  FREE: { agent: true, agentModel: "gpt-oss-120b", agentSteps: { modelCalls: 30, toolCalls: 60 }, extraWorkspaces: 0, membersPerWorkspace: 0, removeBadge: false, parallelTasks: 1, boost: false },
  PAYG: { agent: true, extraWorkspaces: 5, membersPerWorkspace: 0, removeBadge: true, parallelTasks: 2, boost: false },
  PRO: { agent: true, extraWorkspaces: 5, membersPerWorkspace: 0, removeBadge: true, parallelTasks: 2, boost: false },
  SCALE: { agent: true, extraWorkspaces: 20, membersPerWorkspace: 5, removeBadge: true, parallelTasks: 4, boost: true },
  TEAM: { agent: true, extraWorkspaces: 100, membersPerWorkspace: 25, removeBadge: true, parallelTasks: 6, boost: true },
};

/** The cheapest plan a customer can buy that includes a model (Pay as you go can't be bought first). */
export function purchasablePlanForModel(id: string, planModels?: PlanModels): PlanId | null {
  return PLAN_ORDER.filter((p) => p !== "PAYG").find((p) => planAllowsModel(p, id, planModels)) ?? null;
}

export const limitsFor = (plan: PlanId | string | undefined): PlanLimits => PLAN_LIMITS[(plan as PlanId) in PLAN_LIMITS ? (plan as PlanId) : "FREE"];

/**
 * Codaq AI modes: what customers choose instead of a raw model. Each mode is a routing policy
 * (which models, how many steps, how much reasoning), enforced by the router and the agent on the
 * server. The app only shows what the server allows.
 *
 *   Codaq Fast  low latency and cost: simple prompts, quick edits, straightforward code
 *   Codaq Pro   the default: balances speed, coding quality, reasoning and cost
 *   Codaq Max   strongest models and deeper reasoning: architecture, hard debugging, big multi-file work
 *
 * Auto is separate from the modes and is the default: Codaq picks the best model for each task
 * (a quick edit gets a fast model, a build a stronger one), but never at Max level. Modes are a
 * manual choice for how hard Codaq should work.
 *
 * Plans: one mode per plan, each plan keeping the modes below it. Free has Auto only (its fixed
 * setup). Plus and Pay as you go add Fast, Scale adds Pro, Team adds Max.
 */
import type { ModelId } from "./models.js";
import type { PlanId } from "./plans.js";

export type CodaqMode = "fast" | "pro" | "max";
export type ModeChoiceId = `codaq-${CodaqMode}`;

export interface ModeSpec {
  id: ModeChoiceId;
  mode: CodaqMode;
  label: string;
  description: string;
  /** Models tried in order (first one the plan includes and AWS has enabled wins). */
  models: {
    chat: ModelId[];
    agent: { light: ModelId[]; standard: ModelId[]; heavy: ModelId[] };
  };
  /** Agent step budget per task. */
  steps: { modelCalls: number; toolCalls: number };
  /** Extended-thinking tokens for the planning turn (Claude only). 0 = off. */
  thinkingBudget: number;
  /** Whether builds get the designer review of screenshots before they finish. */
  designReview: boolean;
}

export const MODES: Record<CodaqMode, ModeSpec> = {
  fast: {
    id: "codaq-fast",
    mode: "fast",
    label: "Codaq Fast",
    description: "Quickest and cheapest. Best for simple prompts and small edits.",
    models: {
      chat: ["claude-haiku-5-5", "claude-haiku-4-5", "nova-pro"],
      agent: { light: ["claude-haiku-5-5", "claude-haiku-4-5", "claude-sonnet-4-6"], standard: ["claude-haiku-5-5", "claude-haiku-4-5", "claude-sonnet-4-6"], heavy: ["claude-haiku-5-5", "claude-haiku-4-5", "claude-sonnet-4-6"] },
    },
    steps: { modelCalls: 25, toolCalls: 50 },
    thinkingBudget: 0,
    designReview: false,
  },
  pro: {
    id: "codaq-pro",
    mode: "pro",
    label: "Codaq Pro",
    description: "Balanced speed, quality and cost. The default for building apps.",
    models: {
      chat: ["claude-haiku-5-5", "claude-haiku-4-5", "nova-pro"],
      agent: {
        light: ["claude-haiku-5-5", "claude-haiku-4-5", "claude-sonnet-4-6"],
        standard: ["claude-sonnet-5-6", "claude-sonnet-5-5", "claude-sonnet-5", "claude-sonnet-4-6"],
        heavy: ["claude-sonnet-5-6", "claude-sonnet-5-5", "claude-sonnet-5", "claude-sonnet-4-6"],
      },
    },
    steps: { modelCalls: 60, toolCalls: 120 },
    thinkingBudget: 0,
    designReview: true,
  },
  max: {
    id: "codaq-max",
    mode: "max",
    label: "Codaq Max",
    description: "Strongest models with deeper reasoning, for complex apps and hard bugs.",
    models: {
      chat: ["claude-sonnet-5-6", "claude-sonnet-5-5", "claude-sonnet-5", "claude-sonnet-4-6", "claude-haiku-4-5"],
      agent: {
        light: ["claude-opus-5-6", "claude-opus-5-5", "claude-opus-5", "claude-opus-4-8", "claude-opus-4-6", "claude-sonnet-5-6", "claude-sonnet-5-5", "claude-sonnet-5", "claude-sonnet-4-6"],
        standard: ["claude-fable-5-2", "claude-opus-5-6", "claude-opus-5-5", "claude-opus-5", "claude-opus-4-8", "claude-opus-4-6", "claude-sonnet-5-6", "claude-sonnet-5-5", "claude-sonnet-5", "claude-sonnet-4-6"],
        heavy: ["claude-fable-5-2", "claude-opus-5-6", "claude-opus-5-5", "claude-opus-5", "claude-opus-4-8", "claude-opus-4-6", "claude-sonnet-5-6", "claude-sonnet-5-5", "claude-sonnet-5", "claude-sonnet-4-6"],
      },
    },
    steps: { modelCalls: 100, toolCalls: 200 },
    thinkingBudget: 8000,
    designReview: true,
  },
};

export const MODE_ORDER: CodaqMode[] = ["fast", "pro", "max"];
/** Auto chooses within this mode's model lists, so it never reaches the Max models. */
export const AUTO_CAP: CodaqMode = "pro";

/** Which modes each plan may use. Enforced on the server. */
export const PLAN_MODES: Record<PlanId, CodaqMode[]> = {
  FREE: [],
  PAYG: ["fast"],
  PRO: ["fast"],
  SCALE: ["fast", "pro"],
  TEAM: ["fast", "pro", "max"],
};

export function modesForPlan(plan: PlanId | string | undefined): CodaqMode[] {
  return PLAN_MODES[(plan as PlanId) in PLAN_MODES ? (plan as PlanId) : "FREE"];
}

export function isModeChoice(v: unknown): v is ModeChoiceId {
  return typeof v === "string" && MODE_ORDER.some((m) => MODES[m].id === v);
}

export function modeOf(choice: ModeChoiceId): CodaqMode {
  return choice.slice("codaq-".length) as CodaqMode;
}

/** The cheapest plan a customer can buy that includes a mode. */
export function minPlanForMode(mode: CodaqMode): PlanId {
  return (["PRO", "SCALE", "TEAM"] as PlanId[]).find((p) => PLAN_MODES[p].includes(mode)) ?? "TEAM";
}

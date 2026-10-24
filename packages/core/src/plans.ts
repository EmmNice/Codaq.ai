import { usd, type MicroUsd } from "./money.js";

export type PlanId = "FREE" | "PRO" | "SCALE" | "TEAM";
export type PaidPlanId = Exclude<PlanId, "FREE">;

export interface Plan {
  id: PlanId;
  name: string;
  /** Monthly price in micro-USD (0 for free). */
  priceMicro: MicroUsd;
  /** Credits granted (monthly for paid plans, once for FREE). */
  creditsMicro: MicroUsd;
  recurring: boolean;
  tagline: string;
  features: string[];
  highlighted?: boolean;
}

/** New accounts receive this once. There is no daily or monthly refill on the free plan. */
export const FREE_SIGNUP_CREDIT: MicroUsd = usd(5);

export const PLANS: Record<PlanId, Plan> = {
  FREE: {
    id: "FREE",
    name: "Free",
    priceMicro: 0,
    creditsMicro: FREE_SIGNUP_CREDIT,
    recurring: false,
    tagline: "Try Codaq with no card required.",
    features: [
      "$5.00 one-time AI credit",
      "AI chat: ask questions and plan your app",
      "Amazon Nova, Llama and OpenAI gpt-oss models",
      "Live preview & code editor",
      "Import from GitHub, GitLab or a zip",
      "Publish with a \"Made with Codaq\" badge",
    ],
  },
  PRO: {
    id: "PRO",
    name: "Pro",
    priceMicro: usd(20),
    creditsMicro: usd(20),
    recurring: true,
    tagline: "For builders shipping real apps.",
    highlighted: true,
    features: [
      "$20.00 AI credits every month",
      "The Codaq agent builds and fixes your apps",
      "Claude Sonnet 4.6 and Haiku 4.5",
      "Remove the \"Made with Codaq\" badge",
      "Up to 5 extra workspaces",
      "2 tasks running at once",
    ],
  },
  SCALE: {
    id: "SCALE",
    name: "Scale",
    priceMicro: usd(80),
    creditsMicro: usd(80),
    recurring: true,
    tagline: "For heavy builders and growing products.",
    features: [
      "$80.00 AI credits every month",
      "Claude Opus 4.6, plus Opus 5.5 when released",
      "Invite up to 5 collaborators per workspace",
      "Boost agent: 4 tasks at once, bigger builds",
      "Up to 20 extra workspaces",
    ],
  },
  TEAM: {
    id: "TEAM",
    name: "Team",
    priceMicro: usd(250),
    creditsMicro: usd(250),
    recurring: true,
    tagline: "For teams and agencies building together.",
    features: [
      "$250.00 AI credits every month",
      "Everything in Scale, plus every newer model",
      "Up to 25 collaborators per workspace",
      "6 tasks running at once",
      "Up to 100 extra workspaces",
    ],
  },
};

export const PAID_PLANS: PaidPlanId[] = ["PRO", "SCALE", "TEAM"];

export function isPaidPlan(id: PlanId): boolean {
  return id !== "FREE";
}

/** Yearly billing: 12 months at 10% off, charged once a year. */
export const YEARLY_DISCOUNT = 0.1;
export function yearlyPriceMicro(monthlyMicro: number): number {
  return Math.round(monthlyMicro * 12 * (1 - YEARLY_DISCOUNT));
}

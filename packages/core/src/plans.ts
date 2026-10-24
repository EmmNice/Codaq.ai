import { usd, type MicroUsd } from "./money.js";

export type PlanId = "FREE" | "PAYG" | "PRO" | "SCALE" | "TEAM";
/** Plans with a monthly or yearly subscription. */
export type PaidPlanId = Exclude<PlanId, "FREE" | "PAYG">;

export interface Plan {
  id: PlanId;
  name: string;
  /** For tight spaces (lock badges, menus). */
  shortName: string;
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
    shortName: "Free",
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
  PAYG: {
    id: "PAYG",
    name: "Pay as you go",
    shortName: "PAYG",
    priceMicro: 0,
    creditsMicro: 0,
    recurring: false,
    tagline: "No subscription. Buy credit when you need it.",
    features: [
      "Buy credit from $5, it doesn't expire",
      "The Codaq agent builds and fixes your apps",
      "Claude Sonnet 4.6 and Haiku 4.5",
      "Remove the \"Made with Codaq\" badge",
      "Usage costs more than on a monthly plan",
    ],
  },
  PRO: {
    id: "PRO",
    name: "Pro",
    shortName: "Pro",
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
    shortName: "Scale",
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
    shortName: "Team",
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

/** Any plan someone has paid for (a subscription or pay-as-you-go credit). */
export function isPaidPlan(id: PlanId): boolean {
  return id !== "FREE";
}

/**
 * Pay as you go: no subscription. Customers buy credit when they need it and it doesn't expire.
 * Usage on this plan is charged at the PAYG markup (platform setting paygMarkupX, 4x by default)
 * instead of the plan markup. Anyone can buy credit, including subscribers; on a subscription the
 * account keeps its plan and the credit is used at the plan's rate (see purchasedCreditKept).
 */
export const PAYG_TOPUP = {
  minUsd: 5,
  maxUsd: 500,
  presetsUsd: [10, 25, 50, 100],
} as const;

export function validTopUpUsd(amount: number): boolean {
  return Number.isInteger(amount * 100) && amount >= PAYG_TOPUP.minUsd && amount <= PAYG_TOPUP.maxUsd;
}

/**
 * Bought credit that survives a renewal or the end of a plan. Plan credit is spent first, so
 * whatever is left on the balance, up to what was bought and not yet used, is bought credit.
 */
export function purchasedCreditKept(purchasedMicro: number | undefined, balanceMicro: number): number {
  return Math.max(0, Math.min(purchasedMicro ?? 0, balanceMicro));
}

/** Yearly billing: 12 months at 10% off, charged once a year. */
export const YEARLY_DISCOUNT = 0.1;
export function yearlyPriceMicro(monthlyMicro: number): number {
  return Math.round(monthlyMicro * 12 * (1 - YEARLY_DISCOUNT));
}

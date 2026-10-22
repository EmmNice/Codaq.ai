import { usd, type MicroUsd } from "./money.js";

export type PlanId = "FREE" | "PRO" | "SCALE" | "ENTERPRISE";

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

export const PLANS: Record<Exclude<PlanId, "ENTERPRISE">, Plan> = {
  FREE: {
    id: "FREE",
    name: "Free",
    priceMicro: 0,
    creditsMicro: FREE_SIGNUP_CREDIT,
    recurring: false,
    tagline: "Try Codaq with no card required.",
    features: [
      "$5.00 one-time AI credit",
      "All AI models",
      "Live preview & code editor",
      "Download as ZIP",
      "Public deployments on *.codaq.com",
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
      "Everything in Free",
      "Private projects",
      "GitHub sync & pull requests",
      "Custom domains with free SSL",
    ],
  },
  SCALE: {
    id: "SCALE",
    name: "Scale",
    priceMicro: usd(80),
    creditsMicro: usd(80),
    recurring: true,
    tagline: "For teams and heavy workloads.",
    features: [
      "$80.00 AI credits every month",
      "Everything in Pro",
      "Team workspaces & collaboration",
      "Parallel builds",
      "Priority support",
    ],
  },
};

export const ENTERPRISE_RANGE = {
  minMicro: usd(150),
  maxMicro: usd(1000),
  stepMicro: usd(50),
} as const;

export const ENTERPRISE_FEATURES = [
  "Custom monthly AI credits",
  "Everything in Scale",
  "SSO / SAML",
  "Audit logs & admin controls",
  "Dedicated support & SLA",
];

/** Enterprise credits equal the monthly price chosen on the slider. */
export function enterprisePlan(priceMicro: MicroUsd): Plan {
  const { minMicro, maxMicro, stepMicro } = ENTERPRISE_RANGE;
  if (priceMicro < minMicro || priceMicro > maxMicro || (priceMicro - minMicro) % stepMicro !== 0) {
    throw new RangeError("Enterprise price must be $150–$1,000 in $50 steps");
  }
  return {
    id: "ENTERPRISE",
    name: "Enterprise",
    priceMicro,
    creditsMicro: priceMicro,
    recurring: true,
    tagline: "For agencies and organizations at scale.",
    features: ENTERPRISE_FEATURES,
  };
}

export function isPaidPlan(id: PlanId): boolean {
  return id !== "FREE";
}

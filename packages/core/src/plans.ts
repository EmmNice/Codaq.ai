import { formatUsd, usd, type MicroUsd } from "./money.js";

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
      "The Codaq agent builds and fixes your apps",
      "AI chat: ask questions and plan your app",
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
    tagline: "Extra credit for customers who have had a paid plan.",
    features: [
      "Buy credit from $5, it doesn't expire",
      "The Codaq agent builds and fixes your apps",
      "Remove the \"Made with Codaq\" badge",
    ],
  },
  PRO: {
    id: "PRO",
    name: "Plus",
    shortName: "Plus",
    priceMicro: usd(20),
    creditsMicro: usd(20),
    recurring: true,
    tagline: "For builders shipping real apps.",
    highlighted: true,
    features: [
      "$20.00 AI credits every month",
      "The Codaq agent builds and fixes your apps",
      "Remove the \"Made with Codaq\" badge",
      "Codaq Fast mode",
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
      "Codaq Fast and Codaq Pro modes",
      "5 collaborator seats per workspace (viewers are free)",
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
      "Everything in Scale",
      "All 3 modes, including Codaq Max with Claude Opus",
      "25 collaborator seats per workspace",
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
 * Bought credit that survives a renewal or the end of a plan: the bought credit that sits in the
 * balance. `purchasedMicro` is bought credit not yet spent, including what running tasks hold
 * (`heldPurchasedMicro`); plan credit is spent first, so whatever is left on the balance, up to the
 * bought credit not on hold, is bought credit.
 */
export function purchasedCreditKept(purchasedMicro: number | undefined, balanceMicro: number, heldPurchasedMicro = 0): number {
  return Math.max(0, Math.min((purchasedMicro ?? 0) - Math.max(0, heldPurchasedMicro), balanceMicro));
}

/**
 * How much of a hold (or charge) of `amountMicro` taken from the balance is bought credit. Plan
 * credit is spent first, so only what's beyond the plan credit in the balance is bought credit.
 */
export function purchasedShareOf(amountMicro: number, balanceMicro: number, purchasedMicro: number | undefined, heldPurchasedMicro = 0): number {
  const kept = purchasedCreditKept(purchasedMicro, balanceMicro, heldPurchasedMicro);
  const planLeft = Math.max(0, balanceMicro - kept);
  return Math.max(0, Math.min(kept, amountMicro - planLeft));
}

/**
 * Settling a hold of `heldMicro` (of which `shareMicro` is bought credit) at `chargeMicro`. The
 * charge uses the hold's plan credit first. The bought credit used is no longer bought credit, and
 * the hold's bought share is released. In the same plan period the unused hold returns in full; a
 * hold from an earlier period (the plan renewed or ended while it ran) returns only its unused
 * bought share, since that period's plan credit is gone. A charge over the hold takes the extra
 * from the balance (a negative balance delta).
 */
export function settlementOf(heldMicro: number, shareMicro: number, chargeMicro: number, stale: boolean): { balanceDelta: number; purchasedDelta: number; heldDelta: number; expiredMicro: number } {
  const share = Math.max(0, Math.min(shareMicro, heldMicro));
  const boughtUsed = Math.min(share, Math.max(0, chargeMicro - (heldMicro - share)));
  const overrun = Math.max(0, chargeMicro - heldMicro);
  const balanceDelta = stale ? share - boughtUsed - overrun : heldMicro - chargeMicro;
  const expiredMicro = stale ? Math.max(0, heldMicro - chargeMicro) - (share - boughtUsed) : 0;
  return { balanceDelta, purchasedDelta: -boughtUsed, heldDelta: -share, expiredMicro: Math.max(0, expiredMicro) };
}

/** Yearly billing: 12 months at 10% off, charged once a year. */
export const YEARLY_DISCOUNT = 0.1;
export function yearlyPriceMicro(monthlyMicro: number): number {
  return Math.round(monthlyMicro * 12 * (1 - YEARLY_DISCOUNT));
}

// ── Prices staff set in Console → Settings ───────────────────────────────────

/** Monthly price and monthly AI credit per paid plan, in US dollars. */
export type PlanPrices = Record<PaidPlanId, { priceUsd: number; creditUsd: number }>;

export const MIN_PLAN_USD = 1;
export const MAX_PLAN_USD = 5000;

/** The built-in prices (used until staff save their own). */
export function defaultPlanPrices(): PlanPrices {
  return Object.fromEntries(PAID_PLANS.map((id) => [id, { priceUsd: PLANS[id].priceMicro / 1_000_000, creditUsd: PLANS[id].creditsMicro / 1_000_000 }])) as PlanPrices;
}

/** Cleans stored prices: cents only, inside the allowed range. Anything missing keeps the built-in value. */
export function normalizePlanPrices(v: Partial<PlanPrices> | null | undefined): PlanPrices | null {
  if (!v) return null;
  const d = defaultPlanPrices();
  const num = (x: unknown, dflt: number) => (typeof x === "number" && Number.isFinite(x) ? Math.min(MAX_PLAN_USD, Math.max(MIN_PLAN_USD, Math.round(x * 100) / 100)) : dflt);
  return Object.fromEntries(PAID_PLANS.map((id) => [id, { priceUsd: num(v[id]?.priceUsd, d[id].priceUsd), creditUsd: num(v[id]?.creditUsd, d[id].creditUsd) }])) as PlanPrices;
}

/** The plans as sold today: staff's prices over the built-in ones, with the wording to match. */
export function plansWith(prices: PlanPrices | null | undefined): Record<PlanId, Plan> {
  if (!prices) return PLANS;
  const out = { ...PLANS };
  for (const id of PAID_PLANS) {
    const creditsMicro = usd(prices[id].creditUsd);
    out[id] = {
      ...PLANS[id],
      priceMicro: usd(prices[id].priceUsd),
      creditsMicro,
      features: PLANS[id].features.map((f) => (/AI credits every month/.test(f) ? `${formatUsd(creditsMicro)} AI credits every month` : f)),
    };
  }
  return out;
}

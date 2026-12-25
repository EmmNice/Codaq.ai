import { normalizePlanPrices, type PlanPrices } from "./plans.js";
import { clampMarkupX, DEFAULT_MARKUP_X, DEFAULT_PAYG_MARKUP_X, MAX_MARKUP_X, MIN_MARKUP_X, rateFromMultiplier, type MarkupRate } from "./billing.js";
import { DEFAULT_MONITORING_POLICY, normalizeMonitoringPolicy, type MonitoringPolicy } from "./monitoring.js";
import { MODELS, type ModelId } from "./models.js";
import { normalizePlanModels, type PlanModels } from "./entitlements.js";
import { BILLING_CURRENCIES, type BillingCurrency } from "./subscriptions.js";

/**
 * Platform settings that staff can change at runtime from the console (Platform settings).
 * Stored as one DynamoDB item (PK "CONFIG", SK "PLATFORM"); every Lambda reads it with a short
 * cache. Missing values fall back to DEFAULT_PLATFORM_CONFIG, so a fresh stage works untouched.
 *
 * Spend caps here can only LOWER the per-stage hard caps set in infra/config/stages.ts; the
 * console can never raise spending above what was deployed.
 */
export const FEATURES = {
  signups: "New customer sign-ups",
  generation: "AI generation (chat and agent)",
  runner: "Code runner (Console tab)",
  publish: "Publishing to Codaq hosting",
  deploy: "Deploys to Vercel / Netlify / Railway",
} as const;
export type Feature = keyof typeof FEATURES;

/**
 * An MCP server the agent may query for component-library documentation (tool component_docs,
 * capability componentDocs). Staff-managed allowlist; the agent can't add servers.
 * `args` maps the server tool's argument names to "$library", "$query" or a fixed string.
 */
export interface DocsServer {
  id: string;
  label: string;
  /** Streamable-HTTP MCP endpoint (https only). */
  url: string;
  tool: string;
  args: Record<string, string>;
}

export const MAX_DOCS_SERVERS = 5;

/** Keeps only well-formed https servers on public hostnames (no IP literals, no localhost). */
export function normalizeDocsServers(list: unknown): DocsServer[] {
  if (!Array.isArray(list)) return [];
  const out: DocsServer[] = [];
  for (const raw of list) {
    if (out.length >= MAX_DOCS_SERVERS) break;
    const d = raw as Partial<DocsServer> | null;
    if (!d || typeof d !== "object") continue;
    if (typeof d.id !== "string" || !/^[a-z0-9-]{2,40}$/.test(d.id) || out.some((o) => o.id === d.id)) continue;
    if (typeof d.tool !== "string" || !/^[\w.-]{1,64}$/.test(d.tool)) continue;
    let url: URL;
    try {
      url = new URL(String(d.url));
    } catch {
      continue;
    }
    const host = url.hostname.toLowerCase();
    if (url.protocol !== "https:" || url.username || url.password || url.port || !host.includes(".") || /^[\d.]+$/.test(host) || host.includes(":") || host === "localhost" || host.endsWith(".localhost") || host.endsWith(".internal") || host.endsWith(".local")) continue;
    const args: Record<string, string> = {};
    for (const [k, v] of Object.entries(d.args && typeof d.args === "object" ? d.args : {}).slice(0, 8)) {
      if (/^[\w-]{1,40}$/.test(k) && typeof v === "string" && v.length <= 200) args[k] = v;
    }
    if (!Object.values(args).includes("$query")) continue;
    out.push({ id: d.id, label: typeof d.label === "string" && d.label.trim() ? d.label.trim().slice(0, 60) : d.id, url: url.toString(), tool: d.tool, args });
  }
  return out;
}

export interface PlatformConfig {
  features: Record<Feature, boolean>;
  /** MCP servers for component-library docs (empty = the component_docs tool is unavailable). */
  docsServers: DocsServer[];
  /** User-selectable models that are switched off. Auto routing skips them too. */
  disabledModels: ModelId[];
  /**
   * Console-set daily caps (USD of raw AI cost per UTC day). null = use the deployed default.
   * May be lower or higher than the default, never above the deployed ceiling.
   */
  globalDailyRawCapUsd: number | null;
  freeDailyRawCapUsd: number | null;
  /**
   * Platform markup multiplier applied to raw AWS cost (AI tokens, sandbox and workspace time).
   * Clamped to [MIN_MARKUP_X, MAX_MARKUP_X]. A change only affects tasks that START after it is
   * saved; in-flight tasks keep the rate they reserved at, so billing can never shift mid-task.
   */
  markupX: number;
  /**
   * Minimum margin floor: the smallest multiplier the platform will ever charge at, configurable
   * by finance/super admins. `markupX` is clamped up to this floor, and the EFFECTIVE rate is
   * always `max(markupX, minMarkupX)`, so a customer charge can never silently fall below the
   * required margin, even if a bad markupX were stored. The floor itself is clamped to never drop
   * below MIN_MARKUP_X (1× = raw AWS cost), so the platform never sells below cost.
   */
  minMarkupX: number;
  /** Markup for accounts on Pay as you go (no subscription). Never below markupX. */
  paygMarkupX: number;
  /**
   * Markup per Codaq mode, chosen manually by the customer. Auto (and Free, which has only Auto)
   * keeps the plan markup above. Pay as you go keeps its premium on top (see rateFor).
   */
  modeMarkupX: { fast: number; pro: number; max: number };
  /** Plan prices and monthly credit, when staff changed them. null = the built-in ones (plans.ts). */
  planPrices: PlanPrices | null;
  /** Days of notice subscribers get before a dearer price (or less credit) applies to their renewal. */
  priceNoticeDays: number;
  /** Shown to customers when a feature is off. */
  maintenanceMessage: string;
  /** Plan → models, when staff changed it (Plans & models). null = the defaults in entitlements.ts. */
  planModels: PlanModels | null;
  /** The models that existed when staff last saved Plans & models (newer ones go on their default plans). */
  planModelsSeen: string[] | null;
  /** Where bug reports are emailed, besides landing in the console. */
  bugReportEmail: string;
  /** Where messages from the website's contact form are emailed, besides landing in the console. */
  contactEmail: string;
  /** Currency customers are charged in (must be enabled on the Bachs account). */
  billingCurrency: BillingCurrency;
  /** Units of billingCurrency per US dollar (prices are set in USD). Ignored for USD. */
  usdExchangeRate: number;
  /** Model that answers the support assistant (landing page and in-app help). */
  supportModel: ModelId;
  /** Daily ceiling on the assistant's raw AWS cost (USD); past it, it points people to email. */
  supportDailyCapUsd: number;
  /**
   * Customer spending caps (staff-controlled in Console → Settings). Customers choose their own
   * monthly AI limit from these options; the server enforces it in every reservation.
   */
  spendingCaps: SpendingCapPolicy;
  /** Price of a "Check project" scan = its real AWS cost × this (its own line, same balance). */
  diagnosticsMarkupX: number;
  /**
   * Realistic AI video clips (Luma Ray2, $0.75/s at 540p, $1.50/s at 720p before markup): whether
   * the agent may make them, how many per task, whether 720p is offered, and whether Free can.
   */
  videoClips: { enabled: boolean; maxPerTask: number; allowHd: boolean; paidPlansOnly: boolean; markupX: number };
  /** Automatic regression runs of the recorded agent tasks (services/api/eval). */
  regression: RegressionPolicy;
  /**
   * A task that runs out of time continues in a fresh worker, up to this many parts in all
   * (1 = never continues). Each part reserves and is charged like a task. Capability "longTasks".
   */
  longTaskParts: number;
  /** Outreach emails from the Console: legal footer and sending limits. */
  outreach: OutreachPolicy;
  /** Long tasks: no further part starts once the task's parts together have been charged this much. */
  longTaskMaxUsd: number;
  /** Monitoring Agent: on or off for everyone, its price multiplier and per-app defaults. */
  monitoringAgent: MonitoringPolicy;
  updatedAt?: string;
  updatedBy?: string;
}

export const DEFAULT_PLATFORM_CONFIG: PlatformConfig = {
  docsServers: [],
  features: { signups: true, generation: true, runner: true, publish: true, deploy: true },
  disabledModels: [],
  globalDailyRawCapUsd: null,
  freeDailyRawCapUsd: null,
  markupX: DEFAULT_MARKUP_X,
  minMarkupX: MIN_MARKUP_X,
  paygMarkupX: DEFAULT_PAYG_MARKUP_X,
  modeMarkupX: { fast: 2, pro: 3, max: 5 },
  maintenanceMessage: "This feature is temporarily unavailable. Please try again soon.",
  planPrices: null,
  priceNoticeDays: 7,
  planModels: null,
  planModelsSeen: null,
  bugReportEmail: "bugs@getcodaq.com",
  contactEmail: "support@getcodaq.com",
  billingCurrency: "USD",
  usdExchangeRate: 1,
  supportModel: "claude-haiku-4-5",
  supportDailyCapUsd: 5,
  diagnosticsMarkupX: 3,
  videoClips: { enabled: true, maxPerTask: 2, allowHd: true, paidPlansOnly: true, markupX: 3 },
  longTaskParts: 2,
  outreach: { companyName: "ENICE Technology Limited", postalAddress: "", maxRecipientsPerCampaign: 2000, maxPerSenderPerDay: 500, maxPromoPerCustomerPerWeek: 3, announcementFrom: "" },
  longTaskMaxUsd: 15,
  monitoringAgent: DEFAULT_MONITORING_POLICY,
  regression: { afterDeploy: "quick", scheduled: "full", everyHours: 168, maxUsdPerRun: 15, retryFailures: true },
  spendingCaps: { enabled: true, presetsUsd: [50, 60, 100], minUsd: 5, maxUsd: 5000, allowCustom: true, defaultWarnPct: [50, 80, 100], maxWarnings: 5 },
};

export interface OutreachPolicy {
  /** Legal sender name in the footer. */
  companyName: string;
  /** Physical address in the footer. Sending is refused until it's set. */
  postalAddress: string;
  maxRecipientsPerCampaign: number;
  /** Emails one staff member may send in 24 hours, across campaigns. */
  maxPerSenderPerDay: number;
  /** Promotional emails one customer gets at most in 7 days (important notices don't count). */
  maxPromoPerCustomerPerWeek: number;
  /** From address of branded announcements ("Codaq <news@…>"); empty = news@ on the email domain. */
  announcementFrom: string;
}

function normalizeOutreach(v: Partial<OutreachPolicy> | undefined): OutreachPolicy {
  const d = DEFAULT_PLATFORM_CONFIG.outreach;
  const int = (x: unknown, lo: number, hi: number, dflt: number) => (typeof x === "number" && Number.isFinite(x) ? Math.min(hi, Math.max(lo, Math.round(x))) : dflt);
  return {
    companyName: typeof v?.companyName === "string" && v.companyName.trim() ? v.companyName.trim().slice(0, 120) : d.companyName,
    postalAddress: typeof v?.postalAddress === "string" ? v.postalAddress.trim().slice(0, 300) : d.postalAddress,
    maxRecipientsPerCampaign: int(v?.maxRecipientsPerCampaign, 1, 50_000, d.maxRecipientsPerCampaign),
    maxPerSenderPerDay: int(v?.maxPerSenderPerDay, 1, 50_000, d.maxPerSenderPerDay),
    maxPromoPerCustomerPerWeek: int(v?.maxPromoPerCustomerPerWeek, 1, 20, d.maxPromoPerCustomerPerWeek),
    announcementFrom: typeof v?.announcementFrom === "string" && /^[^@\s<>"]+@[^@\s<>"]+\.[^@\s<>"]+$/.test(v.announcementFrom.trim()) ? v.announcementFrom.trim().toLowerCase() : "",
  };
}

export const REGRESSION_SUITES = ["off", "quick", "full"] as const;
export type RegressionSuite = (typeof REGRESSION_SUITES)[number];
export interface RegressionPolicy {
  /** Run after each deploy that changed the code: the quick set (cheap, fast cases), all, or none. */
  afterDeploy: RegressionSuite;
  /** Run on a timer as well. */
  scheduled: RegressionSuite;
  everyHours: number;
  /** Stop starting new cases once a run has been charged this much (test credit, real cost behind it). */
  maxUsdPerRun: number;
  /** Run a failed case once more; passing the second time marks it flaky instead of failed. */
  retryFailures: boolean;
}

export interface SpendingCapPolicy {
  /** Off: customers can't set caps (existing caps aren't enforced either). */
  enabled: boolean;
  /** Quick choices shown to customers, in USD. */
  presetsUsd: number[];
  /** Range a custom amount must be in, in USD. */
  minUsd: number;
  maxUsd: number;
  allowCustom: boolean;
  /** Warning levels (% of the cap) a new cap starts with; customers can change them. */
  defaultWarnPct: number[];
  /** Most warning levels a customer may set. */
  maxWarnings: number;
}

/** Cleans a stored spending-cap policy: sane ranges, sorted unique presets inside them. */
export function normalizeSpendingCaps(s: Partial<SpendingCapPolicy> | null | undefined): SpendingCapPolicy {
  const d = DEFAULT_PLATFORM_CONFIG.spendingCaps;
  const num = (v: unknown, lo: number, hi: number, dflt: number) => (typeof v === "number" && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : dflt);
  const minUsd = num(s?.minUsd, 1, 100_000, d.minUsd);
  const maxUsd = Math.max(minUsd, num(s?.maxUsd, 1, 100_000, d.maxUsd));
  const presets = (Array.isArray(s?.presetsUsd) ? s!.presetsUsd : d.presetsUsd).filter((x) => typeof x === "number" && Number.isFinite(x) && x >= minUsd && x <= maxUsd).map((x) => Math.round(x * 100) / 100);
  const maxWarnings = Math.round(num(s?.maxWarnings, 1, 10, d.maxWarnings));
  const warn = (Array.isArray(s?.defaultWarnPct) ? s!.defaultWarnPct : d.defaultWarnPct).filter((x) => typeof x === "number" && x > 0 && x <= 100).map(Math.round);
  return {
    enabled: typeof s?.enabled === "boolean" ? s.enabled : d.enabled,
    presetsUsd: [...new Set(presets)].sort((a, b) => a - b).slice(0, 8),
    minUsd,
    maxUsd,
    allowCustom: typeof s?.allowCustom === "boolean" ? s.allowCustom : d.allowCustom,
    defaultWarnPct: [...new Set(warn)].sort((a, b) => a - b).slice(0, maxWarnings),
    maxWarnings,
  };
}

/** Clamps the margin floor into [MIN_MARKUP_X, MAX_MARKUP_X]; invalid input → the hard minimum. */
export function clampMinMarkupX(x: number | null | undefined): number {
  if (typeof x !== "number" || !Number.isFinite(x)) return MIN_MARKUP_X;
  return Math.min(MAX_MARKUP_X, Math.max(MIN_MARKUP_X, x));
}

/** Merges a stored (possibly partial or outdated) config over the defaults. */
export function normalizeConfig(stored: Partial<PlatformConfig> | null | undefined): PlatformConfig {
  const s = stored ?? {};
  const minMarkupX = clampMinMarkupX(s.minMarkupX);
  // markupX can never be stored below the configured floor (nor outside the hard range).
  const markupX = Math.min(MAX_MARKUP_X, Math.max(minMarkupX, clampMarkupX(s.markupX)));
  return {
    ...DEFAULT_PLATFORM_CONFIG,
    ...s,
    features: { ...DEFAULT_PLATFORM_CONFIG.features, ...(s.features ?? {}) },
    disabledModels: (s.disabledModels ?? []).filter((m): m is ModelId => m in MODELS && MODELS[m as ModelId].selectable),
    markupX,
    minMarkupX,
    paygMarkupX: Math.min(MAX_MARKUP_X, Math.max(markupX, typeof s.paygMarkupX === "number" && Number.isFinite(s.paygMarkupX) ? s.paygMarkupX : DEFAULT_PAYG_MARKUP_X)),
    modeMarkupX: Object.fromEntries(
      (["fast", "pro", "max"] as const).map((m) => {
        const v = s.modeMarkupX?.[m];
        // Never below the margin floor, never outside the hard range.
        return [m, Math.min(MAX_MARKUP_X, Math.max(minMarkupX, typeof v === "number" && Number.isFinite(v) ? v : DEFAULT_PLATFORM_CONFIG.modeMarkupX[m]))];
      }),
    ) as PlatformConfig["modeMarkupX"],
    planPrices: normalizePlanPrices(s.planPrices),
    priceNoticeDays: typeof s.priceNoticeDays === "number" && Number.isFinite(s.priceNoticeDays) ? Math.min(90, Math.max(1, Math.round(s.priceNoticeDays))) : DEFAULT_PLATFORM_CONFIG.priceNoticeDays,
    planModels: s.planModels ? normalizePlanModels(s.planModels, Array.isArray(s.planModelsSeen) ? s.planModelsSeen : null) : null,
    planModelsSeen: Array.isArray(s.planModelsSeen) ? s.planModelsSeen.filter((x): x is string => typeof x === "string") : null,
    billingCurrency: (BILLING_CURRENCIES as readonly string[]).includes(String(s.billingCurrency)) ? (s.billingCurrency as BillingCurrency) : "USD",
    usdExchangeRate: typeof s.usdExchangeRate === "number" && s.usdExchangeRate > 0 ? s.usdExchangeRate : 1,
    supportModel: s.supportModel && s.supportModel in MODELS && MODELS[s.supportModel].selectable ? s.supportModel : DEFAULT_PLATFORM_CONFIG.supportModel,
    supportDailyCapUsd: typeof s.supportDailyCapUsd === "number" && s.supportDailyCapUsd >= 0 ? Math.min(s.supportDailyCapUsd, 1000) : DEFAULT_PLATFORM_CONFIG.supportDailyCapUsd,
    spendingCaps: normalizeSpendingCaps(s.spendingCaps),
    diagnosticsMarkupX: typeof s.diagnosticsMarkupX === "number" && Number.isFinite(s.diagnosticsMarkupX) ? Math.min(10, Math.max(1, s.diagnosticsMarkupX)) : DEFAULT_PLATFORM_CONFIG.diagnosticsMarkupX,
    videoClips: normalizeVideoClips(s.videoClips),
    regression: normalizeRegression(s.regression),
    longTaskMaxUsd: typeof s.longTaskMaxUsd === "number" && Number.isFinite(s.longTaskMaxUsd) ? Math.min(500, Math.max(1, s.longTaskMaxUsd)) : DEFAULT_PLATFORM_CONFIG.longTaskMaxUsd,
    outreach: normalizeOutreach(s.outreach),
    longTaskParts: typeof s.longTaskParts === "number" && Number.isInteger(s.longTaskParts) ? Math.min(6, Math.max(1, s.longTaskParts)) : DEFAULT_PLATFORM_CONFIG.longTaskParts,
    docsServers: normalizeDocsServers(s.docsServers),
    monitoringAgent: normalizeMonitoringPolicy(s.monitoringAgent),
  };
}

/**
 * The exact integer markup rate currently in force. Defense in depth: the effective multiplier is
 * `max(markupX, minMarkupX)`, so even a config that slipped past validation can never price a task
 * below the configured margin floor.
 */
export function configuredRate(config: { markupX: number; minMarkupX?: number }): MarkupRate {
  const floor = clampMinMarkupX(config.minMarkupX);
  return rateFromMultiplier(Math.max(floor, config.markupX ?? DEFAULT_MARKUP_X));
}

/**
 * The rate a task is priced at for an account on `plan`. Pay as you go uses paygMarkupX, which is
 * never lower than the plan markup; every other plan uses the plan markup.
 */
export function rateForPlan(config: { markupX: number; minMarkupX?: number; paygMarkupX?: number }, plan: string | undefined): MarkupRate {
  if (plan !== "PAYG") return configuredRate(config);
  const floor = clampMinMarkupX(config.minMarkupX);
  return rateFromMultiplier(Math.max(floor, config.markupX ?? DEFAULT_MARKUP_X, config.paygMarkupX ?? DEFAULT_PAYG_MARKUP_X));
}

/**
 * Effective cap in micro-USD. With no console setting the deployed default applies; a console
 * setting replaces it (higher or lower) but is held to the deployed ceiling.
 */
export function effectiveCapMicro(defaultMicro: number, ceilingMicro: number, overrideUsd: number | null): number {
  const ceiling = Math.max(defaultMicro, ceilingMicro);
  if (overrideUsd == null || !Number.isFinite(overrideUsd) || overrideUsd < 0) return Math.min(defaultMicro, ceiling);
  return Math.min(ceiling, Math.round(overrideUsd * 1_000_000));
}

/**
 * The rate a task is priced at: the Codaq mode's markup when the customer chose a mode, otherwise
 * (Auto, and always on Free) the plan markup. Pay as you go keeps its premium over plans: a mode's
 * markup is scaled by paygMarkupX / markupX. Never below the margin floor.
 */
export function rateFor(
  config: { markupX: number; minMarkupX?: number; paygMarkupX?: number; modeMarkupX?: { fast: number; pro: number; max: number } },
  plan: string | undefined,
  codaqMode: "fast" | "pro" | "max" | null | undefined,
): MarkupRate {
  if (!codaqMode || plan === "FREE") return rateForPlan(config, plan);
  const floor = clampMinMarkupX(config.minMarkupX);
  const base = Math.max(floor, config.markupX ?? DEFAULT_MARKUP_X);
  const mode = config.modeMarkupX?.[codaqMode] ?? DEFAULT_PLATFORM_CONFIG.modeMarkupX[codaqMode];
  const payg = plan === "PAYG" ? Math.max(base, config.paygMarkupX ?? DEFAULT_PAYG_MARKUP_X) / base : 1;
  return rateFromMultiplier(Math.max(floor, mode * payg));
}

function normalizeRegression(v: Partial<RegressionPolicy> | undefined): RegressionPolicy {
  const d = DEFAULT_PLATFORM_CONFIG.regression;
  const suite = (x: unknown, fallback: RegressionSuite) => ((REGRESSION_SUITES as readonly unknown[]).includes(x) ? (x as RegressionSuite) : fallback);
  return {
    afterDeploy: suite(v?.afterDeploy, d.afterDeploy),
    scheduled: suite(v?.scheduled, d.scheduled),
    everyHours: typeof v?.everyHours === "number" && Number.isFinite(v.everyHours) ? Math.min(24 * 30, Math.max(6, Math.round(v.everyHours))) : d.everyHours,
    maxUsdPerRun: typeof v?.maxUsdPerRun === "number" && Number.isFinite(v.maxUsdPerRun) ? Math.min(200, Math.max(1, v.maxUsdPerRun)) : d.maxUsdPerRun,
    retryFailures: typeof v?.retryFailures === "boolean" ? v.retryFailures : d.retryFailures,
  };
}

function normalizeVideoClips(v: Partial<PlatformConfig["videoClips"]> | undefined): PlatformConfig["videoClips"] {
  const d = DEFAULT_PLATFORM_CONFIG.videoClips;
  return {
    enabled: typeof v?.enabled === "boolean" ? v.enabled : d.enabled,
    maxPerTask: typeof v?.maxPerTask === "number" && Number.isInteger(v.maxPerTask) ? Math.min(6, Math.max(0, v.maxPerTask)) : d.maxPerTask,
    allowHd: typeof v?.allowHd === "boolean" ? v.allowHd : d.allowHd,
    paidPlansOnly: typeof v?.paidPlansOnly === "boolean" ? v.paidPlansOnly : d.paidPlansOnly,
    markupX: typeof v?.markupX === "number" && Number.isFinite(v.markupX) ? Math.min(10, Math.max(1, v.markupX)) : d.markupX,
  };
}

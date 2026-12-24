// Build time only (static docs pages): real prices are needed to show customer prices.
import "@codaq/core/endpoints";
/**
 * Tables for the docs, generated from the same code the platform charges and enforces with, so
 * the documentation can't drift from the product. An article includes one with
 * "<!-- facts:name -->". Values use the default platform settings; staff can change the markup
 * and plan → model routing in the console, and the docs say so where it matters.
 */
import { MODE_ORDER, MODES, PLAN_MODES,
  AGENT_WORKSPACE,
  computeCharge,
  DEFAULT_MARKUP_X,
  DEFAULT_PAYG_MARKUP_X,
  IMAGE_PRICE_LABELS,
  IMAGE_RAW_PRICES,
  MAX_VIEWERS,
  defaultPlanModels,
  DSQL_PRICE,
  FREE_SIGNUP_CREDIT,
  HUMAN_SUPPORT,
  MODELS,
  PAYG_TOPUP,
  PLAN_LIMITS,
  PLAN_ORDER,
  PLANS,
  RENEWAL_RETRY_HOURS,
  RUNNER_LIMITS,
  RUNNER_RAW_MICRO_PER_MINUTE,
  SELECTABLE_MODELS,
  YEARLY_DISCOUNT,
  yearlyPriceMicro,
  type PlanId,
} from "@codaq/core";

const money = (micro: number, digits = 2) => `$${(micro / 1_000_000).toFixed(digits)}`;
const row = (cells: (string | number)[]) => `| ${cells.join(" | ")} |`;
const table = (head: string[], rows: (string | number)[][]) => [row(head), row(head.map(() => "---")), ...rows.map(row)].join("\n");
const planName = (p: PlanId) => PLANS[p].name;
const yes = (b: boolean) => (b ? "Yes" : "No");
const rate = (x: number) => ({ numerator: Math.round(x * 100), denominator: 100 });

/** Credit for 1M input or output tokens at a multiplier. */
function perMillion(price: number, x: number) {
  return computeCharge({ inputTokens: 1_000_000, outputTokens: 0 }, { input: price, output: 0 }, rate(x)).userChargeMicro;
}

const TABLES: Record<string, () => string> = {
  plans: () =>
    table(
      ["", ...PLAN_ORDER.map(planName)],
      [
        ["Price", ...PLAN_ORDER.map((p) => (p === "FREE" ? "$0" : p === "PAYG" ? "Extra credit, for accounts that have had a paid plan" : `${money(PLANS[p].priceMicro, 0)}/month or ${money(yearlyPriceMicro(PLANS[p].priceMicro), 0)}/year`))],
        ["Credit", ...PLAN_ORDER.map((p) => (p === "FREE" ? `${money(FREE_SIGNUP_CREDIT)} once` : p === "PAYG" ? `What you buy (${money(PAYG_TOPUP.minUsd * 1e6, 0)}–${money(PAYG_TOPUP.maxUsd * 1e6, 0)} at a time), never expires` : `${money(PLANS[p].creditsMicro, 0)} every month`))],
        ["The building agent", ...PLAN_ORDER.map((p) => (PLAN_LIMITS[p].agent ? "Yes" : "No, chat only"))],
        ["AI modes", ...PLAN_ORDER.map((p) => (PLAN_MODES[p].length ? PLAN_MODES[p].map((m) => MODES[m].label.replace("Codaq ", "")).join(", ") : "Standard setup"))],
        ["Tasks at the same time", ...PLAN_ORDER.map((p) => PLAN_LIMITS[p].parallelTasks)],
        ["Boost agent (bigger step budget on large tasks)", ...PLAN_ORDER.map((p) => yes(PLAN_LIMITS[p].boost))],
        ["Extra workspaces", ...PLAN_ORDER.map((p) => PLAN_LIMITS[p].extraWorkspaces)],
        ["Collaborators per workspace", ...PLAN_ORDER.map((p) => PLAN_LIMITS[p].membersPerWorkspace || "None")],
        ["Remove \"Made with Codaq\" badge", ...PLAN_ORDER.map((p) => yes(PLAN_LIMITS[p].removeBadge))],
        ["Console running time per day", ...PLAN_ORDER.map((p) => `${RUNNER_LIMITS.dailyMinutes[p]} min`)],
        ["Help from a person", ...PLAN_ORDER.map((p) => ({ none: "No (assistant only)", billing: "Billing questions", all: "Everything" })[HUMAN_SUPPORT[p]])],
      ],
    ),

  "plan-models": () => {
    const pm = defaultPlanModels();
    return table(
      ["Model", "Provider", ...PLAN_ORDER.map(planName), "Status"],
      SELECTABLE_MODELS.map((m) => [m.label, m.provider, ...PLAN_ORDER.map((p) => (pm[p].includes(m.id) ? "✓" : "")), m.access === "pending" ? "Coming soon" : "Available"]),
    );
  },

  modes: () => {
    const names = (ids: readonly string[]) => ids.map((id) => SELECTABLE_MODELS.find((x) => x.id === id)?.label ?? id).join(", then ");
    return table(
      ["", ...MODE_ORDER.map((m) => MODES[m].label)],
      [
        ["Best for", ...MODE_ORDER.map((m) => MODES[m].description)],
        ["Builds use", ...MODE_ORDER.map((m) => names(MODES[m].models.agent.heavy))],
        ["Steps per task (model calls)", ...MODE_ORDER.map((m) => MODES[m].steps.modelCalls)],
        ["Deeper reasoning before it starts", ...MODE_ORDER.map((m) => yes(MODES[m].thinkingBudget > 0))],
        ["Design review before it finishes", ...MODE_ORDER.map((m) => yes(MODES[m].designReview))],
        ["Plans", ...MODE_ORDER.map((m) => PLAN_ORDER.filter((p) => PLAN_MODES[p].includes(m)).map(planName).join(", "))],
      ],
    );
  },

  "model-rates": () =>
    table(
      ["Model", "Input, per 1M tokens", "Output, per 1M tokens"],
      SELECTABLE_MODELS.map((m) => [m.label + (m.access === "pending" ? " (coming soon)" : ""), money(perMillion(m.pricing.input, DEFAULT_MARKUP_X)), money(perMillion(m.pricing.output, DEFAULT_MARKUP_X))]),
    ),

  "compute-rates": () =>
    table(
      ["What", "Rate", "How it's measured"],
      [
        ["Agent workspace (while the agent builds and tests)", money(AGENT_WORKSPACE.rawMicroPerMinute * DEFAULT_MARKUP_X, 4) + "/min", "Per started minute, at least 1 minute per task that uses it"],
        ["Console run (your backend)", money(RUNNER_RAW_MICRO_PER_MINUTE * DEFAULT_MARKUP_X, 4) + "/min", "Per started minute, at least 1 minute"],
        ...(Object.keys(IMAGE_RAW_PRICES) as (keyof typeof IMAGE_RAW_PRICES)[]).map((k) => [IMAGE_PRICE_LABELS[k], money(IMAGE_RAW_PRICES[k] * DEFAULT_MARKUP_X), `Per image (Pay as you go: ${money(IMAGE_RAW_PRICES[k] * DEFAULT_PAYG_MARKUP_X)})`]),
        ["Designing a graphic (create_graphic)", "Free", "Only the images used in it are charged"],
        ["Database storage", `${money((DSQL_PRICE.storageGbMonthNano / 1000) * DEFAULT_MARKUP_X)} per GB-month`, "Charged daily for the previous day"],
        ["Database compute", "By use", "Charged daily for the previous day; an idle database costs only its storage"],
      ],
    ),

  "plan-limits": () =>
    table(
      ["Limit", ...PLAN_ORDER.map(planName)],
      [
        ["Tasks at the same time", ...PLAN_ORDER.map((p) => PLAN_LIMITS[p].parallelTasks)],
        ["Extra workspaces", ...PLAN_ORDER.map((p) => PLAN_LIMITS[p].extraWorkspaces)],
        ["Admins and developers per workspace", ...PLAN_ORDER.map((p) => PLAN_LIMITS[p].membersPerWorkspace)],
        ["Viewers per workspace (free)", ...PLAN_ORDER.map((p) => (PLAN_LIMITS[p].membersPerWorkspace > 0 ? MAX_VIEWERS : 0))],
        ["Console minutes per day (resets 00:00 UTC)", ...PLAN_ORDER.map((p) => RUNNER_LIMITS.dailyMinutes[p])],
        ["Projects", ...PLAN_ORDER.map((p) => (p === "FREE" ? 10 : 200))],
        ["Published apps", ...PLAN_ORDER.map((p) => (p === "FREE" ? 3 : "No limit"))],
        ["Databases", ...PLAN_ORDER.map((p) => ({ FREE: 1, PAYG: 10, PRO: 10, SCALE: 25, TEAM: 50 })[p])],
      ],
    ),

  retries: () => RENEWAL_RETRY_HOURS.map((h, i) => `${i + 1}. ${h / 24} day${h === 24 ? "" : "s"} after the previous failed attempt`).join("\n"),

  "yearly-discount": () => `${Math.round(YEARLY_DISCOUNT * 100)}%`,
};

export function factTable(name: string): string {
  const make = TABLES[name];
  if (!make) throw new Error(`Unknown docs table "${name}"`);
  return make();
}

/** For the API reference: the model ids customers can send. */
export const MODEL_IDS = Object.values(MODELS).filter((m) => m.selectable).map((m) => m.id);

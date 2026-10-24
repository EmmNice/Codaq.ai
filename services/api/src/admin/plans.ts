/**
 * Plans & models: which AI models each plan includes. Staff with `plans:write` can add or remove
 * a model from a plan; the change applies to new requests within seconds (platform config cache)
 * and, unless they opt out, every customer is emailed what changed.
 */
import { MODELS, PLAN_ORDER, PLANS, SELECTABLE_MODELS, defaultPlanModels, limitsFor, normalizePlanModels, planModelChanges, type ModelId, type PlanId, type PlanModels } from "@codaq/core";
import { z } from "zod";
import { recentBroadcasts, startBroadcast } from "../lib/broadcast.js";
import { HttpError } from "../lib/http.js";
import { modelAccess } from "../lib/model-access.js";
import { platformConfig, savePlatformConfig } from "../lib/platform-config.js";
import { Reason, staffAudit } from "./common.js";
import type { Staff } from "./rbac.js";

const modelId = z.enum(SELECTABLE_MODELS.map((m) => m.id) as [ModelId, ...ModelId[]]);

export const PlanModelsBody = z.object({
  planModels: z.object(Object.fromEntries(PLAN_ORDER.map((p) => [p, z.array(modelId).max(30)])) as Record<PlanId, z.ZodArray<typeof modelId>>),
  /** Email every customer about the change (default on). */
  notifyCustomers: z.boolean().default(true),
  reason: Reason,
});

export async function planModelsOverview() {
  const [config, access, broadcasts] = await Promise.all([platformConfig(), modelAccess().catch(() => ({}) as Awaited<ReturnType<typeof modelAccess>>), recentBroadcasts(5)]);
  const current = config.planModels ?? defaultPlanModels();
  return {
    plans: PLAN_ORDER.map((id) => ({ id, name: PLANS[id].name, priceMicro: PLANS[id].priceMicro, agent: limitsFor(id).agent, models: current[id] })),
    models: SELECTABLE_MODELS.map((m) => ({
      id: m.id,
      label: m.label,
      provider: m.provider,
      tier: m.tier,
      // Waiting for AWS: may be put on a plan now; customers see it once AWS enables it.
      awaitingAccess: m.access === "pending" && !access[m.id]?.ok,
      disabled: config.disabledModels.includes(m.id),
    })),
    usingDefaults: !config.planModels,
    defaults: defaultPlanModels(),
    broadcasts,
  };
}

export async function updatePlanModels(staff: Staff, body: z.infer<typeof PlanModelsBody>) {
  const before = await platformConfig();
  const previous: PlanModels = before.planModels ?? defaultPlanModels();
  const next = normalizePlanModels(body.planModels);
  const changes = planModelChanges(previous, next);
  if (!changes.length) throw new HttpError(400, "NO_CHANGES", "Nothing changed.");

  await savePlatformConfig({ ...before, planModels: next }, staff.email);
  const label = (id: ModelId) => MODELS[id]?.label ?? id;
  const readable = changes.map((c) => ({ planName: PLANS[c.plan].name, added: c.added.map(label), removed: c.removed.map(label) }));
  const broadcast = body.notifyCustomers ? await startBroadcast("plan-models", readable, staff.email) : null;
  await staffAudit(staff, "PLAN_MODELS_CHANGE", "plans", { reason: body.reason, changes, notified: Boolean(broadcast), broadcastId: broadcast?.id });
  return { planModels: next, changes: readable, broadcast };
}

/** Back to the built-in defaults (also announced, when that changes anything). */
export async function resetPlanModels(staff: Staff, body: { notifyCustomers: boolean; reason: string }) {
  return updatePlanModels(staff, { planModels: defaultPlanModels(), notifyCustomers: body.notifyCustomers, reason: body.reason });
}

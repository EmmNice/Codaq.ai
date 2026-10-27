/**
 * Hourly: checks whether AWS has enabled the newer models (Claude 5.x and Opus 4.7/4.8, GPT-6.x) for this account.
 * When one starts answering it becomes available automatically on the plans that include it
 * (staff's Plans & models choice; a model added to Codaq after their last save goes on its
 * default plans), and staff get an email. Each check is one tiny call per model (16 output
 * tokens), a fraction of a cent per day.
 */
import { MODELS, PLAN_ORDER, PLANS, type ModelId } from "@codaq/core";
import { checkModelAccess } from "../lib/model-access.js";
import { notifyStaff } from "../lib/notify.js";
import { platformConfig } from "../lib/platform-config.js";

const label = (id: string) => MODELS[id as ModelId]?.label ?? id;

export async function main() {
  const { access, granted, lost, discovered, newlyCallable } = await checkModelAccess();
  const summary = Object.fromEntries(Object.entries(access).map(([id, a]) => [id, a.ok ? "available" : "waiting"]));
  const notListed = Object.fromEntries(Object.entries(discovered).map(([id, d]) => [id, d.ok ? "answers" : "refused"]));
  console.log(JSON.stringify({ job: "model-access", granted, lost, models: summary, notListed }));

  if (granted.length) {
    console.warn(`MODEL ACCESS GRANTED: ${granted.join(", ")}, now offered to the plans that include them`);
    const config = await platformConfig().catch(() => null);
    const plansFor = (id: string) => PLAN_ORDER.filter((p) => (config?.planModels ? config.planModels[p].includes(id as ModelId) : true) && !config?.disabledModels.includes(id as ModelId)).map((p) => PLANS[p].name);
    const lines = granted.map((id) => {
      const plans = plansFor(id);
      const via = access[id]?.callId ? ` (AWS published it as ${access[id]!.callId}; Codaq calls that id)` : "";
      return `- ${label(id)}${via}: ${plans.length ? `customers on ${plans.join(", ")} can pick it now` : "on no plan yet: add it in Plans & models to offer it"}`;
    });
    await notifyStaff(
      `Codaq: ${granted.map(label).join(", ")} now available`,
      `AWS enabled ${granted.length === 1 ? "a model" : "models"} for this account:\n\n${lines.join("\n")}\n\nCheck the price in Platform settings > Models against the AWS price list, and change plans in Plans & models if needed.`,
    );
  }
  if (lost.length) {
    console.error(`MODEL ACCESS LOST: ${lost.join(", ")}, hidden from customers again`);
    await notifyStaff(`Codaq: lost access to ${lost.map(label).join(", ")}`, `These models stopped answering and are hidden from customers until access returns:\n\n${lost.map((id) => `- ${label(id)}: ${access[id]?.error ?? ""}`).join("\n")}`);
  }
  if (newlyCallable.length) {
    console.warn(`NEW MODELS ANSWERING (not in Codaq's list yet): ${newlyCallable.join(", ")}. Add them in models.ts with a verified price to offer them`);
    await notifyStaff(`Codaq: new models answering`, `AWS offers models Codaq doesn't list yet, and they answer calls:\n\n${newlyCallable.map((id) => `- ${discovered[id]?.name ?? id} (${id})`).join("\n")}\n\nThey are not offered to anyone until they're added to Codaq's catalog with a verified price.`);
  }
  return { granted, lost, models: summary };
}

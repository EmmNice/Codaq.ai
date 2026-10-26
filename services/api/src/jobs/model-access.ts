/**
 * Hourly: checks whether AWS has enabled the newer models (Claude 5.x and Opus 4.7/4.8, GPT-6.x) for this account.
 * When one starts answering it becomes available automatically on the plans entitlements.ts
 * gives it (Opus 5.5 → Scale; the rest → Team; none to Plus or Free). Each check is one tiny call
 * per model (16 output tokens), a fraction of a cent per day.
 */
import { checkModelAccess } from "../lib/model-access.js";

export async function main() {
  const { access, granted, lost, discovered, newlyCallable } = await checkModelAccess();
  const summary = Object.fromEntries(Object.entries(access).map(([id, a]) => [id, a.ok ? "available" : "waiting"]));
  const notListed = Object.fromEntries(Object.entries(discovered).map(([id, d]) => [id, d.ok ? "answers" : "refused"]));
  console.log(JSON.stringify({ job: "model-access", granted, lost, models: summary, notListed }));
  if (newlyCallable.length) console.warn(`NEW MODELS ANSWERING (not in Codaq's list yet): ${newlyCallable.join(", ")}. Add them in models.ts with a verified price to offer them`);
  if (granted.length) console.warn(`MODEL ACCESS GRANTED: ${granted.join(", ")} — now offered to the plans that include them`);
  if (lost.length) console.error(`MODEL ACCESS LOST: ${lost.join(", ")} — hidden from customers again`);
  return { granted, lost, models: summary };
}

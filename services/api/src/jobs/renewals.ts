/**
 * Hourly: charges saved cards for subscriptions whose period ended, retries failed charges and
 * ends plans that were cancelled or couldn't be paid (lib/subscriptions.ts).
 */
import { dueSubscriptions, paymentsEnabled, renew, sendPriceNotices, type RenewalOutcome } from "../lib/subscriptions.js";

export async function main() {
  if (!(await paymentsEnabled())) return { skipped: "payments not configured" };
  const now = new Date();
  const due = await dueSubscriptions(now);
  const result: Record<RenewalOutcome | "error", number> = { renewed: 0, pending: 0, failed: 0, ended: 0, held: 0, skipped: 0, error: 0 };
  for (const sub of due) {
    try {
      result[await renew(sub, now)]++;
    } catch (e) {
      result.error++;
      console.error("renewal error", { sub, error: (e as Error).message });
    }
  }
  const priceNotices = await sendPriceNotices(now).catch((e) => {
    console.error("price notices failed", { error: (e as Error).message });
    result.error++;
    return 0;
  });
  console.log(JSON.stringify({ job: "renewals", due: due.length, priceNotices, ...result }));
  if (result.error) throw new Error(`${result.error} renewal(s) errored`); // alarms on failed invocations
  return result;
}

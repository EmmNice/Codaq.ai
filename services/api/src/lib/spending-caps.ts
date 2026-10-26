/**
 * Customer spending caps: each account can set its own monthly limit on AI usage (from the
 * options staff configure in Console → Settings → Spending caps), warning levels, and how many
 * tasks may run at once. Enforced atomically in ledger.reserve(); this module reads and sets them.
 * Free security fixes and paid diagnostics are not counted (they don't use the AI budget).
 */
import { GetCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { keys, limitsFor } from "@codaq/core";
import { ddb } from "./db.js";
import { env } from "./env.js";
import { HttpError } from "./http.js";
import { customerCap, getProfile, SPEND_MONTH_KEY, thisMonth } from "./ledger.js";
import { notify } from "./notifications.js";
import { platformConfig } from "./platform-config.js";

const nextMonthStart = (d = new Date()) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1)).toISOString();

export async function spendingStatus(sub: string) {
  const [profile, config] = await Promise.all([getProfile(sub), platformConfig()]);
  if (!profile) throw new HttpError(404, "NOT_FOUND");
  const policy = config.spendingCaps;
  const cap = customerCap(profile as never, policy.enabled);
  const month = thisMonth();
  const used = Number((await ddb.send(new GetCommand({ TableName: env.tableName, Key: SPEND_MONTH_KEY(sub, month), ConsistentRead: true }))).Item?.committedMicro ?? 0);
  const p = profile as { spendCapWarnPct?: number[] };
  return {
    enabled: policy.enabled,
    capMicro: cap?.capMicro ?? null,
    usedMicro: Math.max(0, used),
    remainingMicro: cap?.capMicro ? Math.max(0, cap.capMicro - used) : null,
    paused: Boolean(cap?.capMicro && used >= cap.capMicro),
    warnAtPct: p.spendCapWarnPct ?? policy.defaultWarnPct,
    maxConcurrent: cap?.maxActive ?? null,
    planMaxConcurrent: limitsFor(profile.plan).parallelTasks,
    resetsAt: nextMonthStart(),
    options: { presetsUsd: policy.presetsUsd, minUsd: policy.minUsd, maxUsd: policy.maxUsd, allowCustom: policy.allowCustom, maxWarnings: policy.maxWarnings },
  };
}

/** Sets (or removes, capUsd null) the account's own limits, validated against the staff policy. */
export async function setSpendingCap(sub: string, body: { capUsd: number | null; warnAtPct?: number[]; maxConcurrent?: number | null }) {
  const [profile, config] = await Promise.all([getProfile(sub), platformConfig()]);
  if (!profile) throw new HttpError(404, "NOT_FOUND");
  const policy = config.spendingCaps;
  if (!policy.enabled) throw new HttpError(403, "SPENDING_CAPS_OFF", "Spending limits aren't available right now.");
  if (body.capUsd !== null) {
    const ok = policy.presetsUsd.includes(body.capUsd) || (policy.allowCustom && body.capUsd >= policy.minUsd && body.capUsd <= policy.maxUsd);
    if (!ok) throw new HttpError(400, "INVALID_CAP", policy.allowCustom ? `Choose a limit between $${policy.minUsd} and $${policy.maxUsd}.` : `Choose one of: ${policy.presetsUsd.map((x) => `$${x}`).join(", ")}.`);
  }
  const warn = [...new Set((body.warnAtPct ?? policy.defaultWarnPct).map(Math.round))].filter((x) => x >= 1 && x <= 100).sort((a, b) => a - b);
  if (warn.length > policy.maxWarnings) throw new HttpError(400, "TOO_MANY_WARNINGS", `Up to ${policy.maxWarnings} warning levels.`);
  const planMax = limitsFor(profile.plan).parallelTasks;
  const conc = body.maxConcurrent == null ? null : Math.round(body.maxConcurrent);
  if (conc !== null && (conc < 1 || conc > planMax)) throw new HttpError(400, "INVALID_CONCURRENCY", `Choose 1 to ${planMax} tasks at once on your plan.`);
  const capMicro = body.capUsd === null ? null : Math.round(body.capUsd * 1_000_000);
  const sets = ["spendCapWarnPct = :w", "updatedAt = :now"];
  const removes: string[] = [];
  const values: Record<string, unknown> = { ":w": warn, ":now": new Date().toISOString() };
  if (capMicro === null) removes.push("spendCapMicro");
  else (sets.push("spendCapMicro = :c"), (values[":c"] = capMicro));
  if (conc === null) removes.push("spendCapMaxActive");
  else (sets.push("spendCapMaxActive = :m"), (values[":m"] = conc));
  await ddb.send(new UpdateCommand({ TableName: env.tableName, Key: keys.user(sub), UpdateExpression: `SET ${sets.join(", ")}${removes.length ? ` REMOVE ${removes.join(", ")}` : ""}`, ConditionExpression: "attribute_exists(PK)", ExpressionAttributeValues: values }));
  // A new cap starts its warnings again (a raised cap shouldn't stay "warned at 80%").
  await ddb.send(new UpdateCommand({ TableName: env.tableName, Key: SPEND_MONTH_KEY(sub, thisMonth()), UpdateExpression: "REMOVE warned" })).catch(() => undefined);
  return spendingStatus(sub);
}

/** After a charge settles: one in-app notice per warning level crossed this month. */
export async function spendingCapWarnings(sub: string, month: string, usedMicro: number, warned: number[]) {
  const profile = (await getProfile(sub)) as { spendCapMicro?: number; spendCapWarnPct?: number[] } | null;
  const config = await platformConfig();
  const cap = customerCap(profile as never, config.spendingCaps.enabled);
  if (!cap?.capMicro) return;
  const pct = (usedMicro / cap.capMicro) * 100;
  const levels = (profile?.spendCapWarnPct ?? config.spendingCaps.defaultWarnPct).filter((l) => pct >= l && !warned.includes(l));
  if (!levels.length) return;
  const top = Math.max(...levels);
  try {
    // Recorded first, conditionally, so two settles at once don't both notify.
    await ddb.send(new UpdateCommand({ TableName: env.tableName, Key: SPEND_MONTH_KEY(sub, month), UpdateExpression: "SET warned = list_append(if_not_exists(warned, :e), :l)", ConditionExpression: "attribute_not_exists(warned) OR NOT contains(warned, :top)", ExpressionAttributeValues: { ":e": [], ":l": levels, ":top": top } }));
  } catch {
    return;
  }
  const capUsd = (cap.capMicro / 1e6).toFixed(2);
  await notify(sub, {
    kind: "system",
    title: top >= 100 ? "Monthly spending limit reached" : `You've used ${top}% of your spending limit`,
    body: top >= 100 ? `You've reached your $${capUsd} limit for this month, so new AI tasks are paused. Raise the limit in Settings → Usage, or it resets on the 1st.` : `You've used $${(usedMicro / 1e6).toFixed(2)} of your $${capUsd} monthly limit.`,
    url: "/settings?tab=usage",
  });
}

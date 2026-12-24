/**
 * Monitoring Agent sweep (every 5 minutes). For each watched, published app: group the errors
 * its visitors hit in the last 24 hours, and start one fix for the most frequent new error that
 * the app's daily limits allow. One fix per app at a time; never alongside another task.
 */
import { InvokeCommand, LambdaClient } from "@aws-sdk/client-lambda";
import { groupErrors, isPaidPlan, MIN_BALANCE_TO_GENERATE, modelReachable, monitoringPrompt, pickMonitoringModel, planAllowsModel, shouldOpenIncident, type ModelId, type PlanId } from "@codaq/core";
import { newId } from "../lib/db.js";
import { capability, env } from "../lib/env.js";
import { getProfile } from "../lib/ledger.js";
import { activeTask, startLive } from "../lib/live.js";
import { approvedModels } from "../lib/model-access.js";
import { dayUsage, handledSignatures, listMonitored, markScanned, openIncident, recentErrorSamples, setMonitored, settingsOf } from "../lib/monitoring.js";
import { platformConfig } from "../lib/platform-config.js";
import { getProject } from "../lib/projects.js";
import type { GenerateJob } from "../worker/generate.js";

const lambda = new LambdaClient({});

export interface SweepResult {
  projects: number;
  started: number;
  skipped: Record<string, number>;
}

export async function main(): Promise<SweepResult> {
  const out: SweepResult = { projects: 0, started: 0, skipped: {} };
  const skip = (why: string) => (out.skipped[why] = (out.skipped[why] ?? 0) + 1);
  if (!capability("monitoringAgent")) return out;
  const [config, approved] = await Promise.all([platformConfig(), approvedModels().catch(() => [] as string[])]);
  const policy = config.monitoringAgent;
  if (!policy.enabled || !config.features.generation) return out;

  for (const m of await listMonitored()) {
    out.projects++;
    try {
      const project = await getProject(m.ownerSub, m.projectId).catch(() => null);
      if (!project) {
        await setMonitored(m.ownerSub, m.projectId, { enabled: false, autoPublish: false, dailyBudgetUsd: 1, maxFixesPerDay: 1 });
        skip("project deleted");
        continue;
      }
      const settings = settingsOf(project as { monitoring?: never }, policy);
      if (!settings.enabled) {
        await setMonitored(m.ownerSub, m.projectId, settings);
        skip("turned off");
        continue;
      }
      if (!(project as { publishedUrl?: string }).publishedUrl) {
        skip("not published");
        continue;
      }
      const profile = await getProfile(m.ownerSub);
      if (!profile || profile.status !== "ACTIVE") {
        skip("account not active");
        continue;
      }
      // Paid plans only. A downgrade stops the agent without changing the owner's settings.
      if (!isPaidPlan(profile.plan)) {
        skip("not a paid plan");
        continue;
      }
      if (profile.balanceMicro < MIN_BALANCE_TO_GENERATE) {
        skip("no credit");
        continue;
      }

      const since = new Date(Date.now() - 24 * 3600_000).toISOString();
      const [samples, handled, usage, running] = await Promise.all([recentErrorSamples(m.projectId, since), handledSignatures(m.projectId), dayUsage(m.projectId), activeTask(m.projectId)]);
      const groups = groupErrors(samples);
      await markScanned(m.projectId);
      if (!groups.length) continue;

      const pick = groups.find((g) => shouldOpenIncident({ group: g, handled, fixesToday: usage.fixes, spentTodayMicro: usage.chargedMicro, settings, taskRunning: Boolean(running) }).open);
      if (!pick) {
        const why = shouldOpenIncident({ group: groups[0]!, handled, fixesToday: usage.fixes, spentTodayMicro: usage.chargedMicro, settings, taskRunning: Boolean(running) }).reason;
        skip(why ?? "nothing new");
        continue;
      }

      const plan = profile.plan as PlanId;
      const model: ModelId = pickMonitoringModel((id) => modelReachable(id, approved) && !config.disabledModels.includes(id) && planAllowsModel(plan, id, config.planModels ?? undefined));
      const generationId = newId();
      const incident = await openIncident({ projectId: m.projectId, signature: pick.signature, message: pick.message, path: pick.path, count: pick.count, generationId, model });
      if (!incident) {
        skip("taken by another sweep");
        continue;
      }
      const budgetMicro = Math.max(0, settings.dailyBudgetUsd * 1_000_000 - usage.chargedMicro);
      const prompt = monitoringPrompt(pick);
      const job: GenerateJob = {
        sub: m.ownerSub,
        connectionId: "",
        generationId,
        projectId: m.projectId,
        prompt,
        displayPrompt: `Monitoring Agent: fix "${pick.message.slice(0, 120)}"`,
        model,
        fix: true,
        autonomy: "auto",
        monitoring: { incidentId: incident.incidentId, budgetMicro, autoPublish: settings.autoPublish, error: { message: pick.message, path: pick.path } },
      };
      // An editor that has the project open follows the fix like any other task.
      await startLive({ generationId, projectId: m.projectId, sub: m.ownerSub, prompt: job.displayPrompt ?? prompt, connectionId: "" });
      await lambda.send(new InvokeCommand({ FunctionName: env.workerFunctionName, InvocationType: "Event", Payload: Buffer.from(JSON.stringify(job)) }));
      console.log(JSON.stringify({ event: "MONITORING_INCIDENT", projectId: m.projectId, incidentId: incident.incidentId, generationId, model, count: pick.count, budgetMicro, autoPublish: settings.autoPublish }));
      out.started++;
    } catch (e) {
      console.warn("monitoring sweep failed for a project", m.projectId, (e as Error).message);
      skip("error");
    }
  }
  console.log(JSON.stringify({ event: "MONITORING_SWEEP", ...out }));
  return out;
}

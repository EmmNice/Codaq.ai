// Server only: model endpoints and real prices (never shipped to clients).
import "@codaq/core/endpoints";
import { updateIncident } from "../lib/monitoring.js";
import { closeUnfinishedIncident } from "./monitoring-result.js";
import { ConverseCommand, ConverseStreamCommand, type ConverseCommandOutput, type ConverseStreamOutput, type Message } from "@aws-sdk/client-bedrock-runtime";
import { attachmentPreamble, chargeForAttachments, imageBlocks, modelReadsImages, readAttachments, type Attachment, type AttachmentInput } from "../lib/attachments.js";
import { GetCommand, PutCommand, QueryCommand } from "@aws-sdk/lib-dynamodb";
import { buildApp, findEntry } from "@codaq/core/preview";
import { autoModelFor, byokModelSpec, parseByokChoice, type ByokProvider,
  affordableOutputTokens,
  hardDeadline,
  WORKER_TIMEOUT_SECONDS,
  computeCharge,
  rateFor,
  rateForPlan,
  PlanModelError, ModeNotInPlanError, isModeChoice,
  limitsFor,
  isPaidPlan,
  planAllowsModel,
  decideRoute,
  estimateTokens,
  getModel,
  keys,
  maxChargeForCall,
  MIN_BALANCE_TO_GENERATE,
  monitoringRate,
  multiplierOf,
  MODELS,
  ROUTER_MODEL,
  INTENT_SYSTEM_PROMPT,
  scanFiles,
  StreamMeter,
  summarizeFindings,
  projectNameFromPrompt,
  UNTITLED_PROJECT,
  type ChargeBreakdown,
  type Finding,
  type MarkupRate,
  type ModelId,
  type ModelSpec,
  type PreviousTurn,
  classifierInput,
  unverifiedClaims,
  estimateSize,
  isContinueRequest,
  nextPhase,
  parsePhases,
  PHASED_SPEC,
  type RequestSize,
  defaultPlanModels,
  type PlanModels,
} from "@codaq/core";
import { vetDependencies } from "../agent/packages.js";
import { AGENT_SYSTEM_PROMPT, CHAT_SYSTEM_PROMPT, parseAgentOutput, PLAN_SYSTEM_PROMPT, projectContext } from "../agent/prompt.js";
import { ddb, nowIso, ttlIn } from "../lib/db.js";
import { env } from "../lib/env.js";
import {
  AccountBlockedError,
  addStats,
  getDayStats,
  getProfile,
  InsufficientBalanceError,
  recordMetered,
  reserve,
  settle,
  TooManyConcurrentError,
  SpendPausedError,
  SpendingCapError,
} from "../lib/ledger.js";
import { signal } from "../lib/security.js";
import { platformConfig, spendCaps } from "../lib/platform-config.js";
import { flag } from "../llm/config.js";
import { approvedModels } from "../lib/model-access.js";
import { keyForTask, markKeyProblem } from "../lib/byok-store.js";
import { ByokError, byokConverse } from "../lib/byok-providers.js";
import { getFiles, getProject, renameProject, saveVersion, validatePath } from "../lib/projects.js";
import { deploymentStatusBlock } from "../agent/deployment-status.js";
import { send } from "../lib/ws.js";
import { resolveBilledUsage } from "./usage.js";
import { runToolAgent } from "./agent-run.js";
import type { Continuation } from "./handoff.js";
import { getPhased, pausePhase, retryPhaseLater, type PhaseJob } from "./phased.js";
import { capability } from "../lib/env.js";

import { screenInput } from "../lib/guardrail.js";

/** Smallest generation worth starting; below this the user gets the upgrade prompt. */
const MIN_OUTPUT_TOKENS = 512;
const ROUTER_MAX_TOKENS = 8;
/** Chat replies are short; this also bounds their cost. */
const CHAT_MAX_OUTPUT_TOKENS = 1500;
/** In chat mode the model sees at most this much project code (enough to answer questions about it). */
const CHAT_CONTEXT_CHARS = 40_000;
/**
 * Tried in order on "Auto" when the routed model is unavailable. Only models cheaper than the
 * routed one are used, so the credit already reserved always covers the fallback.
 */
const FALLBACK_MODELS: ModelId[] = ["claude-haiku-4-5", "nova-pro", "gpt-oss-120b", "llama-4-maverick"];
const UNAVAILABLE_ERRORS = ["ResourceNotFoundException", "AccessDeniedException", "ServiceUnavailableException", "ModelNotReadyException"];
const FLUSH_MS = 80;
const CANCEL_CHECK_MS = 1500;

export interface GenerateJob {
  /** Who runs the task: pays for it and receives its messages. */
  sub: string;
  /** Who owns the project (differs from sub for a workspace collaborator). Storage uses this. */
  ownerSub?: string;
  connectionId: string;
  generationId: string;
  projectId: string;
  prompt: string;
  model: string; // "auto" or a ModelId
  /** Set for automatic/user "fix this error" requests: always agent mode. */
  fix?: boolean;
  /** "ask" (default): the agent asks before sensitive steps. "auto": autonomous, never waits. */
  autonomy?: "ask" | "auto";
  /** "Fix with Codaq" on blocking security findings: free to the customer, Codaq's models only. */
  securityFix?: boolean;
  /** Plan mode: reply with a plan to approve (chat only, nothing changes). */
  planOnly?: boolean;
  /** Spec mode: the agent writes a spec under .codaq/specs/ and changes nothing else (agent/spec.ts). */
  specOnly?: boolean;
  /** Running a spec's task(s): always the agent, never chat. */
  specTask?: boolean;
  /** The editor shows the Build Board (structured events); needs capability buildBoard. */
  board?: boolean;
  /** What the chat shows when `prompt` carries more for the model ("Build this plan." + the plan). */
  displayPrompt?: string;
  /** Images/videos attached to the message, already checked to be the caller's (lib/attachments.ts). */
  attachments?: Attachment[];
  /** Long tasks: a later part of a task that ran out of time (worker/handoff.ts). */
  continuation?: Continuation;
  /** "Keep fixing" a draft (lib/drafts.ts): start from its files, on top of the current version. */
  draftId?: string;
  /** Phased build: build phase `run` of the project's SPEC.md (worker/phased.ts). */
  phase?: PhaseJob;
  /** Phased build: write or change the phase plan (SPEC.md) instead of building. */
  phasePlan?: RequestSize;
  /** Started by the Monitoring Agent (jobs/monitoring.ts) for an incident in the published app. */
  monitoring?: MonitoringJob;
}

export interface MonitoringJob {
  incidentId: string;
  /** The error being fixed, for the visitor test. */
  error?: { message: string; path: string };
  /** What's left of the app's daily budget: the task can't be charged more. */
  budgetMicro: number;
  autoPublish: boolean;
}

export { cancelKey } from "../lib/cancel.js";
import { isCancelled } from "../lib/cancel.js";
import { sharded } from "../lib/shards.js";
import { getReservation, settleOrphan } from "../jobs/orphans.js";
import { converse as callModel, converseStream as callStream } from "../llm/converse.js";

/** How many earlier turns the model sees. Enough for follow-ups, small enough to keep cost flat. */
const HISTORY_TURNS = 4;
const HISTORY_USER_CHARS = 1500;
const HISTORY_REPLY_CHARS = 1200;

/**
 * The last few turns of this project's conversation, oldest first. Each earlier reply is the
 * summary the user saw plus the files it touched, never the full file contents (the current
 * files are sent separately), so history stays cheap.
 */
export async function recentTurns(projectId: string, limit = HISTORY_TURNS): Promise<PreviousTurn[]> {
  const res = await ddb.send(
    new QueryCommand({
      TableName: env.tableName,
      KeyConditionExpression: "PK = :pk AND begins_with(SK, :g)",
      ExpressionAttributeValues: { ":pk": `PROJECT#${projectId}`, ":g": "GEN#" },
      ScanIndexForward: false,
      Limit: limit,
    }),
  );
  return (res.Items ?? []).reverse().map((g) => {
    const touched = (g.files as string[] | undefined)?.length ? `\n(Changed files: ${(g.files as string[]).slice(0, 20).join(", ")})` : "";
    return {
      user: String(g.prompt ?? "").slice(0, HISTORY_USER_CHARS),
      assistant: (String(g.message ?? "").slice(0, HISTORY_REPLY_CHARS) + touched).trim() || "(no reply)",
      intent: g.intent as PreviousTurn["intent"],
    };
  });
}

/** Earlier turns as Converse messages (user/assistant must alternate, starting with user). */
export function historyMessages(turns: PreviousTurn[]): Message[] {
  return turns.flatMap((t): Message[] => [
    { role: "user", content: [{ text: t.user || "(empty)" }] },
    { role: "assistant", content: [{ text: t.assistant }] },
  ]);
}

/**
 * Intent classification with Nova Micro (~$0.00002 per call). It sees the latest message, whether
 * the project has files, and a short slice of the previous turn so "yes, do it" means what Codaq
 * offered. Failure is fine: the heuristic in @codaq/core takes over.
 */
async function classify(
  prompt: string,
  hasFiles: boolean,
  previous: PreviousTurn | null,
  rate: MarkupRate,
): Promise<{ text: string | null; charge: ChargeBreakdown | null }> {
  const router = MODELS[flag("claudeSmallJobs") ? "claude-haiku-5-5" : ROUTER_MODEL];
  try {
    const res = await callModel(
      {
        modelId: router.bedrockModelId,
        system: [{ text: INTENT_SYSTEM_PROMPT }],
        messages: [{ role: "user", content: [{ text: classifierInput(prompt, hasFiles, previous) }] }],
        inferenceConfig: { maxTokens: ROUTER_MAX_TOKENS, temperature: 0 },
      },
      { purpose: "router", signal: AbortSignal.timeout(4000) },
    );
    const usage = { inputTokens: res.usage?.inputTokens ?? 0, outputTokens: res.usage?.outputTokens ?? 0 };
    return {
      text: res.output?.message?.content?.find((b) => typeof b.text === "string")?.text ?? null,
      charge: computeCharge(usage, router.pricing, rate),
    };
  } catch (e) {
    console.warn("router failed, using heuristic", e);
    return { text: null, charge: null };
  }
}

/**
 * Phased build: "continue" (or a retry after a pause) picks up the first unfinished phase in
 * SPEC.md, never the start of the project. Returns the job unchanged when it isn't that.
 */
async function resumedPhaseJob(job: GenerateJob, plan: Parameters<typeof isPaidPlan>[0], files: Record<string, string>): Promise<GenerateJob> {
  if (job.phase || job.continuation || !capability("phasedBuild") || !isPaidPlan(plan) || !isContinueRequest(job.prompt) || !files[PHASED_SPEC]) return job;
  const st = await getPhased(job.projectId).catch(() => null);
  const nx = nextPhase(parsePhases(files[PHASED_SPEC]));
  if (!st || st.status === "done" || st.status === "planned" || !nx) return job;
  console.log(JSON.stringify({ event: "PHASE_RESUMED", projectId: job.projectId, phase: nx.n, generationId: job.generationId }));
  return { ...job, phase: { run: nx.n, mode: st.mode ?? "ask" }, ...(st.draftPhase === nx.n && st.draftId ? { draftId: st.draftId } : {}) };
}

/** Settles a crashed task's reservation, if it still has one. Null when there was nothing to settle. */
export async function releaseAfterCrash(job: Pick<GenerateJob, "sub" | "generationId">): Promise<{ balanceMicro: number } | null> {
  const resv = await getReservation(job.sub, job.generationId);
  if (!resv) return null;
  const r = await settleOrphan(resv, "worker-error");
  return { balanceMicro: r.balanceMicro };
}

async function fail(job: GenerateJob, code: string, message: string, balanceMicro?: number) {
  // A Monitoring Agent task that can't start records why on its incident.
  if (job.monitoring) await updateIncident(job.projectId, job.monitoring.incidentId, { status: "skipped", summary: message }).catch(() => undefined);
  return send(job.connectionId, { type: "error", generationId: job.generationId, code, message, balanceMicro });
}

/** Entry point: any unexpected failure still reaches the user (and any held credit is swept back). */
export async function main(job: GenerateJob, context?: { getRemainingTimeInMillis?: () => number }): Promise<void> {
  // The hard deadline comes from the Lambda itself, so agent work always ends before it is stopped.
  const deadline = hardDeadline(Date.now(), context?.getRemainingTimeInMillis?.() ?? WORKER_TIMEOUT_SECONDS * 1000);
  // Keep the event loop alive for the whole task. Some awaits (AbortSignal.timeout, idle keep-alive
  // sockets) hold only unref'd handles; if the loop drains while one is pending, Node exits and
  // Lambda reports Runtime.NodeJsExit mid-task. Cleared when the task ends.
  const keepAlive = setInterval(() => undefined, 30_000);
  try {
    await run(job, deadline);
  } catch (e) {
    console.error("generation crashed", { generationId: job.generationId, e });
    // The error is caught here, so Lambda's on-failure handler never runs. Settle the task now
    // (charge only what was used) so its credit and its task slot come back straight away.
    // Idempotent; the sweeper stays as the backstop if this fails too.
    const settled = await releaseAfterCrash(job).catch((err) => (console.error("crash settle failed", { generationId: job.generationId, err }), null));
    await fail(
      job,
      "INTERNAL",
      settled ? "Something went wrong. You were only charged for the work completed; the rest is refunded." : "Something went wrong. Any unused credit is returned automatically within 30 minutes.",
      settled?.balanceMicro,
    );
  } finally {
    clearInterval(keepAlive);
  }
}

async function run(job: GenerateJob, deadline: number): Promise<void> {
  const startedAt = Date.now();
  let fellBack = false;
  const profile = await getProfile(job.sub);
  if (!profile) return void (await fail(job, "NO_PROFILE", "Account not found."));
  // Live tests of long tasks (eval/long-task-live.ts) give their throwaway account a short time
  // limit per part, so hand-offs can be tested on production without touching anyone else's
  // tasks. Only the SES-simulator test addresses, and only written straight to the table.
  const testPartMs = (profile as { testPartMs?: number }).testPartMs;
  if (typeof testPartMs === "number" && testPartMs >= 120_000 && /@simulator\.amazonses\.com$/.test(String(profile.email ?? ""))) deadline = Math.min(deadline, startedAt + testPartMs);
  if (job.continuation) {
    // Each part runs once, even if the queue delivers it twice.
    const claimed = await claimPart(job.continuation.taskId, job.continuation.part, job.generationId);
    if (!claimed) return void console.warn(JSON.stringify({ event: "LONG_TASK_DUPLICATE_PART", taskId: job.continuation.taskId, part: job.continuation.part }));
    // A Stop sent during the hand-off went to the previous part: it stops the task here.
    if (job.continuation.from && (await isCancelled(job.continuation.from, job.sub))) {
      await addStats({ long_task_stopped: 1 }).catch(() => undefined);
      return void (await fail(job, "STOPPED", "You stopped this task. Everything done before that is saved."));
    }
  }
  // Plan mode and Autonomous mode are paid features: Free always gets Ask first and builds
  // directly, whatever the client sent (an old app or a crafted request).
  if (!isPaidPlan(profile.plan)) {
    job.planOnly = false;
    job.specOnly = false;
    job.phase = undefined;
    job.autonomy = "ask";
  }
  if (profile.status !== "ACTIVE") {
    return void (await fail(job, "ACCOUNT_BLOCKED", `Your account is paused. Contact ${env.supportEmail}.`));
  }
  // The Monitoring Agent is a paid feature behind its own switch; re-checked here in case the plan
  // changed or staff turned it off after the incident was opened.
  if (job.monitoring) {
    if (!isPaidPlan(profile.plan)) return void (await fail(job, "NOT_IN_PLAN", "The Monitoring Agent is available on paid plans."));
    if (!capability("monitoringAgent")) return void (await fail(job, "FEATURE_DISABLED", "The Monitoring Agent is turned off."));
    if (job.monitoring.budgetMicro < MIN_BALANCE_TO_GENERATE) return void (await fail(job, "BUDGET", "Today's Monitoring Agent budget for this app is used up."));
  }
  if (profile.balanceMicro < MIN_BALANCE_TO_GENERATE && !job.securityFix) {
    return void (await fail(job, "INSUFFICIENT_BALANCE", "You're out of credits. Upgrade your plan to keep building.", profile.balanceMicro));
  }

  // Platform kill-switches: hard daily caps on raw AWS spend protect against runaway cost.
  const [day, caps, loaded, approved] = await Promise.all([getDayStats(), spendCaps(), platformConfig(), approvedModels().catch(() => [] as string[])]);
  // Free plan on Claude (claudeFreePlan): the plan also includes Haiku 5.5, whatever staff picked for it.
  const config = flag("claudeFreePlan") ? { ...loaded, planModels: withFreeModel(loaded.planModels, "claude-haiku-5-5") } : loaded;
  if (!config.features.generation) return void (await fail(job, "FEATURE_DISABLED", config.maintenanceMessage));
  // Capture the markup once, at the start of the task (Pay as you go has its own); the whole task
  // is priced at this exact rate even if staff change the setting or the plan changes while it runs.
  // The router call is priced at the plan rate; the task itself at its mode's rate (set after routing).
  let rate = rateForPlan(config, profile.plan);
  if ((day.rawCostMicro ?? 0) >= caps.globalMicro) {
    console.error("GLOBAL DAILY SPEND CAP HIT", day);
    // "Continue" on a paused phased build is a phase job too (resolved below for normal runs):
    // at the cap it waits and retries like any other phase instead of failing outright.
    if (!job.phase) job = await resumedPhaseJob(job, profile.plan, await getFiles(job.ownerSub ?? job.sub, job.projectId).catch(() => ({}) as Record<string, string>));
    if (job.phase && (await retryPhaseLater({ ...job, requestedModel: job.model }, "Codaq is at capacity right now", (await getFiles(job.ownerSub ?? job.sub, job.projectId).catch(() => ({}) as Record<string, string>))[PHASED_SPEC]))) return;
    if (job.phase) await pausePhase(job.projectId, job.phase.run);
    return void (await fail(job, "CAPACITY", job.phase ? `Codaq is at capacity right now, so Phase ${job.phase.run} is paused. Your app keeps every phase that's done. Say "continue" later and Codaq picks up from Phase ${job.phase.run}.` : "Codaq is at capacity right now. Please try again later."));
  }
  if (profile.plan === "FREE" && (day.freeRawCostMicro ?? 0) >= caps.freeMicro) {
    return void (await fail(job, "FREE_CAPACITY", "Free capacity for today is used up. Upgrade for priority access."));
  }

  // Bedrock Guardrail (capability "guardrails"): block prompt attacks and abusive content before
  // any model sees them; mask leaked credentials. Free for the user, fails open on errors.
  // Auto-fix jobs are screened too (only the customer's text, not the error output), so setting
  // "fixError" can't be used to skip screening.
  const FIX_MARK = "\n\nError to fix:\n";
  const screenText = job.fix && job.prompt.includes(FIX_MARK) ? job.prompt.slice(0, job.prompt.indexOf(FIX_MARK)) : job.prompt;
  // Codaq-written security-fix prompts (job.securityFix) aren't customer text and skip it.
  if (!job.securityFix) {
    const screening = await screenInput(screenText);
    if (screening.action === "block") {
      console.warn("guardrail blocked input", { generationId: job.generationId, reasons: screening.reasons });
      await signal({ kind: (screening.reasons ?? []).some((r) => /PROMPT_ATTACK/i.test(String(r))) ? "prompt_injection" : "acceptable_use_review", sub: job.sub, note: `guardrail: ${(screening.reasons ?? []).join(",")}`.slice(0, 200), action: "ai_task" });
      return void (await fail(
        job,
        "CONTENT_BLOCKED",
        "I can't help with that request. If you think this is a mistake, rephrase it or contact support.",
      ));
    }
    if (screening.masked) {
      await send(job.connectionId, {
        type: "notice",
        generationId: job.generationId,
        message: "I removed what looked like a password, key or card number from your message. Never paste secrets into chat; use the project's environment variables instead.",
      });
      job = { ...job, prompt: job.prompt.replace(screenText, screening.text) };
    }
  }

  const [project, files, history] = await Promise.all([
    getProject(job.ownerSub ?? job.sub, job.projectId),
    getFiles(job.ownerSub ?? job.sub, job.projectId),
    recentTurns(job.projectId).catch((e) => {
      console.warn("history unavailable", e);
      return [] as PreviousTurn[];
    }),
  ]);
  const previous = history.at(-1) ?? null;
  const priorMessages = historyMessages(history);
  // Phased build: "continue" (or a retry after a pause) picks up the first unfinished phase in
  // SPEC.md, never the start of the project.
  if (!job.phase) job = await resumedPhaseJob(job, profile.plan, files);
  if (job.phase) {
    const run = job.phase.run;
    const ph = parsePhases(files[PHASED_SPEC]).find((p) => p.n === run);
    if (!ph) return void (await fail(job, "PHASE_NOT_FOUND", `Phase ${run} isn't in this project's plan (SPEC.md). Ask Codaq to plan the project again.`));
    if (ph.done) return void (await fail(job, "PHASE_DONE", `Phase ${run} (${ph.title}) is already done and tested. Start the next phase instead.`));
  }

  // 1) Route
  await send(job.connectionId, { type: "status", generationId: job.generationId, stage: "routing" });
  // Bring your own key: the customer's own provider runs the task. Checked here (paid plan, key
  // saved and enabled); every Codaq charge for the task is zero.
  // Free security fixes always run on Codaq's models (never on the customer's own key).
  const byokProvider = job.securityFix ? null : parseByokChoice(job.model);
  let byok: { provider: ByokProvider; apiKey: string; model: string } | null = null;
  if (byokProvider) {
    try {
      byok = { provider: byokProvider, ...(await keyForTask(job.sub, byokProvider)) };
    } catch (e) {
      const he = e as { code?: string; message?: string };
      return void (await fail(job, he.code ?? "BYOK_ERROR", he.message ?? "Your API key couldn't be used."));
    }
  }
  // Intent is classified for every message (even with a pinned model): the model choice says
  // nothing about whether the user wants code written.
  const fileCount = Object.keys(files).length;
  // A later part of a long task keeps the first part's route (no second classification).
  // Plan mode still classifies the message: a greeting or question in Plan mode gets a plain reply,
  // not a plan card with a Build button (only build/change requests become a plan).
  const c = job.continuation ? { text: job.continuation.route, charge: null } : job.phase ? { text: "change heavy", charge: null } : job.fix || job.securityFix || job.specOnly || job.draftId ? { text: "change standard", charge: null } : job.specTask ? { text: /^Run all remaining tasks/i.test(job.prompt) ? "change heavy" : "change standard", charge: null } : await classify(job.prompt, fileCount > 0, previous, rate);
  // BYOK: Codaq absorbs the tiny routing call, so the task charges no Codaq AI credit at all.
  let routerCharge: ChargeBreakdown | null = byok && c.charge ? { ...c.charge, userChargeMicro: 0, rawCostMicro: c.charge.rawCostMicro } : c.charge;
  const paths = Object.keys(files);
  let route: ReturnType<typeof decideRoute>;
  try {
    route = decideRoute({
    plan: profile.plan,
    approvedModels: approved,
    planModels: config.planModels ?? undefined,
    requestedModel: byok || job.securityFix ? "auto" : job.model,
    classifierOutput: c.text,
    prompt: job.prompt,
    fileCount,
    previous,
    project: {
      hasBackend: paths.some((p) => /^(server|api|backend)\//.test(p) || /(^|\/)(requirements\.txt|go\.mod|main\.py|app\.py)$/.test(p)),
      totalChars: Object.values(files).reduce((s, f) => s + f.length, 0),
    },
  });
  } catch (e) {
    if (e instanceof ModeNotInPlanError) return void (await fail(job, "MODE_NOT_IN_PLAN", `${e.message} Upgrade to use it, or choose another mode.`));
    if (e instanceof PlanModelError) return void (await fail(job, "MODEL_NOT_IN_PLAN", `${e.message} Choose Auto or upgrade to use it.`));
    throw e;
  }
  // Codaq modes are priced differently (Fast below the plan rate, Max above). Auto keeps the plan rate.
  rate = rateFor(config, profile.plan, route.codaqMode);
  // Monitoring Agent: the plan's rate times the multiplier staff set (Console → Settings).
  if (job.monitoring) {
    if (!config.monitoringAgent.enabled) return void (await fail(job, "FEATURE_DISABLED", "The Monitoring Agent is turned off."));
    rate = monitoringRate(rate, config.monitoringAgent);
  }
  // Build mode (the user did NOT ask for a plan or spec): a borderline request builds rather than
  // returning a plan card. Selecting Build means build: a "clarify" from the classifier becomes a
  // change/build run; the agent asks a short question itself only if a detail is genuinely missing.
  if (!job.planOnly && !job.specOnly && !job.specTask && route.intent === "clarify") {
    route = { ...route, intent: fileCount > 0 ? "change" : "build", mode: "agent" };
  }
  // Phased build (capability phasedBuild): a large request (more than ~4 features or ~15 files) is
  // planned in phases first. The planner writes SPEC.md only; the user edits it or starts it.
  const sizeCheck =
    capability("phasedBuild") && isPaidPlan(profile.plan) && !job.continuation && !job.phase && !job.specOnly && !job.specTask && !job.draftId && !job.fix && !job.securityFix && !job.displayPrompt && (route.intent === "build" || route.intent === "change" || route.intent === "clarify")
      ? estimateSize(job.prompt, fileCount, { deep: capability("deepBuild") })
      : null;
  const changePhasePlan = capability("phasedBuild") && isPaidPlan(profile.plan) && !job.phase && /^change the phase plan\b/i.test(job.prompt) && parsePhases(files[PHASED_SPEC]).length > 0;
  if (sizeCheck?.large || changePhasePlan) {
    job = { ...job, planOnly: false, phasePlan: sizeCheck?.large ? sizeCheck : { modules: [], estimatedFiles: 0, large: true, reason: "the user's change to the plan" } };
    route = { ...route, intent: "change", mode: "agent", complexity: "standard" };
    console.log(JSON.stringify({ event: "PHASED_PLAN", projectId: job.projectId, size: sizeCheck?.reason ?? "plan change", generationId: job.generationId }));
  }
  if (job.phase) route = { ...route, intent: "change", mode: "agent", complexity: "heavy" };
  // Plan mode produces a plan ONLY when the message asks to build or change something. A greeting,
  // thanks or a question gets a plain chat reply with no plan card or Build button. A
  // request too vague to build (clarify) also gets a plan.
  const planRequested = Boolean(job.planOnly) && (route.intent === "build" || route.intent === "change" || route.intent === "clarify" || route.intent === "deploy");
  if (planRequested) route = { ...route, intent: "clarify", mode: "chat" };
  // A spec is written (and its tasks run) by the agent, whatever the classifier would say.
  if (job.specOnly || job.specTask || job.draftId) route = { ...route, intent: "change", mode: "agent" };
  const planning = route.mode === "chat" && (planRequested || route.intent === "clarify");
  const chat = route.mode === "chat";
  // Plans without the agent are refused before anything is reserved or charged (no plan is like this
  // by default; kept so staff or a future plan can switch the agent off).
  if (!chat && !limitsFor(profile.plan).agent) {
    await addStats({ agent_refused_free: 1 }).catch(() => undefined);
    return void (await fail(
      job,
      "AGENT_NOT_IN_PLAN",
      "Building and changing apps uses the Codaq agent, which isn't included in your plan. You can still chat to ask questions and plan your app.",
    ));
  }
  let model: ModelSpec = byok ? byokModelSpec(byok.provider, byok.model) : getModel(route.model);
  // A plan is worth the stronger chat model (it decides the whole build); Free keeps its own.
  if (planning && !byok && (job.model === "auto" || isModeChoice(job.model))) model = getModel(autoModelFor(profile.plan, "chat", "heavy", approved, config.planModels ?? undefined));
  // Plans with a fixed agent model (Free) build with it; their own picks apply to chat.
  const agentModel = flag("claudeFreePlan") && profile.plan === "FREE" && approved.includes("claude-haiku-5-5") ? "claude-haiku-5-5" : limitsFor(profile.plan).agentModel;
  if (!byok && !chat && agentModel && !config.disabledModels.includes(agentModel) && planAllowsModel(profile.plan, agentModel, config.planModels ?? undefined)) model = getModel(agentModel);
  // Last line of defence: whatever picked it, a model the plan doesn't include never runs.
  if (!byok && !planAllowsModel(profile.plan, model.id, config.planModels ?? undefined)) {
    const alt = autoModelFor(profile.plan, chat ? "chat" : "agent", route.complexity, approved, config.planModels ?? undefined);
    console.warn(JSON.stringify({ generationId: job.generationId, event: "MODEL_NOT_IN_PLAN", plan: profile.plan, picked: model.id, using: alt }));
    model = getModel(alt);
  }
  // Auto never routes to a model staff switched off; it steps down to the next enabled one.
  if (!byok && (job.model === "auto" || isModeChoice(job.model)) && config.disabledModels.includes(model.id)) {
    const alt = FALLBACK_MODELS.find((m) => !config.disabledModels.includes(m) && planAllowsModel(profile.plan, m, config.planModels ?? undefined) && (chat || limitsFor(profile.plan).agent));
    if (!alt) return void (await fail(job, "MODEL_UNAVAILABLE", "No AI model is available right now. Please try again soon."));
    model = getModel(alt);
  }
  console.log(JSON.stringify({ generationId: job.generationId, intent: route.intent, mode: route.mode, codaqMode: route.codaqMode, model: model.id, reason: route.reason, classifier: c.text }));

  // Attached images/videos: images go to models that read them; videos (and images for other
  // models) are watched by Nova 2 Lite and described. Billed with the routing call (BYOK: absorbed).
  let attached: { input: AttachmentInput; preamble: string } | null = null;
  if (job.attachments?.length) {
    await send(job.connectionId, { type: "status", generationId: job.generationId, stage: "routing", model: model.id, modelLabel: model.label, mode: route.mode });
    const input = await readAttachments(job.attachments, rate, { modelReadsImages: !byok && modelReadsImages(model) });
    attached = { input, preamble: attachmentPreamble(job.attachments, input) };
    const u = input.usage;
    if (u.rawMicro > 0) {
      if (byok) {
        // Absorbed (no Codaq credit charged): only the cost is recorded, with the task.
        routerCharge = routerCharge
          ? { ...routerCharge, rawCostMicro: routerCharge.rawCostMicro + u.rawMicro, rawCostNano: routerCharge.rawCostNano + u.rawMicro * 1000 }
          : ({ userChargeMicro: 0, rawCostMicro: u.rawMicro, rawCostNano: u.rawMicro * 1000, inputTokens: u.inputTokens, outputTokens: u.outputTokens } as ChargeBreakdown);
      } else {
        profile.balanceMicro -= await chargeForAttachments({ sub: job.sub, generationId: job.generationId, projectId: job.projectId, usage: u });
      }
      await addStats({ attachment_raw_micro: u.rawMicro, attachments: job.attachments.length }).catch(() => undefined);
    }
  }

  // Agent-mode intents (build/change/debug/test/deploy) use the tool-using agent: it works in a
  // real sandbox and the platform verifies the result before reporting done. Chat stays streaming.
  if (!chat) {
    await addStats({ router_micro: routerCharge?.userChargeMicro ?? 0 }).catch(() => undefined);
    const agentRun = runToolAgent(
      { sub: job.sub, ownerSub: job.ownerSub, connectionId: job.connectionId, generationId: job.generationId, projectId: job.projectId, prompt: job.prompt, plan: "", attached: attached ?? undefined, attachments: job.attachments, balanceMicro: job.monitoring ? Math.min(profile.balanceMicro, job.monitoring.budgetMicro) : profile.balanceMicro, hardDeadline: deadline, autonomy: job.autonomy ?? "ask", ...(job.monitoring ? { monitoring: job.monitoring } : {}), securityFix: job.securityFix, fix: job.fix, requestedModel: job.model, continuation: job.continuation, ...(job.draftId ? { draftId: job.draftId } : {}), ...(job.phase ? { phase: job.phase } : {}), ...(job.phasePlan ? { phasePlan: job.phasePlan } : {}), ...(job.specOnly ? { spec: true } : {}), ...(job.specTask ? { specTask: true } : {}), ...(job.board ? { board: true } : {}), ...(job.displayPrompt ? { displayPrompt: job.displayPrompt } : {}) },
      route,
      model,
      priorMessages,
      // The intent classification is part of the task: settled (charged and counted) with it.
      { disabledModels: config.disabledModels, planModels: config.planModels ?? undefined, rate, plan: profile.plan, codaqMode: byok ? null : route.codaqMode, byok: byok ?? undefined, router: routerCharge ? { chargeMicro: routerCharge.userChargeMicro, rawMicro: routerCharge.rawCostMicro } : undefined },
    );
    await agentRun;
    // Refused before it started, or crashed: the incident still gets an outcome.
    if (job.monitoring) await closeUnfinishedIncident(job.projectId, job.monitoring.incidentId).catch(() => undefined);
    return;
  }

  // 2) Size the call to what the user can afford, then reserve the worst case atomically.
  const systemPrompt = planning ? PLAN_SYSTEM_PROMPT : chat ? CHAT_SYSTEM_PROMPT : AGENT_SYSTEM_PROMPT;
  const context = chat ? projectContext(files, route.intent === "question" ? CHAT_CONTEXT_CHARS : 0) : projectContext(files);
  const status = await deploymentStatusBlock(job.ownerSub ?? job.sub, job.projectId, project, files);
  const rules = (project as { rules?: string } | null)?.rules?.trim();
  const userText = `${context}${status ? `\n\n${status}` : ""}${rules ? `\n\nProject rules from the owner (follow them):\n${rules.slice(0, 4000)}` : ""}\n\n---\nLatest message from the user:\n${job.prompt}${attached ? `\n\n${attached.preamble}` : ""}`;
  const historyText = history.map((t) => t.user + t.assistant).join("");
  const inputEstimate = Math.ceil((estimateTokens(systemPrompt) + estimateTokens(userText) + estimateTokens(historyText)) * 1.15) + 50;
  const routerMicro = routerCharge?.userChargeMicro ?? 0;
  const spendable = profile.balanceMicro - routerMicro;
  const outputCap = chat ? CHAT_MAX_OUTPUT_TOKENS : model.maxOutputTokens;
  const minOutput = chat ? 200 : MIN_OUTPUT_TOKENS;
  const maxOut = Math.min(outputCap, affordableOutputTokens(model, inputEstimate, spendable, rate));
  if (maxOut < minOutput) {
    return void (await fail(
      job,
      "INSUFFICIENT_BALANCE",
      `Not enough credit for ${model.label} on this project. Try a lighter model or upgrade your plan.`,
      profile.balanceMicro,
    ));
  }
  const reservedMicro = maxChargeForCall(model, inputEstimate, maxOut, rate) + routerMicro;

  try {
    await reserve({
      maxActive: limitsFor(profile.plan).parallelTasks,
      plan: profile.plan,
      sub: job.sub,
      amountMicro: Math.min(reservedMicro, profile.balanceMicro),
      minBalanceMicro: MIN_BALANCE_TO_GENERATE,
      generationId: job.generationId,
      projectId: job.projectId,
      modelId: model.id,
      rate,
    });
  } catch (e) {
    if (e instanceof InsufficientBalanceError) {
      return void (await fail(job, "INSUFFICIENT_BALANCE", "You're out of credits. Upgrade your plan to keep building.", e.balanceMicro));
    }
    if (e instanceof TooManyConcurrentError) {
      return void (await fail(job, "TOO_MANY_CONCURRENT", "Your plan's limit of tasks running at once is reached. Wait for one to finish (Scale runs up to 4 at once)."));
    }
    if (e instanceof AccountBlockedError) return void (await fail(job, "ACCOUNT_BLOCKED", "Your account is paused."));
    if (e instanceof SpendingCapError) return void (await fail(job, "SPENDING_CAP", e.message));
    if (e instanceof SpendPausedError) return void (await fail(job, e.code, e.userMessage));
    throw e;
  }
  const reserved = Math.min(reservedMicro, profile.balanceMicro);

  await send(job.connectionId, {
    type: "status",
    generationId: job.generationId,
    stage: "generating",
    model: model.id,
    modelLabel: model.label,
    mode: route.mode,
  });

  // 3) Stream with live metering and circuit breakers.
  const abort = new AbortController();
  let meter = new StreamMeter(model, inputEstimate, reserved - routerMicro, rate);
  let output = "";
  let pending = "";
  let lastFlush = Date.now();
  let lastCancelCheck = Date.now();
  let usage: { inputTokens: number; outputTokens: number } | null = null;
  let stopped: "balance" | "user" | "limit" | undefined;
  let clientGone = false;
  let streamError: unknown = null;

  const flush = async () => {
    if (!pending) return;
    const text = pending;
    pending = "";
    lastFlush = Date.now();
    const alive = await send(job.connectionId, {
      type: "delta",
      generationId: job.generationId,
      text,
      costMicro: meter.estimatedChargeMicro() + routerMicro,
    });
    // Nobody is watching right now: keep going. The answer is saved, and an editor that comes
    // back attaches to the task and sees it (lib/live.ts).
    if (!alive) clientGone = true;
  };

  try {
    const messages: Message[] = [...priorMessages, { role: "user", content: [{ text: userText }, ...(attached ? imageBlocks(attached.input) : [])] }];
    const open = async (m: ModelSpec, maxTokens: number) =>
      byok
        ? // Customer's own provider: one non-streamed call, replayed as a stream of one chunk.
          byokStream(await byokConverse(byok.provider, byok.apiKey, byok.model, { system: [{ text: systemPrompt }], messages, inferenceConfig: { maxTokens, temperature: 0.3 } }, abort.signal))
        : callStream(
        {
          modelId: m.bedrockModelId,
          system: [{ text: systemPrompt }],
          messages,
          inferenceConfig: { maxTokens, temperature: 0.3 },
        },
        { purpose: "chat", signal: abort.signal },
      );
    let res;
    // Model unavailable (no access / regional outage) before any tokens: on Auto, step down
    // through cheaper models. Only cheaper ones, so the reservation for the first model covers it.
    // Model unavailable before any tokens (picked or Auto): continue on a cheaper model and say so.
    const fallbacks = byok ? [] : FALLBACK_MODELS.filter((m) => !config.disabledModels.includes(m) && planAllowsModel(profile.plan, m, config.planModels ?? undefined)).map(getModel).filter(
      (f) => f.id !== model.id && f.pricing.input <= model.pricing.input && f.pricing.output <= model.pricing.output,
    );
    for (;;) {
      try {
        res = await open(model, Math.min(maxOut, model.maxOutputTokens));
        break;
      } catch (e) {
        const name = (e as { name?: string }).name ?? "";
        const next = fallbacks.shift();
        if (!UNAVAILABLE_ERRORS.includes(name) || !next) throw e;
        console.warn("model unavailable, falling back", { from: model.id, to: next.id, name });
        await send(job.connectionId, { type: "notice", generationId: job.generationId, message: `${model.label} is unavailable right now, so ${next.label} is answering instead.` });
        fellBack = true;
        model = next;
        meter = new StreamMeter(model, inputEstimate, reserved - routerMicro, rate);
        await send(job.connectionId, {
          type: "status",
          generationId: job.generationId,
          stage: "generating",
          model: model.id,
          modelLabel: model.label,
        });
      }
    }
    for await (const ev of res.stream ?? []) {
      if (ev.contentBlockDelta?.delta?.text) {
        const t = ev.contentBlockDelta.delta.text;
        output += t;
        pending += t;
        if (!meter.push(t)) {
          stopped = "balance";
          await flush();
          abort.abort();
          break;
        }
        if (Date.now() - lastFlush > FLUSH_MS) await flush();
        if (Date.now() - lastCancelCheck > CANCEL_CHECK_MS) {
          lastCancelCheck = Date.now();
          void recordMetered(job.sub, job.generationId, meter.estimatedChargeMicro() + routerMicro);
          if (await isCancelled(job.generationId, job.sub)) {
            stopped = "user";
            abort.abort();
            break;
          }
        }
      }
      if (ev.messageStop?.stopReason === "max_tokens") stopped ??= "limit";
      if (ev.messageStop?.stopReason === "content_filtered" && !output) await send(job.connectionId, { type: "notice", generationId: job.generationId, message: "The model declined this request. Try rephrasing it." });
      if (ev.metadata?.usage) {
        usage = { inputTokens: ev.metadata.usage.inputTokens ?? 0, outputTokens: ev.metadata.usage.outputTokens ?? 0 };
      }
    }
    await flush();
  } catch (e) {
    if (byok && e instanceof ByokError && ["NO_CREDIT", "INVALID_KEY", "PERMISSION_DENIED", "MODEL_NOT_FOUND", "MODEL_NOT_ALLOWED"].includes(e.code)) {
      await markKeyProblem(job.sub, byok.provider, e.code, e.message);
      await send(job.connectionId, { type: "byok_problem", generationId: job.generationId, provider: byok.provider, code: e.code, message: e.message });
    }
    if (!abort.signal.aborted) {
      streamError = e;
      console.error("bedrock stream failed", { model: model.bedrockModelId, outputChars: output.length, e });
    }
  }

  // 4) Settle. Prefer Bedrock's exact usage; if the stream was cut, bill the conservative estimate.
  const billedUsage = resolveBilledUsage({
    reported: usage,
    producedOutput: output.length > 0,
    failedBeforeOutput: Boolean(streamError) && output.length === 0,
    estimate: { inputTokens: inputEstimate, outputTokens: meter.estimatedOutputTokens() },
  });
  if (usage && billedUsage !== usage) {
    console.error("implausible usage from Bedrock; billing estimate instead", { model: model.id, usage, billedUsage });
  }
  const charge = computeCharge(billedUsage, model.pricing, rate);
  const result = await settle({
    sub: job.sub,
    generationId: job.generationId,
    reservedMicro: reserved,
    chargeMicro: charge.userChargeMicro + routerMicro,
    rawCostMicro: charge.rawCostMicro + (routerCharge?.rawCostMicro ?? 0),
    modelId: model.id,
    projectId: job.projectId,
    inputTokens: billedUsage.inputTokens,
    outputTokens: billedUsage.outputTokens,
    plan: profile.plan,
    reason: stopped,
  });

  if (streamError) {
    await addStats({ model_errors: 1, [`model_${model.id}_errors`]: 1 });
    await fail(job, "MODEL_ERROR", "The AI model had a problem. You were only charged for what was generated.", result.balanceMicro);
    return;
  }

  // 5) Apply complete file blocks as a new version (agent mode only). Chat replies never touch files.
  const parsed = chat
    ? { message: output.replace(/<\/?[a-z]+[^>]*>/gi, "").trim().slice(0, 8000), plan: [], files: {}, deletes: [] }
    : parseAgentOutput(output);
  const changed = Object.keys(parsed.files);
  let version: number | undefined;
  let security: SecurityReport | undefined;
  let checks: Checks | undefined;
  if (changed.length || parsed.deletes.length) {
    const next = { ...files };
    // A bad path in one block must not throw away the rest of the work: skip it and say so.
    const skipped: string[] = [];
    const safe = (p: string) => {
      try {
        return validatePath(p);
      } catch {
        skipped.push(p);
        return null;
      }
    };
    for (const p of parsed.deletes) {
      const sp = safe(p);
      if (sp) delete next[sp];
    }
    for (const [p, c] of Object.entries(parsed.files)) {
      const sp = safe(p);
      if (sp) next[sp] = c;
      else delete parsed.files[p];
    }
    // 6) Security gate: static scan of the changed files + supply-chain vetting.
    security = await securityReview(parsed.files, next);
    Object.assign(next, security.patched);
    // 7) Build check: the same builder the preview uses, so "passed" here means it will render.
    checks = { ...buildCheck(next), ...(skipped.length ? { skippedPaths: skipped } : {}) };
    version = await saveVersion(job.ownerSub ?? job.sub, project.projectId, next, { model: model.id });
    // A project started with small talk ("Hello") gets its real name from the first build.
    if (project.name === UNTITLED_PROJECT && fileCount === 0) {
      await renameProject(job.ownerSub ?? job.sub, project.projectId, projectNameFromPrompt(job.prompt));
    }
  }

  const iso = nowIso();
  await ddb.send(
    new PutCommand({
      TableName: env.tableName,
      Item: {
        ...keys.generation(job.projectId, iso, job.generationId),
        // Global, time-ordered listing per UTC day for the staff console (Agent monitoring).
        GSI2PK: sharded(`GEN#${iso.slice(0, 10)}`, job.generationId),
        GSI2SK: `${iso}#${job.generationId}`,
        type: "GENERATION",
        sub: job.sub,
        generationId: job.generationId,
        prompt: (job.displayPrompt ?? job.prompt).slice(0, 8000),
        message: parsed.message,
        files: changed,
        created: changed.filter((f) => !(f in files)),
        plan: parsed.plan,
        deletes: parsed.deletes,
        model: model.id,
        routeReason: route.reason,
        intent: planning ? "plan" : route.intent,
        mode: route.mode,
        inputTokens: billedUsage.inputTokens,
        outputTokens: billedUsage.outputTokens,
        chargedMicro: result.chargedMicro,
        rawCostMicro: charge.rawCostMicro + (routerCharge?.rawCostMicro ?? 0),
        markupX: multiplierOf(rate),
        stopped,
        version,
        security: security && { findings: security.findings, summary: security.summary },
        checks,
        claims: unverifiedClaims(parsed.message),
        latencyMs: Date.now() - startedAt,
        createdAt: iso,
        ttl: ttlIn(365 * 86400),
      },
    }),
  );

  await addStats({
    [`intent_${route.intent}`]: 1,
    [`mode_${route.mode}`]: 1,
    [`model_${model.id}_count`]: 1,
    [`model_${model.id}_latencyMs`]: Date.now() - startedAt,
    [`model_${model.id}_chargedMicro`]: result.chargedMicro,
    [`model_${model.id}_outputTokens`]: billedUsage.outputTokens,
    build_passed: checks?.build.status === "passed" ? 1 : 0,
    build_failed: checks?.build.status === "failed" ? 1 : 0,
    security_high: security?.summary.high ?? 0,
    unverified_claims: unverifiedClaims(parsed.message).length ? 1 : 0,
    fallbacks: fellBack ? 1 : 0,
    [`stopped_${stopped ?? "none"}`]: stopped ? 1 : 0,
  });

  // Always: other tabs, a returning editor and the live record all need the end of the task.
  await send(job.connectionId, {
    type: "done",
    generationId: job.generationId,
    chargedMicro: result.chargedMicro,
    balanceMicro: result.balanceMicro,
    files: changed,
    stopped,
    mode: route.mode,
    message: parsed.message,
    security: security && { findings: security.findings, summary: security.summary },
    checks,
    intent: planning ? "plan" : route.intent,
  });
}

/** Verified results shown to the user next to the agent's reply. Never written by the model. */
export interface Checks {
  build: { status: "passed" | "failed" | "not-applicable"; errors: string[]; warnings: number };
  skippedPaths?: string[];
}

/** Runs the preview builder on the saved project. Projects with no web entry (backend-only, other stacks) are not applicable. */
export function buildCheck(files: Record<string, string>): Checks {
  const { entry, autoMount } = findEntry(files);
  if (!entry && !autoMount) return { build: { status: "not-applicable", errors: [], warnings: 0 } };
  try {
    const out = buildApp(files, "preview");
    const errors = out.errors.slice(0, 10).map((e) => `${e.file}: ${e.message}`.slice(0, 400));
    return { build: { status: errors.length ? "failed" : "passed", errors, warnings: out.warnings.length } };
  } catch (e) {
    return { build: { status: "failed", errors: [`Build crashed: ${(e as Error).message}`.slice(0, 400)], warnings: 0 } };
  }
}

interface SecurityReport {
  findings: Finding[];
  summary: { high: number; medium: number; low: number };
  /** Automatic safe fixes (e.g. pinned dependency versions) to apply before saving. */
  patched: Record<string, string>;
}

async function securityReview(changedFiles: Record<string, string>, allFiles: Record<string, string>): Promise<SecurityReport> {
  const manifests = Object.fromEntries(
    Object.entries(allFiles).filter(([p]) => /(^|\/)(package\.json|requirements(-\w+)?\.txt)$/.test(p) && p in changedFiles),
  );
  const [codeFindings, deps] = await Promise.all([
    Promise.resolve(scanFiles(changedFiles)),
    vetDependencies(manifests).catch((e) => {
      console.warn("dependency vetting failed", e);
      return { findings: [], patched: {} };
    }),
  ]);
  const findings = [...deps.findings, ...codeFindings].slice(0, 50);
  return { findings, summary: summarizeFindings(findings), patched: deps.patched };
}

/** A finished BYOK answer in the shape of a Bedrock stream (text, stop reason, usage). */
function withFreeModel(planModels: PlanModels | null, id: ModelId): PlanModels {
  const base = planModels ?? defaultPlanModels();
  return { ...base, FREE: [...new Set([...(base.FREE ?? []), id])] };
}

function byokStream(r: ConverseCommandOutput): { stream: AsyncIterable<ConverseStreamOutput> } {
  const text = (r.output?.message?.content ?? []).map((b) => ("text" in b ? (b.text ?? "") : "")).join("");
  const events = [
    { contentBlockDelta: { contentBlockIndex: 0, delta: { text } } },
    { messageStop: { stopReason: r.stopReason } },
    { metadata: { usage: r.usage, metrics: { latencyMs: 0 } } },
  ] as unknown as ConverseStreamOutput[];
  return { stream: (async function* () { yield* events; })() };
}

/** Long tasks: records that this part started; false if another delivery already ran it. */
async function claimPart(taskId: string, part: number, generationId: string): Promise<boolean> {
  try {
    await ddb.send(
      new PutCommand({
        TableName: env.tableName,
        Item: { PK: `LONGTASK#${taskId}`, SK: `PART#${part}`, generationId, startedAt: new Date().toISOString(), ttl: Math.floor(Date.now() / 1000) + 7 * 86400 },
        ConditionExpression: "attribute_not_exists(PK)",
      }),
    );
    return true;
  } catch (e) {
    if ((e as { name?: string }).name === "ConditionalCheckFailedException") return false;
    throw e;
  }
}


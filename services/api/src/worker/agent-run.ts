/**
 * Tool-using agent run (build / change / debug / test / deploy intents).
 *
 * Reserves a credit budget, runs the agent loop with real tools in an isolated workspace, lets
 * the platform independently verify the result (build + real browser for web apps, security scan),
 * saves the changed files as a new project version, and settles billing from real token usage plus
 * any workspace container time. Everything that stops the task (budget, time, limit, loop, model
 * error) is reported, never hidden.
 */
import { screenTaskText } from "../lib/content-screen.js";
import { createHash } from "node:crypto";
import { BRAND_FILE, brandBlock, brandFile, deriveBrand, readBrand } from "../agent/brand.js";
import { customerSecurity } from "@codaq/core";
import { wantsNoFileChanges, wantsDocsOnly, isDocsPath } from "../agent/scope.js";
import { chargeUsage, refundUsage } from "../lib/ledger.js";
import { isContinueRequest, isPaidPlan, listSpecs, SPEC_ROOT, defaultPhases, initialSpec, logPhase, markPhaseDone, nextPhase, parsePhases, phaseStatus, PHASED_ANNOUNCE, PHASED_SPEC, type Phase, type RequestSize } from "@codaq/core";
import { addPhaseCost, costEstimate, getPhased, goalOf, MAX_PHASE_RETRIES, phasePlanBrief, phaseRunBrief, phaseTestLines, pausePhase, phaseDesignRequest, scopeDesignReview, phaseTestRequest, queuePhase, retryDelayMs, retryPhaseLater, setPhased, type PhaseJob } from "./phased.js";
import type { PhaseInfo } from "../lib/ws.js";
import { platformConfig, spendLimitReached } from "../lib/platform-config.js";
import { clipCharge, clipConfigured, clipSpec, generateClip, type CLIP_ASPECTS } from "../lib/video-clips.js";
import { imageBlocks, type Attachment, type AttachmentInput } from "../lib/attachments.js";
import { type ConverseCommandInput } from "@aws-sdk/client-bedrock-runtime";
import { InvokeCommand, LambdaClient } from "@aws-sdk/client-lambda";
import { GetObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { PutCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { isByokModelId, type ByokProvider, buildComplete, mayEmail, MODES, type CodaqMode,
  AGENT_DEADLINE_MS,
  limitsFor,
  planAllowsModel,
  type PlanModels,
  type PlanId,
  hardDeadline,
  WORKER_TIMEOUT_SECONDS,
  getModel,
  keys,
  MIN_BALANCE_TO_GENERATE,
  multiplierOf,
  usd,
  workspaceChargeMicro,
  unverifiedClaims,
  buildFailed,
  type Finding,
  type MarkupRate,
  type ModelSpec,
  type RouteDecision,
} from "@codaq/core";
import { buildApp } from "@codaq/core/preview";
import type { Message } from "@aws-sdk/client-bedrock-runtime";
import { ddb, nowIso, ttlIn } from "../lib/db.js";
import { capability, env } from "../lib/env.js";
import {
  AccountBlockedError,
  FreeTaskLimitError,
  freeFixBudgetMicro,
  addStats,
  getProfile,
  InsufficientBalanceError,
  recordMetered,
  reserve,
  settle,
  TooManyConcurrentError,
  SpendPausedError,
  SpendingCapError,
  capRemainingMicro,
} from "../lib/ledger.js";
import { getFiles, getProject, getVersionFiles, LIMITS, renameProject, saveVersion, VersionConflictError, type FileMap } from "../lib/projects.js";
import { isCancelled } from "../lib/cancel.js";
import { getDecisionRecord, getSecretOutcome, putSecretRequest, steerPoller, type BoardControl, type SecretOutcome } from "../lib/interaction.js";
import { BoardRecorder } from "../agent/board.js";
import { loadProjectEnv, projectEnvKeys } from "../lib/project-env.js";
import type { Decision } from "../agent/tools.js";
import type { PermissionRequest } from "../agent/permissions.js";
import { newId } from "../lib/db.js";
import { mergeTaskChanges } from "../lib/merge.js";
import { checkBackend } from "../agent/backend-check.js";
import { send } from "../lib/ws.js";
import { vetDependencies, weeklyDownloads } from "../agent/packages.js";
import type { BrowserReport, BrowserRequest } from "../agent/browser-check.js";
import { finishMonitoring } from "./monitoring-result.js";
import type { MonitoringJob } from "./generate.js";
import { plainToolNames, runAgentLoop, securityFixText, summaryText, type LoopEvent, type Verification } from "../agent/loop.js";
import { featureFailures, looksLikeSignIn, testFeatures, TESTER_MODEL, type FeatureTestReport } from "../agent/feature-test.js";
import { AUP_BLOCK_MESSAGE, formatUsd, launchHeadline, monitoringTestRequest, libraryNotes, rateForPlan, taskChanges, withoutLaunchClaims, type LaunchChecks } from "@codaq/core";
import { toolAgentSystemPrompt } from "../agent/tool-prompt.js";
import { gitCredential } from "../lib/git-auth.js";
import { recordActivity } from "../lib/activity.js";
import { ByokError, byokConverse } from "../lib/byok-providers.js";
import { clearKeyProblem, markKeyProblem } from "../lib/byok-store.js";
import { notify } from "../lib/notifications.js";
import { pushProjectToRepo } from "../lib/repo-link.js";
import { deploymentStatusBlock, launchStatus, withStatus } from "../agent/deployment-status.js";
import { matchTemplate } from "@codaq/kits";
import { gateView, repairBrief, isBlocking, type GateFinding, type GateReport } from "@codaq/core";
import { cachedInspector, securityGate } from "../security/gate.js";
import { saveSecurityReport } from "../lib/security-reports.js";
import { plainProblems } from "./plain-problems.js";
import { handoffText, lastResume, preloadFiles, resumeText, shouldContinue, type Continuation } from "./handoff.js";
import { startLive, targets as liveTargets } from "../lib/live.js";
import { sendTo } from "../lib/ws.js";
import { applyAutofix, clearSecrets, markRead, redact, registerSecret, syncBack, syncWorkspace, type ToolContext, type WebTools } from "../agent/tools.js";
import { SPEC_TASK_RULES, SPEC_TOOLS, specWriteBrief } from "../agent/spec.js";
import { projectMap } from "../agent/project-map.js";
import { deadLinks, unfinishedWork, unservedApiCalls } from "../agent/consistency.js";
import { maxSearchChargeMicro, packageInfo, readPage, SEARCH_MODEL, UNTRUSTED_NOTE, WEB_LIMITS, webSearch } from "../agent/web.js";
import { appDatabaseEnv, countAppDatabases, DB_HELPER_JS, DSQL_RULES, provisionAppDatabase, sandboxDbVars } from "../lib/app-db.js";
import { Workspace } from "../agent/sandbox.js";
import { emailLinks, sendEmail } from "../lib/email.js";
import { REVIEW_MODEL, reviewDesign, type DesignReview, REVIEW_PASS_SCORE } from "../agent/design-review.js";
import { detectVisualDefects, type VisualDefect } from "../agent/visual-defects.js";
import { healFailures, judgeHeal, MAX_HEAL_DETECTIONS, type HealSnapshot } from "../agent/visual-heal.js";
import { queryDocs } from "../agent/mcp-docs.js";
import { involvesAws, readAwsDoc, searchAwsDocs } from "../agent/aws-docs.js";
import { unfinishedFiles } from "../agent/write-checks.js";
import { BUSINESS_FIELDS, BUSINESS_FILE, businessDetailsBrief, businessFileContent, looksLikeBusinessSite, readBusinessFile } from "@codaq/core";
import { askBusinessDetails, type DetailsOutcome } from "../agent/business-ask.js";
import { detailsHeld, getDetails } from "../lib/interaction.js";
import { Checkpointer, draftDecision, filesSignature, isWebApp, s3Drafts, type Draft } from "../lib/drafts.js";
import { absorbUserEdits } from "../lib/merge.js";
import { createLogoKit, LOGO_MODEL, type LogoBrief } from "../agent/logo-kit.js";
import { IMAGE_EDITS, IMAGE_MODEL, IMAGE_QUALITIES, MAX_IMAGES_PER_TASK, editImage, generateImage, imageChargeMicro, imageGenerationConfigured, readOwnAsset, storeAsset, type AspectRatio, type ImageEdit, type ImageQuality } from "../lib/image-gen.js";
import { sharded } from "../lib/shards.js";
import { selfCheckPrompt, stillFailingNote } from "../agent/self-check.js";
import { compactTimeline, stepsFor } from "../agent/timeline-events.js";
import { applyStep, type PlanStep, type TimelineItem, type TimelineStep } from "@codaq/core";
import { converse as callModel } from "../llm/converse.js";

/** Cheaper models Auto steps down to if the routed model is unavailable. */
/**
 * Tried in order when the routed model is unavailable or throttled. Only models cheaper than the
 * routed one are used (so the reserved credit always covers them); Sonnet first, because it can
 * finish an Opus build at nearly the same quality.
 */
const FALLBACK_MODELS = ["claude-sonnet-4-6", "claude-haiku-4-5", "nova-pro", "gpt-oss-120b", "llama-4-maverick"] as const;

const lambda = new LambdaClient({});

/**
 * Credit reserved up front per complexity (unused credit is refunded). Sized so a quality build is
 * never cut short by a premature budget stop: standard runs on Sonnet, heavy on Opus.
 */
/**
 * Credit one part of a task may use. A heavy build that ran out at $10 restarted in a fresh part
 * every ~6 minutes and spent much of each part re-reading the project; at $25 a part usually runs until its time limit instead. The customer's balance,
 * spending limit and the task's total cap (longTaskMaxUsd) still apply.
 */
/** Build Board: browser-test screenshots kept per task. */
const MAX_TEST_SHOTS = 12;
const BUDGET_MICRO = { light: usd(0.75), standard: usd(3), heavy: usd(25) } as const;

export interface AgentJob {
  sub: string;
  /** "Keep fixing" a draft (safeDrafts): start from its files. */
  draftId?: string;
  /** "Fix with AI" on a preview error: scoped to that error, not the app's other problems. */
  fix?: boolean;
  /** Project owner when a workspace collaborator runs the task. */
  ownerSub?: string;
  connectionId: string;
  generationId: string;
  projectId: string;
  prompt: string;
  plan: string;
  balanceMicro: number;
  /** Absolute time (ms) after which nothing the model asks for may run (see @codaq/core limits). */
  hardDeadline?: number;
  /** "ask": sensitive steps wait for the user's OK. "auto": autonomous, approved without asking. */
  autonomy?: "ask" | "auto";
  /** "Fix with Codaq" on blocking security findings: the whole task is free to the customer. */
  securityFix?: boolean;
  /** Attached images/videos, already read (lib/attachments.ts); their cost is in config.router. */
  attached?: { input: AttachmentInput; preamble: string };
  attachments?: Attachment[];
  /** What the customer picked ("auto", a mode, a model): a long task's next part keeps it. */
  requestedModel?: string;
  /** Long tasks: this run continues a task that ran out of time (worker/handoff.ts). */
  continuation?: Continuation;
  /** Spec mode: write a spec under .codaq/specs/ only (agent/spec.ts). */
  spec?: boolean;
  /** Running a spec's task(s) ("Run task 2…" or "Run all remaining tasks…"). */
  specTask?: boolean;
  /** The editor draws the Build Board (and the stage has capability buildBoard). */
  board?: boolean;
  /** What the chat shows when `prompt` carries more for the model ("Build this plan." + the plan). */
  displayPrompt?: string;
  /** Phased build: build phase `run` of SPEC.md (worker/phased.ts). */
  phase?: PhaseJob;
  /** Phased build: write or change the phase plan (SPEC.md only). */
  phasePlan?: RequestSize;
  /** Monitoring Agent incident this task fixes (jobs/monitoring.ts). */
  monitoring?: MonitoringJob;
}

/** Same-provider models a phase may continue on when its model's quota is used up (in order). */
const PHASE_QUOTA_FALLBACKS = ["claude-sonnet-4-6", "claude-opus-4-6"] as const;
/** Least credit a long task's next part may start with (less can't finish a model turn). */
const MIN_CREDIT_FOR_PART = 1_000_000;
/** Retries of a phase that stopped unfinished (time, budget, model errors) before it pauses. */
const MAX_UNFINISHED_PHASE_RETRIES = 2;

const WEB_LANGS = /\.(jsx|tsx)$/;
/** Credit check-in step for Ask-first tasks. */
const CHECK_IN_MICRO = 3_000_000;
const MAX_VIDEOS_PER_TASK = 3;
/** Background removals, object swaps and upscales per task. */
const MAX_EDITS_PER_TASK = 8;

/** Headroom kept for one video render (Lambda minutes + voice), before markup. */
const VIDEO_BUDGET_MICRO = 150_000;
/** The workspace accepts 50 variables per call; the managed database uses four. */
const USER_ENV_LIMIT = 40;
/** Same failure in two runs: numbers (pixel sizes, counts) may differ slightly. */
const normFailure = (f: string) => f.replace(/\d+/g, "#").toLowerCase();

/** Lines added or changed across the project (new lines that weren't in the file before). */
export function changedLines(before: Record<string, string>, after: Record<string, string>): number {
  let n = 0;
  for (const [p, c] of Object.entries(after)) {
    const old = before[p];
    if (old === c) continue;
    const had = new Set((old ?? "").split("\n").map((l) => l.trim()));
    for (const l of c.split("\n")) if (l.trim() && !had.has(l.trim())) n++;
  }
  return n;
}
/** A change this small (a text, a colour, a link) is judged on doing what was asked, not on a design review. */
export const DESIGN_REVIEW_MIN_CHANGED_LINES = 25;
/** Tools after which the task's files may have changed (a checkpoint is due). */
const FILE_CHANGING_TOOLS = new Set(["write_file", "edit_file", "delete_file", "rename_file", "add_module", "use_template", "provision_database"]);
// Phased build: the visitor test signs in on every try, so it gets more time and turns, and the
// build stops early enough to leave that time, so the tester can reach a verdict.
const PHASE_TEST_RESERVE_MS = 420_000;
/** Deep builds (capability deepBuild) get half as many steps again. The credit budget still applies. */
const DEEP_STEP_FACTOR = 1.5;
const PHASE_TESTER_MS = 240_000;
/** The app's files without SPEC.md (Codaq writes it after the tests), for "were these the files tested?". */
const appFilesKey = (files: FileMap) =>
  createHash("sha1")
    .update(JSON.stringify(Object.keys(files).filter((f) => f !== PHASED_SPEC).sort().map((f) => [f, files[f]])))
    .digest("hex");
const LAUNCH_TEST_REQUEST = "Check this app is ready for real users: use every main feature end to end the way a real visitor would (sign up or sign in if it has accounts, the main tasks, forms, saving and seeing data again).";
const hasWebEntry = (files: FileMap) => Boolean(buildApp(files, "preview").entry);
const workspaceLanguage = (files: FileMap): "node" | "python" | "go" =>
  Object.keys(files).some((p) => p.endsWith("go.mod")) ? "go" : Object.keys(files).some((p) => p.endsWith("requirements.txt") || p.endsWith(".py")) ? "python" : "node";

/** Invokes the browser-check Lambda (headless Chromium). Failures degrade to a skipped check. */
async function browserCheck(req: BrowserRequest): Promise<BrowserReport> {
  const res = await lambda.send(new InvokeCommand({ FunctionName: env.required("BROWSER_CHECK_FUNCTION"), Payload: Buffer.from(JSON.stringify(req)) }));
  if (res.FunctionError) throw new Error(`browser check: ${Buffer.from(res.Payload ?? []).toString().slice(0, 300)}`);
  return JSON.parse(Buffer.from(res.Payload ?? []).toString()) as BrowserReport;
}

export async function runToolAgent(
  job: AgentJob,
  route: RouteDecision,
  model: ModelSpec,
  history: Message[],
  config: {
    disabledModels: string[];
    planModels?: PlanModels;
    rate: MarkupRate;
    plan: PlanId;
    codaqMode?: CodaqMode | null;
    /** The customer's own provider key (decrypted in memory for this task only). Zero Codaq AI charges. */
    byok?: { provider: ByokProvider; apiKey: string; model: string };
    router?: { chargeMicro: number; rawMicro: number };
  },
): Promise<void> {
  const rate = config.rate;
  // Defence in depth: the worker already refuses agent work on plans without the agent.
  if (!limitsFor(config.plan).agent) {
    await send(job.connectionId, { type: "error", generationId: job.generationId, code: "AGENT_NOT_IN_PLAN", message: "Building apps uses the Codaq agent, which isn't included in your plan." });
    return;
  }
  const router = config.router ?? { chargeMicro: 0, rawMicro: 0 };
  // A Stop pressed while a long task hands off names the part that just ended: it stops this one too.
  const stopRequested = async () => (await isCancelled(job.generationId, job.sub)) || (job.continuation?.from ? await isCancelled(job.continuation.from, job.sub) : false);
  const startedAt = Date.now();
  // Without a Lambda deadline (local runs), assume a full worker timeout from now.
  const hard = job.hardDeadline ?? hardDeadline(startedAt, WORKER_TIMEOUT_SECONDS * 1000);
  const complexity = route.complexity;
  // A free security-fix task holds no credit: Codaq pays for it (bounded by the free-fix budget).
  const freeTask = Boolean(job.securityFix);
  // Never more than the customer's own monthly spending limit leaves (enforced again in reserve).
  const capLeft = freeTask ? Number.POSITIVE_INFINITY : await capRemainingMicro(job.sub).catch(() => Number.POSITIVE_INFINITY);
  // A Monitoring Agent fix is priced at a multiple of the normal rate, so the per-task budget would
  // buy only a fraction of the usual work; its limit is what's left of the app's daily budget
  // (job.balanceMicro is already capped at that), and never more than the largest task budget.
  const reservedMicro = freeTask ? 0 : Math.min(job.balanceMicro, job.monitoring ? BUDGET_MICRO.heavy : BUDGET_MICRO[complexity], capLeft);
  if (!freeTask && capLeft < MIN_BALANCE_TO_GENERATE) {
    await send(job.connectionId, { type: "error", generationId: job.generationId, code: "SPENDING_CAP", message: "You've reached the monthly spending limit you set. Raise it in Settings → Usage to keep building, or wait until it resets on the 1st." });
    return;
  }
  if (!freeTask && reservedMicro < MIN_BALANCE_TO_GENERATE) {
    await send(job.connectionId, { type: "error", generationId: job.generationId, code: "INSUFFICIENT_BALANCE", message: "You're out of credits. Upgrade your plan to keep building.", balanceMicro: job.balanceMicro });
    return;
  }

  try {
    await reserve({ sub: job.sub, plan: config.plan, maxActive: limitsFor(config.plan).parallelTasks, amountMicro: reservedMicro, minBalanceMicro: freeTask ? 0 : MIN_BALANCE_TO_GENERATE, free: freeTask, generationId: job.generationId, projectId: job.projectId, modelId: model.id, rate });
  } catch (e) {
    if (e instanceof FreeTaskLimitError) return void (await send(job.connectionId, { type: "error", generationId: job.generationId, code: "LOOP_DETECTED", message: `${e.message} Ask Codaq to make the fix as a normal request, or contact support.` }));
    if (e instanceof InsufficientBalanceError) return void (await send(job.connectionId, { type: "error", generationId: job.generationId, code: "INSUFFICIENT_BALANCE", message: "You're out of credits.", balanceMicro: e.balanceMicro }));
    if (e instanceof TooManyConcurrentError) return void (await send(job.connectionId, { type: "error", generationId: job.generationId, code: "TOO_MANY_CONCURRENT", message: "Another generation is still running. Wait for it to finish." }));
    if (e instanceof AccountBlockedError) return void (await send(job.connectionId, { type: "error", generationId: job.generationId, code: "ACCOUNT_BLOCKED", message: "Your account is paused." }));
    if (e instanceof SpendingCapError) return void (await send(job.connectionId, { type: "error", generationId: job.generationId, code: "SPENDING_CAP", message: e.message }));
    if (e instanceof SpendPausedError) {
      // Phased build: a capacity or daily-quota pause waits and retries the same phase (never from zero).
      if (job.phase && (e.code === "CAPACITY" || e.code === "PAUSED" || e.code === "DAILY_CEILING")) {
        const spec = (await import("../lib/projects.js").then((m) => m.getFiles(job.ownerSub ?? job.sub, job.projectId)).catch(() => ({}) as FileMap))[PHASED_SPEC];
        if (await retryPhaseLater(job, e.userMessage.replace(/\.\s*$/, ""), spec)) return;
        await pausePhase(job.projectId, job.phase.run);
      }
      return void (await send(job.connectionId, { type: "error", generationId: job.generationId, code: e.code, message: e.userMessage }));
    }
    throw e;
  }

  // Tell the editor a build has started (so it shows the agent view) before any slow work.
  await send(job.connectionId, { type: "status", generationId: job.generationId, stage: "generating", model: model.id, modelLabel: model.label, mode: "agent" });

  // Storage belongs to the project owner (a collaborator runs tasks on the owner's project).
  const owner = job.ownerSub ?? job.sub;
  const project = await getProject(owner, job.projectId);
  const files: FileMap = { ...(await import("../lib/projects.js").then((m) => m.getFiles(owner, job.projectId))) };
  const startFiles = { ...files };
  // The version this task's work is based on. Live edits (capability liveEdits) move it forward
  // when the user saves while the agent works; the final save is guarded by it.
  let baseVersion = project.version;
  // "Keep fixing" a draft, or the next part of a long task whose work was held as a draft: start
  // from the draft's files replayed onto the current version (the current files stay the base).
  const fromDraftId = capability("safeDrafts") || job.phase ? (job.draftId ?? job.continuation?.draftId) : undefined;
  const fromDraft: Draft | null = fromDraftId ? await s3Drafts.get(owner, job.projectId, fromDraftId).catch(() => null) : null;
  const draftPaths: string[] = [];
  if (fromDraft) {
    const draftBase = fromDraft.baseVersion === project.version ? startFiles : await getVersionFiles(owner, job.projectId, fromDraft.baseVersion).catch(() => startFiles);
    const merged = mergeTaskChanges(draftBase, fromDraft.files, startFiles);
    for (const p of new Set([...Object.keys(files), ...Object.keys(merged.files)])) {
      if (files[p] === merged.files[p]) continue;
      draftPaths.push(p);
      if (merged.files[p] === undefined) delete files[p];
      else files[p] = merged.files[p]!;
    }
  }

  const testThrottleModel = env.stage === "lab" ? ((await getProfile(job.sub).catch(() => null)) as { testThrottleModel?: string } | null)?.testThrottleModel : undefined;
  // Models for the loop: the routed model, then cheaper enabled fallbacks (Auto resilience).
  const cheaper = (m: ModelSpec) => m.pricing.output <= model.pricing.output;
  const planOk = (m: string) => planAllowsModel(config.plan, m, config.planModels);
  // If the chosen model (picked or Auto) is unavailable, the task carries on with a cheaper one
  // and the customer is told which.
  const byok = config.byok;
  let byokOk = false;
  let byokReported = false;
  // BYOK never falls back to Codaq's paid models.
  // A fallback never drops a real build below the chosen model's class: a heavy build that hit
  // throttling on Sonnet and carried on with Haiku produced sloppy results. Light tasks may still step down to a fast model.
  const TIER_RANK = { router: 0, fast: 1, balanced: 2, frontier: 3 } as const;
  const sameClass = (m: ModelSpec) => route.complexity === "light" || TIER_RANK[m.tier] >= Math.min(TIER_RANK[model.tier], TIER_RANK.balanced);
  const models = byok ? [model] : [model, ...FALLBACK_MODELS.filter((m: string) => !config.disabledModels.includes(m) && m !== model.id && planOk(m)).map(getModel).filter(cheaper).filter(sameClass)];
  // Phased build: a phase must not stall on one model's daily quota. As a last resort it continues on another Claude model of
  // the same class or better; the phase's reserved credit still bounds what it can spend.
  if (job.phase && !byok && model.provider === "Anthropic") {
    for (const id of PHASE_QUOTA_FALLBACKS) {
      // Not limited to the plan's model picker: the customer didn't pick it, Codaq switches only
      // when the chosen model's quota is used up (Opus is Team-only, so Scale phases would stall).
      if (id === model.id || models.some((m) => m.id === id) || config.disabledModels.includes(id)) continue;
      const m = getModel(id);
      if (TIER_RANK[m.tier] >= TIER_RANK[model.tier]) models.push(m);
    }
  }
  const boost = limitsFor(config.plan).boost;

  // Lazily start one workspace container; stopped in the finally below.
  // Managed database (capability "appDatabases"): existing variables are loaded up front so the
  // workspace can use the database even when this task doesn't call provision_database.
  clearSecrets();
  let dbEnv: Record<string, string> | null = capability("appDatabases") ? await appDatabaseEnv(owner, job.projectId).catch(() => null) : null;
  if (dbEnv?.CODAQ_DB_SECRET) registerSecret(dbEnv.CODAQ_DB_SECRET);

  // Keys and tokens the owner saved for this project (Codaq Cloud → Keys & tokens, or earlier
  // request_secret answers): available to every command in the workspace and masked in all output.
  // Codaq's own CODAQ_* connection variables are handled above.
  const secretEnv: Record<string, string> = {};
  try {
    const saved = Object.entries(await loadProjectEnv(owner, job.projectId)).filter(([k, v]) => !k.startsWith("CODAQ_") && v);
    for (const [k, v] of saved.slice(0, USER_ENV_LIMIT)) {
      secretEnv[k] = v;
      registerSecret(v);
    }
  } catch (e) {
    console.warn("could not load project keys", (e as Error).name);
  }

  let workspace: Workspace | null = null as Workspace | null;
  let workspaceStartedAt = 0;
  const getWorkspace = async () => {
    if (!workspace) {
      workspaceStartedAt = Date.now();
      workspace = await Workspace.start({ language: workspaceLanguage(files), tag: `${job.sub}/${job.projectId}`, generationId: job.generationId });
      // Managed database variables live only in the daemon's memory (never in files or commands).
      if (dbEnv) await workspace.setEnv(await sandboxDbVars(dbEnv, job.projectId)).catch((e) => console.warn("could not set workspace env", e));
      if (Object.keys(secretEnv).length) await workspace.setEnv(secretEnv).catch((e) => console.warn("could not set workspace secrets", (e as Error).name));
      // Recorded on the reservation so the failure handler can stop it if this worker is killed.
      await ddb
        .send(new UpdateCommand({ TableName: env.tableName, Key: keys.reservation(job.sub, job.generationId), UpdateExpression: "SET workspaceTaskArn = :t", ConditionExpression: "attribute_exists(PK)", ExpressionAttributeValues: { ":t": workspace.taskArn } }))
        .catch((e) => console.warn("could not record workspace on reservation", e));
    }
    return workspace;
  };

  // Paid media (generated images): metered like design reviews and added to the bill at settle.
  const media = { chargeMicro: 0, rawMicro: 0, images: 0, edits: 0, designs: [] as { url: string; name: string; format: string; width: number; height: number }[] };
  const logos = { count: 0, calls: 0, inputTokens: 0, outputTokens: 0, rawMicro: 0, chargeMicro: 0 };
  let lastModelCharge = 0; // latest cumulative model charge reported by the loop (onCharge)
  // Media made after the last model call must still be billed if the worker dies: meter it now.
  const meterNow = () => void recordMetered(job.sub, job.generationId, Math.min(reservedMicro, spentSoFar()));
  const spentSoFar = () =>
    lastModelCharge + router.chargeMicro + review.chargeMicro + media.chargeMicro + (workspaceStartedAt ? workspaceChargeMicro((Date.now() - workspaceStartedAt) / 1000, rate).chargeMicro : 0);
  // The platform's own checks (visual check, visitor test, design review) are part of the task's
  // bill, so they only run while the task's reserved credit still covers one more of them.
  const CHECK_HEADROOM_MICRO = 300_000;
  const checksAffordable = () => freeTask || byok !== undefined || spentSoFar() + CHECK_HEADROOM_MICRO <= reservedMicro;
  const imageTools =
    !byok && capability("imageGeneration") && imageGenerationConfigured()
      ? {
          imagesLeft: () => MAX_IMAGES_PER_TASK - media.images,
          imagePrices: Object.fromEntries(Object.entries(IMAGE_QUALITIES).map(([q, v]) => [q, formatUsd(imageChargeMicro(rate, v.rawMicro).chargeMicro)])) as Record<ImageQuality, string>,
          generateImage: async (req: { prompt: string; negativePrompt?: string; aspectRatio: string; quality?: ImageQuality }) => {
            const raw = IMAGE_QUALITIES[req.quality ?? "standard"].rawMicro;
            // Never let an image push the task past its reserved credit.
            if (spentSoFar() + imageChargeMicro(rate, raw).chargeMicro > reservedMicro) throw new Error("Not enough task budget left for another image.");
            const ok = await screenTaskText(`${req.prompt}\n${req.negativePrompt ?? ""}`, { sub: job.sub, projectId: job.projectId, source: "image_prompt" });
            if (!ok.allowed) throw new Error("This image can't be made: it goes against Codaq's acceptable use policy. Make a different image.");
            media.images++; // counted on attempt: a refused prompt still used an attempt
            const img = await generateImage({ ...req, aspectRatio: req.aspectRatio as AspectRatio, projectId: job.projectId, rate });
            media.chargeMicro += img.chargeMicro;
            media.rawMicro += img.rawMicro;
            meterNow();
            return { url: img.url };
          },
          editImage: async (req: { action: ImageEdit; image: string; search?: string; prompt?: string }) => {
            if (media.edits >= MAX_EDITS_PER_TASK) throw new Error(`Image edit limit for this task reached (${MAX_EDITS_PER_TASK}).`);
            if (spentSoFar() + imageChargeMicro(rate, IMAGE_EDITS[req.action].rawMicro).chargeMicro > reservedMicro) throw new Error("Not enough task budget left for another image edit.");
            if (req.prompt) {
              const ok = await screenTaskText(req.prompt, { sub: job.sub, projectId: job.projectId, source: "image_prompt" });
              if (!ok.allowed) throw new Error("This edit can't be made: it goes against Codaq's acceptable use policy.");
            }
            const bytes = await readOwnAsset(req.image);
            media.edits++;
            const out = await editImage({ action: req.action, image: bytes, search: req.search, prompt: req.prompt, projectId: job.projectId, rate });
            media.chargeMicro += out.chargeMicro;
            media.rawMicro += out.rawMicro;
            meterNow();
            return { url: out.url };
          },
          // Rendering a design is free (our browser check); only the images in it are billed.
          storeDesign: async (req: { png: string; name: string; format: string; width: number; height: number }) => {
            const url = await storeAsset(job.projectId, Buffer.from(req.png, "base64"), "png", "image/png");
            // The same name again is a revised version: the reply shows the latest one.
            media.designs = [...media.designs.filter((d) => d.name !== req.name), { url, name: req.name, format: req.format, width: req.width, height: req.height }];
            return { url };
          },
        }
      : undefined;

  const dbTools = capability("appDatabases")
    ? {
        provisionDatabase: async () => {
          // A project's database belongs to (and counts against) the project owner.
          const ownerProfile = await getProfile(owner);
          const r = await provisionAppDatabase({
            sub: owner,
            projectId: job.projectId,
            plan: ownerProfile?.plan ?? "FREE",
            countForOwner: () => countAppDatabases(owner),
            deadline: Math.min(hard - 60_000, Date.now() + 120_000),
          });
          registerSecret(r.vars.CODAQ_DB_SECRET!);
          if (r.created) await recordActivity({ sub: job.sub, kind: "database_created", projectId: job.projectId, projectName: project.name });
          dbEnv = r.vars;
          if (workspace) await workspace.setEnv(await sandboxDbVars(r.vars, job.projectId));
          return { created: r.created, host: r.host, envVars: Object.keys(r.vars), rules: DSQL_RULES, helper: DB_HELPER_JS };
        },
      }
    : {};
  const logoTools =
    !byok && capability("logoKit") && planOk(LOGO_MODEL)
      ? {
          createLogo: async (brief: LogoBrief) => {
            if (logos.count >= 3) throw new Error("Logo limit for this task reached (3). Refine the existing one in code.");
            if (spentSoFar() + 300_000 > reservedMicro) throw new Error("Not enough task budget left to design a logo.");
            logos.count++;
            const kit = await createLogoKit(brief, {
              rate,
              render: async (app) => (await browserCheck({ files: { "src/App.jsx": app }, viewport: { width: 1100, height: 760 }, screenshot: true, waitMs: 800 })).screenshot,
            });
            media.chargeMicro += kit.usage.chargeMicro;
            media.rawMicro += kit.usage.rawMicro;
            logos.rawMicro += kit.usage.rawMicro;
            logos.chargeMicro += kit.usage.chargeMicro;
            logos.inputTokens += kit.usage.inputTokens;
            logos.outputTokens += kit.usage.outputTokens;
            logos.calls += kit.usage.calls;
            return kit;
          },
        }
      : {};
  // Web search, page reading and package lookups (capability "webTools", agent/web.ts). Reading
  // pages and registries is free; searches are billed like images (Codaq pays Bedrock for them,
  // so not on a task paid with the user's own key, and not in Codaq-paid security rounds).
  const webUse = { searches: 0, reads: 0, inputTokens: 0, outputTokens: 0, rawMicro: 0, chargeMicro: 0 };
  const pageCache = new Map<string, { title: string; text: string; status: number; url: string }>();
  const countRead = (key: string) => {
    if (pageCache.has(key)) return;
    if (webUse.reads >= WEB_LIMITS.fetches) throw new Error(`Page read limit for this task reached (${WEB_LIMITS.fetches}). Work with what you've read.`);
    webUse.reads++;
  };
  const webTools: WebTools | undefined = capability("webTools")
    ? {
        ...(!freeTask && !byok
          ? {
              search: async (query: string) => {
                if (webUse.searches >= WEB_LIMITS.searches) throw new Error(`Web search limit for this task reached (${WEB_LIMITS.searches}). Read the sources you already have with fetch_url.`);
                if (spentSoFar() + maxSearchChargeMicro(rate) > reservedMicro) throw new Error("Not enough task budget left for a web search.");
                webUse.searches++;
                const r = await webSearch(query, { rate, signal: AbortSignal.timeout(Math.max(5_000, Math.min(45_000, hard - Date.now() - 30_000))) });
                media.chargeMicro += r.usage.chargeMicro;
                media.rawMicro += r.usage.rawMicro;
                webUse.chargeMicro += r.usage.chargeMicro;
                webUse.rawMicro += r.usage.rawMicro;
                webUse.inputTokens += r.usage.inputTokens;
                webUse.outputTokens += r.usage.outputTokens;
                meterNow();
                return { answer: r.answer, sources: r.sources };
              },
            }
          : {}),
        fetch: async (url: string, offset: number) => {
          countRead(url);
          const page = await readPage(url, offset, pageCache);
          return { ...page, note: UNTRUSTED_NOTE };
        },
        packageInfo: async (name: string, ecosystem: "npm" | "pypi", version?: string) => {
          countRead(`pkg:${ecosystem}:${name}:${version ?? ""}`);
          pageCache.set(`pkg:${ecosystem}:${name}:${version ?? ""}`, { title: "", text: "", status: 200, url: "" });
          return { ...(await packageInfo(name, ecosystem, version)), note: UNTRUSTED_NOTE };
        },
      }
    : undefined;
  // A project linked to a repository the owner connected by signing in: the agent can push.
  const link = (project as { importedFrom?: { host?: string; repo?: string; ref?: string } }).importedFrom;
  const repoTools =
    link?.repo && (link.host === "github" || link.host === "gitlab") && (await gitCredential(owner, link.host).catch(() => undefined))?.kind === "oauth"
      ? {
          linkedRepo: { host: link.host, repo: link.repo, ref: link.ref ?? "main" },
          pushToRepo: (req: { title: string; description: string; files: FileMap }) => pushProjectToRepo({ ownerSub: owner, projectId: job.projectId, title: req.title, description: req.description, files: req.files }),
        }
      : {};
  // Attached images the user wants shown in the app go to the permanent assets CDN on request.
  const attachedImages = (job.attachments ?? []).filter((a) => a.kind === "image");
  const attachTools =
    attachedImages.length && imageGenerationConfigured()
      ? {
          attachmentNames: attachedImages.map((a) => a.name),
          useAttachment: async (name: string) => {
            const a = attachedImages.find((x) => x.name === name) ?? attachedImages.find((x) => x.name.toLowerCase() === name.toLowerCase());
            if (!a) throw new Error(`No attached image is called "${name}".`);
            const obj = await new S3Client({}).send(new GetObjectCommand({ Bucket: env.bucketName, Key: a.key }));
            const ext = a.contentType === "image/png" ? "png" : a.contentType === "image/webp" ? "webp" : a.contentType === "image/gif" ? "gif" : "jpg";
            return { url: await storeAsset(job.projectId, Buffer.from(await obj.Body!.transformToByteArray()), ext, a.contentType) };
          },
        }
      : {};
  // Narrated motion videos (media/video-render.ts), billed at real cost × the plan's markup.
  const videos = { count: 0 };
  const videoTools =
    !byok && process.env.VIDEO_RENDER_FUNCTION
      ? {
          createVideo: async (req: Parameters<NonNullable<import("../agent/tools.js").MediaTools["createVideo"]>>[0]) => {
            if (videos.count >= MAX_VIDEOS_PER_TASK) throw new Error(`Video limit for this task reached (${MAX_VIDEOS_PER_TASK}).`);
            if (spentSoFar() + VIDEO_BUDGET_MICRO > reservedMicro) throw new Error("Not enough task budget left to render a video.");
            videos.count++;
            await stream(`+ Rendering video: ${req.title}\n`);
            const res = await lambda.send(new InvokeCommand({ FunctionName: process.env.VIDEO_RENDER_FUNCTION!, Payload: Buffer.from(JSON.stringify({ ...req, projectId: job.projectId })) }));
            if (res.FunctionError) throw new Error("The video renderer failed. Try a simpler page.");
            const out = JSON.parse(Buffer.from(res.Payload ?? []).toString()) as { ok: boolean; error?: string; rawMicro?: number; url?: string; posterUrl?: string; durationSec?: number; width?: number; height?: number; segments?: { start: number; end: number; text: string }[]; pageErrors?: string[] };
            if (!out.ok || !out.url) throw new Error(out.error ?? "The video couldn't be rendered.");
            const raw = out.rawMicro ?? 0;
            media.rawMicro += raw;
            media.chargeMicro += Math.ceil((raw * rate.numerator) / rate.denominator);
            return { url: out.url, posterUrl: out.posterUrl!, durationSec: out.durationSec!, width: out.width!, height: out.height!, segments: out.segments ?? [], pageErrors: out.pageErrors ?? [] };
          },
        }
      : {};
  // Realistic clips (Luma Ray2): Console policy, real cost × markup, Ask-first asks before each one.
  const clipCfg = await platformConfig().catch(() => null);
  const clipPolicy = clipCfg?.videoClips;
  // Clips never sell below the plan's own rate (Pay as you go 4×) or the margin floor.
  const clipMarkupX = clipCfg ? Math.max(clipCfg.videoClips.markupX, multiplierOf(rateForPlan(clipCfg, config.plan))) : 3;
  const clips = { count: 0 };
  const clipTools =
    !byok && clipConfigured() && clipPolicy?.enabled && clipPolicy.maxPerTask > 0 && (!clipPolicy.paidPlansOnly || isPaidPlan(config.plan))
      ? {
          clipPolicy: { left: clipPolicy.maxPerTask, allowHd: clipPolicy.allowHd, priceNote: "" },
          generateVideoClip: async (req: { prompt: string; duration: "5s" | "9s"; resolution: "540p" | "720p"; aspectRatio: string; loop?: boolean; startFrom?: string }) => {
            if (clips.count >= clipPolicy.maxPerTask) throw new Error(`Clip limit for this task reached (${clipPolicy.maxPerTask}).`);
            // Standard by default: 5 s at 540p, unless the customer asked for HD or a longer clip.
            Object.assign(req, clipSpec(job.prompt, req, clipPolicy.allowHd));
            const price = clipCharge(req.duration, req.resolution, clipMarkupX);
            // Clips are paid as their own line from the balance (they cost more than a task's budget).
            // Autonomous mode only makes one when the user asked for video in this request.
            if (autonomous && !/\b(video|clip|footage|reel|b-?roll|animation|animate|commercial|ad)\b/i.test(job.prompt)) throw new Error("The user didn't ask for a video in this request, so don't generate a paid clip.");
            const balance = (await getProfile(job.sub))?.balanceMicro ?? 0;
            // The task's reservation is already out of balanceMicro, so compare directly.
            if (balance < price.chargeMicro) throw new Error(`This clip costs ${formatUsd(price.chargeMicro)} and the balance doesn't cover it. Tell the user, and offer a create_video motion video instead (a few cents).`);
            const decision = await approve({ key: `clip:${clips.count}`, kind: "paid-media", title: `Generate a ${req.duration.replace("s", "-second")} AI video clip (${req.resolution}) for ${formatUsd(price.chargeMicro)}`, detail: req.prompt.slice(0, 300) });
            if (decision !== "approved") throw new Error("The user didn't approve the clip. Don't generate it; offer a create_video motion video instead.");
            clips.count++;
            const startImage = req.startFrom ? attachedImages.find((a) => a.name === req.startFrom) : undefined;
            if (req.startFrom && !startImage) throw new Error(`No attached image is called "${req.startFrom}".`);
            let start: { bytes: Uint8Array; mediaType: "image/jpeg" | "image/png" } | undefined;
            if (startImage) {
              if (startImage.contentType !== "image/jpeg" && startImage.contentType !== "image/png") throw new Error("The starting image must be a JPEG or PNG.");
              const obj = await new S3Client({}).send(new GetObjectCommand({ Bucket: env.bucketName, Key: startImage.key }));
              start = { bytes: await obj.Body!.transformToByteArray(), mediaType: startImage.contentType };
            }
            const chargeKey = `clip:${job.generationId}:${clips.count}`;
            const paid = await chargeUsage({ sub: job.sub, kind: "VIDEO_CLIP", chargeMicro: price.chargeMicro, rawMicro: price.rawMicro, idempotencyKey: chargeKey, enforce: true, details: { generationId: job.generationId, projectId: job.projectId, duration: req.duration, resolution: req.resolution } });
            if (paid.shortfall > 0) {
              if (paid.charged > 0) await refundUsage(job.sub, paid.charged, chargeKey, "video clip not affordable");
              throw new Error(`This clip costs ${formatUsd(price.chargeMicro)} and the balance doesn't cover it.`);
            }
            try {
              await stream(`+ Generating a ${req.duration} video clip (takes 1-5 minutes)\n`);
              const r = await generateClip({ ...req, aspectRatio: req.aspectRatio as (typeof CLIP_ASPECTS)[number], startImage: start, projectId: job.projectId, deadline: Math.min(hard - 120_000, Date.now() + 9 * 60_000) });
              await addStats({ video_clips: 1, video_clip_raw_micro: price.rawMicro }).catch(() => undefined);
              return { url: r.url, seconds: r.seconds, resolution: req.resolution, chargedMicro: price.chargeMicro };
            } catch (e) {
              // Nothing to show for it: the customer gets the money back.
              await refundUsage(job.sub, paid.charged, chargeKey, (e as Error).message.slice(0, 120)).catch((err) => console.error("clip refund failed", { generationId: job.generationId, err }));
              throw e;
            }
          },
        }
      : {};
  const extraTools = { ...attachTools, ...videoTools, ...clipTools };
  const mediaTools = freeTask
    ? { ...dbTools }
    : imageTools || capability("logoKit") || capability("appDatabases") || "pushToRepo" in repoTools || Object.keys(extraTools).length
      ? { ...(imageTools ?? {}), ...logoTools, ...dbTools, ...repoTools, ...extraTools }
      : undefined;

  // ── Talking to the user mid-task: live steering, permissions, questions ─────────────────────
  const autonomous = job.autonomy === "auto";
  const permissions: { kind: string; title: string; decision: Decision; auto: boolean }[] = [];
  // One poller is shared by steering and ask_user, so each message is consumed exactly once.
  const pollSteer = steerPoller(job.sub, job.generationId);
  const pendingMessages: { id: string; text: string }[] = [];
  // The Build Board (set up below once the timeline exists); null = the classic timeline.
  let board: BoardRecorder | null = null;
  let paused = false;
  let pauses = 0;
  /** Build Board controls ride on the steering queue; they act here, chat messages go to the agent. */
  // Everything the customer sends mid-task is screened like the first prompt.
  const screened = async (text: string, source: string): Promise<string | null> => {
    if (freeTask) return text;
    const r = await screenTaskText(text, { sub: job.sub, projectId: job.projectId, source }).catch(() => ({ allowed: true as const, text }));
    if (r.allowed) return r.text;
    await stream(`! Codaq didn't pass on that message: it looks like it could be used to harm other people.\n`);
    await send(job.connectionId, { type: "notice", generationId: job.generationId, message: AUP_BLOCK_MESSAGE });
    return null;
  };
  const takeMessages = async (msgs: { id: string; text: string; control?: BoardControl }[]) => {
    for (const m of msgs) {
      if (!m.control) {
        const text = await screened(m.text, "steer");
        if (text !== null) pendingMessages.push({ id: m.id, text });
        else await send(job.connectionId, { type: "steer_ack", generationId: job.generationId, ids: [m.id] });
        continue;
      }
      if (m.control.op === "plan" && (await screened(m.control.steps.map((x: { title: string }) => x.title).join("\n"), "plan_edit")) === null) {
        await send(job.connectionId, { type: "steer_ack", generationId: job.generationId, ids: [m.id] });
        continue;
      }
      await applyControl(m.control).catch((e) => console.warn("board control failed", { op: m.control?.op, error: (e as Error).message }));
      await send(job.connectionId, { type: "steer_ack", generationId: job.generationId, ids: [m.id] });
    }
  };
  const applyControl = async (c: BoardControl) => {
    if (!board) return;
    if (c.op === "pause" && !paused) {
      paused = true;
      await board.paused(true, ++pauses);
    } else if (c.op === "resume" && paused) {
      paused = false;
      await board.paused(false, pauses);
    } else if (c.op === "plan") {
      const plan = await board.updatePlan(c.steps, "user");
      pendingMessages.push({ id: newId(), text: `The user edited the plan on the board. This is the plan now (ids in brackets):\n${plan}\nFollow it: keep their order and wording, don't re-add steps they removed, and carry on from the first step that isn't done. Acknowledge in one line.` });
    } else if (c.op === "revert") {
      if (!c.checkpointId.startsWith(`step-${job.generationId}-`)) return;
      const cp = await s3Drafts.get(owner, job.projectId, c.checkpointId);
      if (!cp) return board.note("That checkpoint isn't available any more.");
      for (const k of Object.keys(ctx.files)) delete ctx.files[k];
      Object.assign(ctx.files, cp.files);
      ctx.changed.clear();
      ctx.deleted.clear();
      for (const [k, v] of Object.entries(ctx.files)) if (startFiles[k] !== v) ctx.changed.add(k);
      for (const k of Object.keys(startFiles)) if (!(k in ctx.files)) ctx.deleted.add(k);
      ctx.read.clear();
      const step = board.plan.find((s) => c.checkpointId.endsWith(`-${s.id}`));
      await board.note(`Reverted the code to the checkpoint${step ? ` after "${step.title}"` : ""}`, "Files are back to how they were at that checkpoint. Database data isn't rolled back.");
      pendingMessages.push({ id: newId(), text: `The user reverted the project to the checkpoint${step ? ` taken after step [${step.id}] "${step.title}"` : ""}. Every file is now exactly as it was then; your later changes are gone. Read files again before editing. Update the plan (later steps back to pending) with update_plan, then continue from there. The app's database was NOT rolled back: if later steps changed its tables or data, take that into account.` });
    } else if (c.op === "reject_edit") {
      const before = board.beforeEdit(c.eventId);
      if (!before) return board.note("That change can't be rejected any more.");
      for (const b of before) {
        if (b.content === undefined) delete ctx.files[b.path];
        else ctx.files[b.path] = b.content;
        ctx.read.delete(b.path);
        if (b.content === startFiles[b.path]) ctx.changed.delete(b.path);
        else if (b.content === undefined) ctx.changed.delete(b.path);
        else ctx.changed.add(b.path);
        if (b.content !== undefined) ctx.deleted.delete(b.path);
        else if (b.path in startFiles) ctx.deleted.add(b.path);
      }
      await board.editRejected(c.eventId);
      const label = board.get(c.eventId)?.title ?? "a change";
      pendingMessages.push({ id: newId(), text: `The user rejected one of your changes (${label.replace(/^Rejected by you: /, "")}): ${before.map((b) => b.path).join(", ")} ${before.length === 1 ? "is" : "are"} back to how ${before.length === 1 ? "it was" : "they were"} before that edit. Don't make that change again. If the rest of your work depended on it, adjust; if you're unsure what they want instead, ask with ask_user.` });
    }
  };
  /** Waits while the user has the build paused (Stop still works; the task's time limit still applies). */
  const waitWhilePaused = async () => {
    while (paused) {
      if (await stopRequested()) return;
      if (hard - Date.now() < 3 * 60_000) {
        paused = false;
        await board?.paused(false, pauses);
        pendingMessages.push({ id: newId(), text: "The build was paused until close to its time limit. Wrap up now: finish the step you're on, run its check, and summarize what's done and what's left." });
        return;
      }
      await sleep(1_500);
      await takeMessages(await pollSteer().catch(() => []));
    }
  };
  // Credit check-in (Ask first): a long task pauses each time it crosses another CHECK_IN_MICRO of
  // credit and asks whether to keep going or wrap up, instead of quietly spending to the budget.
  // A later part of a long task continues the check-ins from what the earlier parts spent.
  const priorCharged = job.continuation?.prior?.chargedMicro ?? 0;
  let nextCheckIn = CHECK_IN_MICRO * (Math.floor(priorCharged / CHECK_IN_MICRO) + 1) - priorCharged;
  // Live edits (capability liveEdits): the user may keep editing while the agent works. At each
  // safe checkpoint (before a model turn, never during a tool call) their saved edits are taken
  // into the task's files, and the agent is told what changed under it.
  const userEdits = { taken: new Set<string>(), conflicts: new Set<string>() };
  const syncUserEdits = async () => {
    if (!capability("liveEdits") || readOnly) return;
    const latest = await getProject(owner, job.projectId).catch(() => null);
    if (!latest || latest.version <= baseVersion) return;
    const theirs = await getFiles(owner, job.projectId);
    const r = absorbUserEdits(startFiles, ctx.files, theirs);
    baseVersion = latest.version;
    for (const k of Object.keys(startFiles)) if (!(k in r.base)) delete startFiles[k];
    Object.assign(startFiles, r.base);
    for (const k of Object.keys(ctx.files)) if (!(k in r.ours)) delete ctx.files[k];
    Object.assign(ctx.files, r.ours);
    const touched = [...r.taken, ...r.conflicts];
    if (!touched.length) return;
    for (const p of touched) {
      ctx.read.delete(p); // its contents changed: read it again before editing
      if (!(p in ctx.files)) ctx.changed.delete(p);
    }
    r.taken.forEach((p) => userEdits.taken.add(p));
    r.conflicts.forEach((p) => userEdits.conflicts.add(p));
    const lines = [
      r.taken.length ? `The user edited ${r.taken.join(", ")} while you were working. Their version is now in the project; read those files again before changing them.` : "",
      r.conflicts.length
        ? `The user also edited ${r.conflicts.join(", ")}, which you had changed. Their version won and is now in the project. Read each again and re-apply only your changes that are still needed, on top of theirs. Your previous version, for reference:\n${r.conflicts.map((p) => `--- ${p} (yours)\n${(r.setAside[p] ?? "(deleted)").slice(0, 4000)}`).join("\n")}`
        : "",
    ].filter(Boolean);
    pendingMessages.push({ id: newId(), text: lines.join("\n\n") });
    await stream(`+ Took in your edits to ${touched.join(", ")}\n`);
  };
  const pollMessages = async () => {
    await syncUserEdits().catch((e) => console.warn("live edit sync failed", (e as Error).name));
    await takeMessages(await pollSteer());
    await waitWhilePaused();
    const spent = lastModelCharge + review.chargeMicro + media.chargeMicro;
    if (!autonomous && !freeTask && spent >= nextCheckIn && reservedMicro > nextCheckIn) {
      while (nextCheckIn <= spent) nextCheckIn += CHECK_IN_MICRO;
      const a = await ask({ question: `This task has used ${formatUsd(spent)} of credit so far. Keep going?`, options: ["Keep going", "Wrap up now"] });
      if (a && /wrap|stop|finish|enough/i.test(a)) pendingMessages.push({ id: newId(), text: "Wrap up now: finish the step you're on, run the checks, and summarize what's done and what's left. Don't start anything new." });
    }
    return pendingMessages.splice(0);
  };
  /** How long the agent may wait for the user: up to 3 minutes, never into the finishing reserve. */
  const waitMs = () => Math.max(0, Math.min(120_000, hard - Date.now() - 60_000));
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

  const approve = async (req: PermissionRequest): Promise<Decision> => {
    const requestId = newId();
    if (autonomous) {
      permissions.push({ kind: req.kind, title: req.title, decision: "approved", auto: true });
      await board?.approvalAsked({ requestId, kind: req.kind, title: req.title, detail: req.detail }, true).catch(() => undefined);
      await stream(`+ Auto-approved (autonomous mode): ${req.title}\n`);
      return "approved";
    }
    let until = Date.now() + waitMs();
    const delivered = await send(job.connectionId, { type: "permission_request", generationId: job.generationId, requestId, kind: req.kind, title: req.title, detail: req.detail, expiresAt: new Date(until).toISOString() });
    await board?.approvalAsked({ requestId, kind: req.kind, title: req.title, detail: req.detail, expiresAt: new Date(until).toISOString() }).catch(() => undefined);
    // Nobody is watching right now: wait briefly (an editor that comes back sees the request),
    // then skip the step and carry on rather than stall the task.
    if (!delivered) until = Math.min(until, Date.now() + 20_000);
    await stream(`? Waiting for your permission: ${req.title}\n`);
    let decision: Decision = "timeout";
    let note: string | undefined;
    while (Date.now() < until) {
      const d = await getDecisionRecord(job.sub, job.generationId, requestId).catch(() => null);
      if (d) {
        decision = d.decision;
        note = d.note;
        break;
      }
      if (await stopRequested()) break;
      await sleep(1_500);
    }
    permissions.push({ kind: req.kind, title: req.title, decision, auto: false });
    await send(job.connectionId, { type: "permission_resolved", generationId: job.generationId, requestId, decision });
    await board?.approvalResolved(requestId, decision, note).catch(() => undefined);
    // "Modify": not this way, but the user said how. The agent hears it before its next step.
    if (note && (await screened(note, "modify_note")) === null) note = undefined;
    if (note) ctx.reask?.add(req.key);
    if (note) pendingMessages.push({ id: newId(), text: `About "${req.title}": the user didn't approve it as asked and wants this instead: ${note}\nDo it their way (ask with request_permission again if their way still needs approval).` });
    await stream(`${decision === "approved" ? "+ Allowed" : "! Not allowed"}: ${req.title}\n`);
    return decision;
  };

  const ask = async (q: { question: string; options: string[] }): Promise<string | null> => {
    if (autonomous) {
      await stream(`+ Decided without asking (autonomous mode): ${q.question}\n`);
      return null;
    }
    const requestId = newId();
    let until = Date.now() + waitMs();
    const delivered = await send(job.connectionId, { type: "question", generationId: job.generationId, requestId, question: q.question, options: q.options, expiresAt: new Date(until).toISOString() });
    if (!delivered) until = Math.min(until, Date.now() + 20_000);
    await stream(`? Question for you: ${q.question}\n`);
    let answer: { id: string; text: string } | undefined;
    while (Date.now() < until && !answer) {
      await takeMessages(await pollSteer().catch(() => []));
      answer = pendingMessages.shift();
      if (!answer) {
        if (await stopRequested()) break;
        await sleep(1_500);
      }
    }
    await send(job.connectionId, { type: "question_resolved", generationId: job.generationId, requestId, answered: Boolean(answer) });
    if (answer) await send(job.connectionId, { type: "steer_ack", generationId: job.generationId, ids: [answer.id] });
    return answer?.text ?? null;
  };

  /**
   * request_secret: the editor shows a secure box and the WS handler stores the value in the
   * owner's encrypted project env. Here we only learn saved/skipped, then read the value back
   * into the workspace env (redacted from all tool output). It never enters messages or logs.
   */
  const exposeSecret = async (name: string) => {
    const value = (await loadProjectEnv(owner, job.projectId))[name];
    if (!value) return;
    registerSecret(value);
    secretEnv[name] = value;
    if (workspace) await workspace.setEnv({ [name]: value });
  };
  const requestSecret = async (req: { name: string; description: string; link?: string }): Promise<{ saved: boolean; alreadySet?: boolean }> => {
    if ((await projectEnvKeys(job.projectId)).includes(req.name)) {
      await exposeSecret(req.name).catch((e) => console.warn("could not load existing variable", { name: req.name, error: (e as Error).name }));
      return { saved: true, alreadySet: true };
    }
    if (autonomous) {
      await stream(`! Skipped asking for ${req.name} (autonomous mode). Add it under Environment variables.\n`);
      return { saved: false };
    }
    const requestId = newId();
    let until = Date.now() + waitMs();
    await putSecretRequest(job.generationId, requestId, { sub: job.sub, ownerSub: owner, projectId: job.projectId, name: req.name });
    const delivered = await send(job.connectionId, { type: "secret_request", generationId: job.generationId, requestId, name: req.name, description: req.description, link: req.link, expiresAt: new Date(until).toISOString() });
    if (!delivered) until = Math.min(until, Date.now() + 20_000);
    await stream(`? Waiting for a key: ${req.name}\n`);
    let outcome: SecretOutcome | null = null;
    while (Date.now() < until) {
      outcome = await getSecretOutcome(job.sub, job.generationId, requestId).catch(() => null);
      if (outcome) break;
      if (await stopRequested()) break;
      await sleep(1_500);
    }
    let saved = outcome === "saved";
    if (saved) {
      await exposeSecret(req.name).catch((e) => {
        console.warn("could not set the new variable in the workspace", { name: req.name, error: (e as Error).name });
        saved = false;
      });
    }
    await send(job.connectionId, { type: "secret_resolved", generationId: job.generationId, requestId, name: req.name, saved });
    await stream(`${saved ? "+ Saved" : "! Not provided"}: ${req.name}\n`);
    return { saved };
  };

  // "Don't change the app's files": project files are read-only for this task (agent/scope.ts).
  const readOnly = !freeTask && !job.securityFix && !job.monitoring && wantsNoFileChanges(job.prompt);
  // Phased build: the planner writes SPEC.md only (like Spec mode: no app checks); a phase run
  // builds one phase from SPEC.md and is tested before the next one may start.
  const phasePlanning = Boolean(job.phasePlan) && !freeTask && !readOnly;
  const phases: Phase[] = job.phase ? parsePhases(files[PHASED_SPEC]) : [];
  const phase: Phase | null = job.phase ? (phases.find((p) => p.n === job.phase!.run) ?? null) : null;
  // Spec mode: only the spec's Markdown changes, so the app's checks, design review and brand kit don't apply.
  const specMode = (Boolean(job.spec) || phasePlanning) && !freeTask;
  // Deep build (capability deepBuild): paid plans, on real building work only.
  const deep = capability("deepBuild") && isPaidPlan(config.plan) && !freeTask && (Boolean(phase) || phasePlanning || route.intent === "build" || (route.intent === "change" && route.complexity !== "light"));
  const moreSteps = (s: { maxModelCalls?: number; maxToolCalls?: number }) =>
    deep && s.maxModelCalls ? { maxModelCalls: Math.round(s.maxModelCalls * DEEP_STEP_FACTOR), maxToolCalls: Math.round(s.maxToolCalls! * DEEP_STEP_FACTOR) } : s;
  if (phase && job.phase) {
    // The mode is the user's (set when they start a phase or switch it); a retry or next part
    // must not overwrite it (e.g. undo "pause after this phase").
    await setPhased(job.projectId, { status: "running", current: phase.n, total: phases.length }).catch(() => undefined);
    await send(job.connectionId, { type: "notice", generationId: job.generationId, message: phaseStatus(phases, phase.n) });
  }
  if (phasePlanning && !files[PHASED_SPEC]) await send(job.connectionId, { type: "notice", generationId: job.generationId, message: PHASED_ANNOUNCE });
  // "Add a section to the README. Don't change the app's code": notes and docs only, no app checks.
  // "Is it ready to go live?" / "publish it": run the full checks, visitor feature test included, on
  // the current app even with no edits, so the go-live checklist reflects the latest version.
  const launchCheck = route.intent === "deploy" && hasWebEntry(startFiles);
  const docsOnly = !freeTask && !specMode && !job.securityFix && wantsDocsOnly(job.prompt);
  const ctx: ToolContext = {
    readOnly,
    media: mediaTools,
    files,
    workspace: getWorkspace,
    browser: browserCheck,
    changed: new Set(),
    deleted: new Set(),
    read: new Set(),
    evidence: { seq: 0, lastChange: -1, lastExec: -1, lastBrowserOk: -1, commands: [], servers: [], http: [] },
    log: () => undefined,
    timeLeftMs: () => hard - Date.now(),
    startFiles,
    approve: (req) => approve(req),
    reask: new Set(),
    popularity: weeklyDownloads,
    ask: (q) => ask(q),
    requestSecret,
    web: webTools,
    ...(specMode ? { allowTools: SPEC_TOOLS, writeScope: phasePlanning ? PHASED_SPEC : SPEC_ROOT } : {}),
    ...(docsOnly ? { writeAllowed: { test: isDocsPath, label: "notes and docs (Markdown, text, docs/, .gitignore)" } } : {}),
  };
  for (const p of draftPaths) (p in ctx.files ? ctx.changed : ctx.deleted).add(p);
  // Checkpoints (capability safeDrafts): the task's work so far, saved as it goes. The live preview
  // reads it, and a task that crashes or times out leaves it behind as a recoverable draft.
  const taskId = job.continuation?.taskId ?? job.generationId;
  const checkpointId = `cp-${job.generationId}`;
  const checkpoints = capability("safeDrafts") || capability("livePreview")
    ? new Checkpointer(
        async (seq) => {
          const iso = nowIso();
          await s3Drafts.put(owner, {
            draftId: checkpointId, projectId: job.projectId, generationId: job.generationId, kind: "checkpoint", baseVersion, failures: [],
            changed: [...ctx.changed, ...ctx.deleted], prompt: job.prompt.slice(0, 500), sub: job.sub, createdAt: iso, updatedAt: iso, seq, files: ctx.files,
          });
          // Live preview: only a checkpoint that builds is shown; an intermediate broken one isn't.
          if (capability("livePreview") && isWebApp(ctx.files) && buildApp(ctx.files, "preview").errors.length === 0) {
            await send(job.connectionId, { type: "preview_ready", generationId: job.generationId, draftId: checkpointId, seq });
          }
        },
        () => filesSignature(ctx.files, [...ctx.changed, ...ctx.deleted]),
        capability("livePreview") ? 8_000 : 20_000,
      )
    : null;
  // Platform checks on every write (placeholders refused, build after each write, per-file ceiling).
  if (capability("strictWrites")) ctx.strict = { attempts: new Map(), failingFiles: new Set() };
  // Component docs over MCP: only staff-allowlisted servers, only with the capability on.
  if (capability("componentDocs")) {
    const servers = (clipCfg?.docsServers ?? []).filter(Boolean);
    if (servers.length) ctx.docs = { servers: servers.map((d) => ({ id: d.id, label: d.label })), query: (id, library, q) => queryDocs(servers.find((d) => d.id === id)!, library, q) };
  }
  // AWS docs: only for apps that use the user's own AWS, so other users never hear about AWS.
  if (capability("awsDocs") && involvesAws(files, job.prompt)) ctx.awsDocs = { search: (q) => searchAwsDocs(q), read: (url, start) => readAwsDoc(url, start) };

  // The editor only ever sees a clean activity feed, never the model's raw text, code blocks or
  // tool JSON. The plan block is forwarded once so the checklist renders; everything else is a
  // short, human one-liner. The authoritative result (files, summary, checks) arrives in \`done\`.
  let planStreamed = false;
  /** The plan's steps, for the feature tester. */
  let planSteps: string[] = [];
  /** Every activity line, kept for the task's Details view after it ends. */
  const activityLog: string[] = [];
  const stream = (text: string) => {
    for (const l of text.split("\n")) if (l.trim() && !l.startsWith("<") && activityLog.length < 300) activityLog.push(l.trim().slice(0, 200));
    return send(job.connectionId, { type: "delta", generationId: job.generationId, text, costMicro: 0 });
  };
  const toolLabel: Record<string, string> = {
    list_files: "Looking at the project", read_file: "Reading", read_files: "Reading files", search_files: "Searching the code", write_file: "Writing", edit_file: "Editing", delete_file: "Deleting",
    run_command: "Running", start_server: "Starting the server", http_request: "Testing an endpoint", server_logs: "Reading server logs",
    check_build: "Checking the build", check_in_browser: "Opening it in a browser", prepare_deployment: "Checking deployment readiness", git_status: "Reviewing changes",
    find_images: "Choosing images", generate_image: "Creating an image", edit_image: "Editing an image", create_graphic: "Designing your graphic", create_logo: "Designing your logo", rename_file: "Renaming", look_at_page: "Looking at the page", ask_user: "Asking you", request_permission: "Asking for permission", provision_database: "Setting up your database", request_secret: "Asking for a key", add_module: "Adding a tested module", use_template: "Starting from a tested template",
    web_search: "Searching the web", fetch_url: "Reading a web page", package_info: "Looking up a package", aws_docs: "Checking the AWS docs",
  };
  // The customer's timeline (shared by web and mobile): sent live and saved with the task.
  const timeline: TimelineItem[] = [];
  let stepSeq = 0;
  const nextStepId = () => `s${++stepSeq}`;
  const pushSteps = async (steps: TimelineStep[]) => {
    for (const step of steps) {
      const folded = applyStep(timeline, step);
      timeline.splice(0, timeline.length, ...folded);
      await send(job.connectionId, { type: "step", generationId: job.generationId, step });
    }
  };
  if (job.board && capability("buildBoard") && !freeTask && !specMode) {
    const b = new BoardRecorder({ runId: taskId, send: (step) => pushSteps([step]), files: () => ctx.files, part: job.continuation?.part });
    board = b;
    ctx.board = { updatePlan: (steps) => b.updatePlan(steps, "agent") };
    // Browser test screenshots for the board's cards: a few per task (each is a CDN upload).
    let shots = 0;
    ctx.testShot = async (png) => (++shots > MAX_TEST_SHOTS ? null : storeAsset(job.projectId, Buffer.from(png, "base64"), "png", "image/png"));
    // A later part of a long task carries on with the same plan.
    if (job.continuation?.boardPlan?.length) {
      const plan = await b.restorePlan(job.continuation.boardPlan).catch(() => "");
      if (plan) pendingMessages.push({ id: newId(), text: `The plan on the user's board (ids in brackets), as the previous part left it:\n${plan}\nCarry on from the first step that isn't done; keep it current with update_plan. Don't write a new <plan>.` });
    }
    // A step marked done: save a checkpoint the user can revert to (code; the database isn't snapshotted).
    b.onStepDone = async (step) => {
      const draftId = `step-${job.generationId}-${step.id}`;
      const iso = nowIso();
      await s3Drafts.put(owner, { draftId, projectId: job.projectId, generationId: job.generationId, kind: "step", baseVersion, failures: [], changed: [...ctx.changed, ...ctx.deleted], prompt: step.title.slice(0, 500), sub: job.sub, createdAt: iso, updatedAt: iso, seq: 0, files: { ...ctx.files } });
      await b.checkpoint(step, draftId, Object.keys(ctx.files).length);
    };
    // The same check failed 3 times in one step: stop and ask instead of trying forever.
    b.onStuck = async ({ step, title, problems }) => {
      const where = step ? ` while working on "${step.title}"` : "";
      const error = problems[0]?.split("\n")[0]?.slice(0, 200);
      if (autonomous) {
        pendingMessages.push({ id: newId(), text: `"${title}" failed 3 times${where}${error ? ` (${error})` : ""}. Stop repeating the same fix. Try one clearly different approach; if that fails too, mark the step failed with update_plan, say why, and move on.` });
        return;
      }
      const answer = await ask({ question: `"${title}" failed 3 times${where}${error ? `: ${error}` : ""}. What should I do?`, options: ["Try a different approach", "Skip this step", "Stop here"] });
      const text = !answer
        ? `"${title}" failed 3 times${where} and the user didn't answer. Mark the step failed with update_plan, explain the problem in one line, and continue with the next step.`
        : /^stop/i.test(answer)
          ? `The user said: stop here. Don't start anything new: leave the project working, update the plan, and finish with your <summary> (what works, what fails and why).`
          : /^skip/i.test(answer)
            ? `The user said: skip this step. Mark it skipped with update_plan and continue with the next one.`
            : `The user said: ${answer}. Step back, read the error again, and try a clearly different approach to "${title}" (not another variation of the same fix).`;
      pendingMessages.push({ id: newId(), text });
    };
  }
  const onEvent = async (e: LoopEvent) => {
    if (board) await board.onLoopEvent(e).catch((err) => console.warn("board event not sent", (err as Error).message));
    else await pushSteps(stepsFor(e, nextStepId)).catch((err) => console.warn("timeline step not sent", (err as Error).message));
    if (e.kind === "text" && e.text && !planStreamed) {
      const plan = e.text.match(/<plan>[\s\S]*?<\/plan>/)?.[0];
      if (plan) {
        planStreamed = true;
        if (board) await board.planFromText(plan).catch(() => undefined);
        planSteps = plan
          .replace(/<\/?plan>/g, "")
          .split("\n")
          .map((l) => l.replace(/^\s*(\d+[.)]|[-*•])\s*/, "").trim())
          .filter((l) => l.length > 3)
          .slice(0, 12);
        await stream(`${plan}\n`); // only the plan tag block; no prose, no code
      }
    } else if (e.kind === "tool_end") {
      // A file changed: checkpoint (throttled) so the work survives a crash and the preview can follow.
      if (checkpoints && e.ok && e.tool && FILE_CHANGING_TOOLS.has(e.tool)) await checkpoints.maybe();
      // One line per step, so a task that dies mid-way can be traced in CloudWatch.
      console.log(JSON.stringify({ step: e.tool, ok: e.ok, generationId: job.generationId }));
      // ASCII markers only (the preview/mono font lacks ✓); the editor renders icons from these.
      await stream(`${e.ok ? "+" : "!"} ${activityLine(e.tool ?? "", e.summary, toolLabel)}\n`);
    } else if (e.kind === "verify") {
      await stream(`${e.text}…\n`);
    } else if (e.kind === "repair") {
      await stream(`${e.text}\n`);
    } else if (e.kind === "security") {
      await stream(`! ${e.text}\n`);
    } else if (e.kind === "steer" && e.text) {
      await send(job.connectionId, { type: "steer_ack", generationId: job.generationId, ids: e.text.split(",") });
      await stream("+ Applying your new message\n");
    } else if (e.kind === "model" && e.text) {
      await stream("Switching model…\n");
    }
  };

  // Design review (vision model on real screenshots): cost tracked separately and added at settle.
  const review = { chargeMicro: 0, rawMicro: 0, inputTokens: 0, outputTokens: 0, runs: 0, last: null as DesignReview | null };
  // Feature tests (a separate small tester using the app): their cost is added to the review's,
  // which every total already includes; these counters are for the report and stats.
  const qa = { runs: 0, inputTokens: 0, outputTokens: 0, chargeMicro: 0, rawMicro: 0, last: null as FeatureTestReport | null, filesKey: "", round: 0, verifyRounds: 0 };
  // Visual self-healing (capability visualHeal): detect rendering defects on screenshots, give the
  // agent one heal round, and keep it only if re-verification shows it helped (else revert).
  const heal = {
    detections: 0,
    inputTokens: 0,
    outputTokens: 0,
    chargeMicro: 0,
    rawMicro: 0,
    done: false,
    pending: null as null | { files: FileMap; changed: Set<string>; deleted: Set<string>; before: HealSnapshot & { usedDetector: boolean }; desktopPng: string; items: string[] },
    outcome: null as null | { verdict: "accept" | "revert"; reason: string; items: string[] },
  };
  // Only new UIs and visual changes get a design review; small edits and backend tasks don't.
  // The design reviewer is a Claude model: only on plans that include it.
  // Codaq Fast skips the screenshot review (speed and cost); Pro and Max keep it.
  const modeSpec = config.codaqMode ? MODES[config.codaqMode] : null;
  // BYOK tasks use no Codaq AI at all, so no Codaq-model design review either.
  // A fix/debug request is about problems the app already has, so existing failures stay in scope.
  const fixTask = route.intent === "debug" || Boolean(job.prompt.match(/\b(fix|bug|broken|error|not working|doesn'?t work)\b/i));
  // A fix is judged on the error going away, not on looks: a design review there turns "fix the
  // routes" into a redesign nobody asked for.
  // One task of a spec is a step towards the feature, not the finished app: judging its looks or
  // its features pushes a "set up the data" task into building every page.
  const partialSpecTask = Boolean(job.specTask) && !/^Run all remaining tasks/i.test(job.prompt);
  // Phased build: the design review runs on the first phase (the look is set there) and the last
  // (polish). Middle phases are gated by the visitor feature test, which signs in and uses the new
  // screens; the design reviewer only sees the public sign-in page of a staff app and would fail
  // working phases for "only the sign-in page is visible".
  const phaseDesignReview = !phase || phase.n === 1 || phase.n === Math.max(...phases.map((p) => p.n));
  const wantsDesignReview = phaseDesignReview && !freeTask && !specMode && !partialSpecTask && !byok && !fixTask && !job.fix && (modeSpec ? modeSpec.designReview : true) && planOk(REVIEW_MODEL) && (Boolean(phase) || route.intent === "build" || (route.intent === "change" && route.complexity !== "light"));
  const wantsHeal = capability("visualHeal") && !freeTask && !specMode && !partialSpecTask && !byok && !job.fix && planOk(REVIEW_MODEL) && (route.intent === "build" || route.intent === "change");
  const restoreHeal = (snap: { files: FileMap; changed: Set<string>; deleted: Set<string> }) => {
    ctx.files = { ...snap.files };
    ctx.changed = new Set(snap.changed);
    ctx.deleted = new Set(snap.deleted);
  };
  const detect = async (desktopPng: string, mobilePng: string | undefined, pageText: string): Promise<VisualDefect[] | null> => {
    const r = await detectVisualDefects({ desktopPng, mobilePng, pageText, rate }).catch((e) => {
      console.warn("visual defect check failed (not blocking)", e);
      return null;
    });
    if (!r) return null;
    heal.inputTokens += r.usage.inputTokens;
    heal.outputTokens += r.usage.outputTokens;
    heal.chargeMicro += r.usage.chargeMicro;
    heal.rawMicro += r.usage.rawMicro;
    review.chargeMicro += r.usage.chargeMicro;
    review.rawMicro += r.usage.rawMicro;
    return r.defects;
  };

  // Amazon Inspector in the agent's own checks too, so the free fix rounds see everything that
  // would block publishing (it knows advisories OSV may rate lower). Once per dependency set.
  const inspectOnce = cachedInspector();
  // Every security gate run in this task (the last one describes the final files).
  const gateRuns: GateReport[] = [];
  // Independent verification: build + real browser for web apps, security scan always.
  /** Browser and layout problems as repair instructions (same text for the start and the result). */
  const uiFailures = (b: BrowserReport, mobile: BrowserReport | null): string[] => {
    const out: string[] = [];
    if (!b.rendered) out.push("The app renders nothing in the browser (blank page).");
    out.push(...b.pageErrors.slice(0, 5).map((e) => `runtime error: ${e.split("\n")[0]}`));
    out.push(...b.consoleErrors.slice(0, 3).map((e) => `console error: ${e}`));
    if (b.brokenImages.length) out.push(`${b.brokenImages.length} image(s) failed to load (they show as blank/grey boxes) — replace them with photos from find_images or an intentional gradient/icon block: ${b.brokenImages.slice(0, 3).join(", ")}`);
    if (b.horizontalOverflowPx > 2) out.push(`The desktop layout overflows horizontally by ${b.horizontalOverflowPx}px (content is wider than the screen).`);
    if (mobile && mobile.horizontalOverflowPx > 2) out.push(`The mobile layout (390px) overflows horizontally by ${mobile.horizontalOverflowPx}px — make it responsive.`);
    for (const [where, a] of [["desktop", b.audit], ["mobile (390px)", mobile?.audit]] as const) {
      if (!a) continue;
      for (const o of a.overlaps.slice(0, 2)) out.push(`On ${where}, "${o.a}" and "${o.b}" are drawn on top of each other. Give them their own space (stack, wrap or add a gap).`);
      for (const g of a.gaps.slice(0, 2)) out.push(`On ${where} there is a ${g.heightPx}px empty band between "${g.after}" and "${g.before}". Remove the gap or fill it with the content that belongs there.`);
    }
    const dead = [...new Set([...(b.audit?.deadButtons ?? []), ...(mobile?.audit?.deadButtons ?? [])])];
    if (dead.length) out.push(`These buttons do nothing when clicked: ${dead.map((d) => `"${d}"`).join(", ")}. Make each one work (open the form, drawer or page it promises, or scroll to its section), or remove it.`);
    return out;
  };
  /** The same checks on the files as they were when the task started (once per task). */
  let baseline: Promise<string[]> | null = null;
  const checkStart = async () => {
    if (!hasWebEntry(startFiles) || buildApp(startFiles, "preview").errors.length) return [];
    const [b, mobile] = await Promise.all([
      browserCheck({ files: startFiles, audit: true }),
      browserCheck({ files: startFiles, viewport: { width: 390, height: 844 }, audit: true }).catch(() => null),
    ]);
    return uiFailures(b, mobile);
  };
  const baselineUiFailures = () => (baseline ??= checkStart().catch(() => [] as string[]));
  // Layout checks (overlaps, gaps, slow images) can differ between two runs of the same page. Before
  // a failure the start didn't show becomes this task's repair round, the start is checked once
  // more, so a flaky reading of an old problem doesn't send the agent rewriting code nobody asked about.
  let rechecked = false;
  const recheckBaseline = async (): Promise<string[]> => {
    const first = await baselineUiFailures();
    if (rechecked) return first;
    rechecked = true;
    const again = await checkStart().catch(() => [] as string[]);
    const merged = [...new Set([...first, ...again])];
    baseline = Promise.resolve(merged);
    return merged;
  };

  const verify = async (): Promise<Verification> => {
    qa.verifyRounds++;
    const failures: string[] = [];
    const report: Record<string, unknown> = {};
    // Nothing in the project changed and the task wasn't a fix: the app is exactly what the user
    // already had, so checking it would only push repair rounds (and edits) nobody asked for.
    if ((ctx.changed.size === 0 && ctx.deleted.size === 0 && !phase && route.intent !== "debug" && route.intent !== "test" && !launchCheck && !job.prompt.match(/\b(fix|bug|broken|error|not working)\b/i)) || readOnly || specMode || docsOnly) {
      report.skipped = readOnly ? "read-only request" : specMode ? "spec only" : docsOnly ? "docs only" : "no project changes";
      return { ok: true, failures: [], report };
    }
    // A long file written in parts that was never finished: the rest of it is missing.
    if (ctx.strict) for (const f of unfinishedFiles(ctx.files, ctx.changed)) failures.push(`${f} still ends with "// codaq:more": the rest of the file was never written. Finish it with edit_file and remove the marker.`);
    // Instant fixes first, so the platform never fails a build over a slip it can fix itself.
    const autoFixed = applyAutofix(ctx);
    if (autoFixed.length) {
      report.autoFixed = autoFixed;
      await stream(`+ Fixed automatically: ${autoFixed.length === 1 ? autoFixed[0]!.replace(/^[^:]+:\s*/, "") : `${autoFixed.length} small problems`}\n`);
    }
    // A web build written as one static HTML page skips every check (and the editor's preview
    // pipeline): send it back to be structured as the React app the platform expects.
    const staticPage = !hasWebEntry(ctx.files) && route.intent === "build" && (ctx.files["index.html"]?.length ?? 0) > 2_000 && !Object.keys(ctx.files).some((p) => /^(server|api|backend)\//.test(p) || /\.(py|go)$/.test(p));
    if (staticPage) failures.push("The app was written as a single static index.html. Rebuild it as a React app (index.html with <div id=\"root\">, src/main.jsx, src/App.jsx, components in src/components/), keeping the same design and content, so the preview, checks and publishing work.");
    // Unfinished work this task left ("coming soon", TODO) and front-end calls to API routes the
    // project's own server doesn't have: both looked "done" to the other checks.
    const unfinished = unfinishedWork(startFiles, ctx.files, ctx.changed);
    if (unfinished.length) {
      report.unfinished = unfinished;
      failures.push(`These lines look unfinished: ${unfinished.slice(0, 6).join(" | ")}. Implement what they stand for (the user asked for a working app), or remove them if they aren't needed.`);
    }
    const dead = deadLinks(ctx.files);
    if (dead.length) {
      report.deadLinks = dead;
      failures.push(`Links to pages that don't exist: ${dead.join("; ")}. Add the route, or point the link at an existing page.`);
    }
    const unserved = unservedApiCalls(ctx.files);
    if (unserved.length) {
      report.unservedApiCalls = unserved;
      failures.push(`The front end calls API routes the server doesn't have: ${unserved.join("; ")}. Add the routes to the server, or change the calls to routes it has.`);
    }
    if (hasWebEntry(ctx.files)) {
      const build = buildApp(ctx.files, "preview");
      report.build = build.errors.map((e) => `${e.file}: ${e.message}`);
      failures.push(...(report.build as string[]));
      if (build.errors.length === 0) {
        try {
          // Inspect at desktop AND mobile: a page that renders but has broken images or horizontal
          // overflow is not a finished product, so these feed the repair loop.
          const [b, mobile] = await Promise.all([
            browserCheck({ files: ctx.files, screenshot: wantsDesignReview || wantsHeal, audit: true, ...(heal.pending ? { compareTo: heal.pending.desktopPng } : {}) }),
            browserCheck({ files: ctx.files, viewport: { width: 390, height: 844 }, screenshot: wantsDesignReview || wantsHeal, audit: true }).catch(() => null),
          ]);
          report.browser = { rendered: b.rendered, pageErrors: b.pageErrors, consoleErrors: b.consoleErrors, images: b.imageCount, brokenImages: b.brokenImages, desktopOverflowPx: b.horizontalOverflowPx, mobileOverflowPx: mobile?.horizontalOverflowPx ?? 0 };
          report.layout = { desktop: b.audit ?? null, mobile: mobile?.audit ?? null };
          let ui = uiFailures(b, mobile);
          // Problems the app already had before this task aren't this task's to fix (unless the task
          // is a fix): they're reported to the user instead of pushing repair rounds.
          // A preview-error fix (job.fix) is about that error only, so it's scoped the same way.
          if (ui.length && (!fixTask || job.fix)) {
            let before = await baselineUiFailures();
            if (ui.some((f) => !before.map(normFailure).includes(normFailure(f)))) before = await recheckBaseline();
            const known = new Set(before.map(normFailure));
            const preexisting = ui.filter((f) => known.has(normFailure(f)));
            if (preexisting.length) {
              report.preexisting = preexisting;
              ui = ui.filter((f) => !known.has(normFailure(f)));
            }
          }
          failures.push(...ui);

          if (wantsHeal && !heal.done && checksAffordable()) {
            const textIssues = { desktop: b.audit?.textIssues ?? [], mobile: mobile?.audit?.textIssues ?? [] };
            if (heal.pending) {
              // Re-verify the heal round: keep it only if it measurably helped.
              const p = heal.pending;
              heal.pending = null;
              heal.done = true;
              let defects: VisualDefect[] | null = [];
              if (p.before.usedDetector) {
                heal.detections++;
                defects = b.screenshot ? await detect(b.screenshot, mobile?.screenshot, b.text) : null;
              }
              const after = defects === null ? null : healFailures(defects, textIssues);
              const verdict = after === null ? { verdict: "revert" as const, reason: "the visual check couldn't run again to confirm the fix" } : judgeHeal(p.before, { failures: [...failures].filter((f) => !after.includes(f)), defectCount: after.length, diffRatio: b.diffRatio ?? null });
              heal.outcome = { ...verdict, items: p.items };
              report.visualHeal = { verdict: verdict.verdict, reason: verdict.reason, before: p.before.defectCount, after: after?.length ?? null, diffRatio: b.diffRatio ?? null };
              if (verdict.verdict === "revert") {
                // Back to the files as they were before the heal round, which passed every check.
                restoreHeal(p);
                failures.length = 0;
                failures.push(...p.before.failures);
                await stream(`! Visual fix not kept: ${verdict.reason}. The page is as it was before the fix.\n`);
              } else {
                await stream(`+ Visual fix kept: ${verdict.reason}\n`);
              }
            } else if (failures.length === 0 && heal.detections < MAX_HEAL_DETECTIONS && b.screenshot && hard - Date.now() > 150_000) {
              heal.detections++;
              await onEvent({ kind: "verify", text: "Checking how the page looks (visual-check agent)" });
              await stream("Checking the rendered layout for visual defects…\n");
              const defects = await detect(b.screenshot, mobile?.screenshot, b.text);
              const items = healFailures(defects ?? [], textIssues);
              report.visualDefects = { defects, textIssues, items };
              if (items.length) {
                heal.pending = { files: { ...ctx.files }, changed: new Set(ctx.changed), deleted: new Set(ctx.deleted), before: { failures: [], defectCount: items.length, usedDetector: defects !== null }, desktopPng: b.screenshot, items };
                await stream(`Found ${items.length} visual defect${items.length === 1 ? "" : "s"}; fixing ${items.length === 1 ? "it" : "them"} with the smallest change…\n`);
                failures.push(...items);
              } else heal.done = true;
            }
          }

          // Feature test: a tester uses the app like a visitor and reports features that look done
          // but don't work. Only once the page is mechanically clean, at most twice per task.
          // Phased build: every phase is feature-tested, not just the first (later phases route as changes).
          const wantsFeatureTest = !freeTask && !partialSpecTask && (Boolean(phase) || launchCheck || Boolean(job.monitoring) || route.intent === "build" || (route.intent === "change" && route.complexity !== "light"));
          if (failures.length === 0 && wantsFeatureTest && qa.runs < (phase || job.monitoring ? 3 : 2) && hard - Date.now() > 150_000 && checksAffordable()) {
            qa.runs++;
            await onEvent({ kind: "verify", text: "Testing the app like a visitor (feature-test agent)" });
            await stream("Testing the features like a visitor would…\n");
            const t = await testFeatures({ request: phase ? phaseTestRequest(goalOf(ctx.files[PHASED_SPEC] ?? files[PHASED_SPEC] ?? ""), phase, phases, ctx.files[PHASED_SPEC] ?? files[PHASED_SPEC] ?? "") : launchCheck ? LAUNCH_TEST_REQUEST : job.monitoring ? monitoringTestRequest(job.monitoring.error ?? { message: job.prompt.split("Error to fix:\n")[1]?.split("\n")[0] ?? "", path: "/" }) : job.prompt, plan: planSteps, files: ctx.files, browser: (r) => browserCheck(r), rate, deadline: Math.min(hard - 120_000, Date.now() + (phase ? PHASE_TESTER_MS : 120_000)), ...(phase ? { maxTurns: 18 } : {}) }).catch((e) => {
              console.warn("feature test failed (not blocking)", e);
              return null;
            });
            console.log(JSON.stringify({ event: "FEATURE_TEST", generationId: job.generationId, phase: phase?.n ?? null, verdict: Boolean(t), tries: t?.tries ?? null, works: t ? t.results.filter((x) => x.works).length : null, total: t?.results.length ?? null, signIn: Boolean(t?.signIn) }));
            if (t) {
              qa.last = t;
              qa.filesKey = appFilesKey(ctx.files);
              qa.round = qa.verifyRounds;
              qa.inputTokens += t.usage.inputTokens;
              qa.outputTokens += t.usage.outputTokens;
              qa.chargeMicro += t.usage.chargeMicro;
              qa.rawMicro += t.usage.rawMicro;
              review.chargeMicro += t.usage.chargeMicro;
              review.rawMicro += t.usage.rawMicro;
              report.featureTest = { tries: t.tries, results: t.results };
              for (const r of t.results) await stream(`${r.works ? "+ Works" : "! Doesn't work yet"}: ${r.feature}\n`);
              failures.push(...featureFailures(t));
            }
          }

          // Design review on the real screenshots, only once the mechanical checks are clean, and
          // at most twice per task (initial + after one repair) to keep cost bounded.
          // A small edit to an existing app (a footer text, a colour) isn't a redesign: no design review,
          // which otherwise pushes full restyles onto one-line changes.
          const designScope = route.intent === "build" || Object.keys(startFiles).length === 0 || changedLines(startFiles, ctx.files) >= DESIGN_REVIEW_MIN_CHANGED_LINES;
          if (failures.length === 0 && wantsDesignReview && designScope && review.runs < 2 && b.screenshot && mobile?.screenshot && checksAffordable()) {
            review.runs++;
            await onEvent({ kind: "verify", text: "Reviewing the design (design-review agent)" });
            // Long pages: also show the reviewer the middle, so weak sections below the hero are caught.
            const long = (b.pageHeight ?? 0) > 1600;
            // A staff app opens on its sign-in page: for a phase, the reviewer also sees the app after
            // the demo sign-in the visitor test used, so a working phase isn't failed for "only the
            // sign-in page is visible".
            const insideRaw = phase && qa.last?.signIn?.length
              ? await Promise.all([
                  browserCheck({ files: ctx.files, screenshot: true, actions: qa.last.signIn, waitMs: 800 }).catch(() => null),
                  browserCheck({ files: ctx.files, viewport: { width: 390, height: 844 }, screenshot: true, actions: qa.last.signIn, waitMs: 800 }).catch(() => null),
                ])
              : [null, null];
            // Only if the replay really got past the sign-in screen.
            const inside = insideRaw[0] && !looksLikeSignIn(insideRaw[0].visibleText ?? insideRaw[0].text ?? "") ? insideRaw : [null, null];
            if (phase && qa.last?.signIn?.length) console.log(JSON.stringify({ event: "SIGNED_IN_SCREENSHOT", generationId: job.generationId, ok: Boolean(inside[0]?.screenshot) }));
            const [mid, end] = inside[0]?.screenshot
              ? [{ screenshot: b.screenshot }, null]
              : long
              ? await Promise.all([
                  browserCheck({ files: ctx.files, screenshot: true, scrollTo: 0.5 }).catch(() => null),
                  browserCheck({ files: ctx.files, screenshot: true, scrollTo: 1 }).catch(() => null),
                ])
              : [null, null];
            const dr = await reviewDesign({
              // A phase's prompt is just "Build Phase 2": the reviewer gets what the phase builds, or it
              // scores phases low because it can't see what was asked.
              request: phase ? `${phaseDesignRequest(phase, phases)}\n(${inside[0]?.screenshot ? "The desktop and phone screenshots show the app after signing in as a demo user; the extra screenshot is the sign-in page." : "The screenshots show the first screen; apps with sign-in open on the sign-in page."} Judge only what this phase and earlier ones built.)` : job.prompt, desktopPng: inside[0]?.screenshot ?? b.screenshot, mobilePng: inside[1]?.screenshot ?? mobile.screenshot, midPng: mid?.screenshot, endPng: end?.screenshot, pageText: b.text, rate }).catch((e) => {
              console.warn("design review failed (not blocking)", e);
              return null;
            });
            if (dr) {
              review.last = dr;
              review.chargeMicro += dr.usage.chargeMicro;
              review.rawMicro += dr.usage.rawMicro;
              review.inputTokens += dr.usage.inputTokens;
              review.outputTokens += dr.usage.outputTokens;
              // A phase is judged on what it delivers: problems about later phases don't fail it.
              const scoped = phase ? scopeDesignReview(dr, phase, phases, REVIEW_PASS_SCORE) : { passed: dr.passed, problems: dr.problems, dropped: [] as string[] };
              report.designReview = { overall: dr.overall, scores: dr.scores, passed: scoped.passed, summary: dr.summary, ...(scoped.dropped.length ? { outOfScope: scoped.dropped } : {}) };
              failures.push(...scoped.problems.map((p) => `design review (score ${dr.overall}/10): ${p}`));
            }
          }
        } catch (e) {
          report.browserError = (e as Error).message; // don't block on checker outage
        }
      }
    }
    // E3: a backend the task changed must actually start and answer a 2xx health route.
    try {
      const backend = await checkBackend(ctx.files, ctx.changed, () => syncWorkspace(ctx), { timeLeftSec: () => (hard + 90_000 - Date.now()) / 1000 });
      if (backend.ran) report.backend = backend;
      failures.push(...backend.failures);
    } catch (e) {
      report.backendError = (e as Error).message; // a workspace outage doesn't block the task
    }
    // Security gate (free to the customer): Codaq checks + Gitleaks, Opengrep, OSV, Trivy.
    // Blocking findings go to their own free fix rounds in the loop.
    let security: Verification["security"];
    try {
      // Lockfiles npm/pip wrote in the workspace (copied back only when the task ends) pin the real
      // versions, including sub-dependencies: scan with them, as the final check will.
      let scanFiles = ctx.files;
      if (workspace) {
        try {
          const snap = await workspace.snapshot();
          const locks = Object.fromEntries(Object.entries(snap.files).filter(([p]) => /(^|\/)(package-lock\.json|requirements\.txt|go\.sum|poetry\.lock)$/.test(p) && !/node_modules\//.test(p)));
          if (Object.keys(locks).length) scanFiles = { ...ctx.files, ...locks };
        } catch (e) {
          report.lockfileSnapshotError = (e as Error).message;
        }
      }
      const gate = await securityGate(scanFiles, "build", { withInspector: true, inspector: inspectOnce });
      gateRuns.push(gate);
      report.security = { counts: gate.counts, blocked: gate.blocked, tools: gate.tools.map((t) => `${t.tool}:${t.ok ? "ok" : "not run"}`) };
      const blocking = gate.findings.filter(isBlocking);
      if (blocking.length) security = { failures: repairBrief(blocking), fingerprints: blocking.map((f) => f.fingerprint) };
    } catch (e) {
      report.securityError = (e as Error).message;
    }
    return { ok: failures.length === 0, failures: [...new Set(failures)].slice(0, 12), report, security };
  };

  // "Fix with Codaq": scan first, then hand the agent exactly the blocking findings.
  let securityOnly: { fingerprints: string[] } | undefined;
  let userText = withRules((project as { rules?: string }).rules, withToday(withStatus(await deploymentStatusBlock(owner, job.projectId, project, files), withTemplateHint(job.prompt, files, route.intent))));
  // Current library versions and usage for what this request needs (only those; keeps it short).
  const libNotes = libraryNotes(job.prompt, files);
  if (libNotes) userText = `${userText}\n\n${libNotes}`;
  // The brand the project already has, so a deck or graphics made later match the website.
  // A project with a website but no kit yet (older projects): read it from the site so a deck or
  // graphics still match.
  const brand = readBrand(files) ?? deriveBrand(files);
  if (brand) userText = `${userText}\n\n${brandBlock(brand, files)}`;
  if (job.attached?.preamble) userText = `${userText}\n\n${job.attached.preamble}`;
  // Project map (stack, entry points, exports, routes, endpoints, local imports): the agent orients
  // without a round of list/read calls. A long task's later part has the hand-off's map instead.
  // "Continue" after a task that stopped unfinished: its hand-off (plan, where it got to, files,
  // failing checks) and the files it was working on, so it carries on instead of starting over.
  const resumed = !job.continuation && isContinueRequest(job.prompt) ? await lastResume(job.projectId).catch(() => null) : null;
  // A phase gets SPEC.md and a short file list instead of the whole project (small context).
  const map = job.continuation || resumed || phase ? "" : projectMap(files);
  if (map) userText = `${userText}\n\n${map}`;
  if (resumed) {
    userText = `${userText}\n\n${resumed.text}`;
    const pre = preloadFiles(ctx.files, resumed.changed);
    if (pre.text) userText = `${userText}\n\n${pre.text}`;
    for (const p of pre.paths) markRead(ctx, p);
  }
  if (job.continuation) {
    userText = `${userText}\n\n${job.continuation.handoff}`;
    const pre = preloadFiles(ctx.files, job.continuation.recent ?? []);
    if (pre.text) userText = `${userText}\n\n${pre.text}`;
    for (const p of pre.paths) markRead(ctx, p);
  }
  // Ask first: a business's website needs ITS name, address and phone. Ask the user (short
  // countdown), and fill only what they don't give with visible placeholders, never invented values.
  let businessDetails: { outcome: DetailsOutcome; placeholders: string[] } | null = null;
  if (capability("askBusinessDetails") && route.intent === "build" && !phase && !specMode && !job.continuation && !freeTask && !readOnly && !job.fix && looksLikeBusinessSite(job.prompt) && !readBusinessFile(files)) {
    const { outcome, business: biz } = await askBusinessDetails(job.prompt, {
      autonomous,
      send: (msg) => send(job.connectionId, { ...msg, generationId: job.generationId } as never),
      stream,
      getAnswer: (requestId) => getDetails(job.sub, job.generationId, requestId),
      isHeld: (requestId) => detailsHeld(job.sub, job.generationId, requestId),
      stopRequested,
      newId,
      // The user may take a while if they started typing, but never into the finishing reserve.
      latest: hard - 120_000,
    });
    ctx.files[BUSINESS_FILE] = businessFileContent(biz);
    ctx.changed.add(BUSINESS_FILE);
    userText = `${userText}\n\n${businessDetailsBrief(biz)}`;
    businessDetails = { outcome, placeholders: biz.placeholders };
    const missing = biz.placeholders.map((p) => BUSINESS_FIELDS.find((f) => f.key === p)!.label.toLowerCase());
    await stream(missing.length ? `+ Building with placeholders for: ${missing.join(", ")} (in ${BUSINESS_FILE}). Replace them any time from the banner above the preview.\n` : "+ Using your business details\n");
  }
    if (specMode) userText = `${userText}\n\n${phasePlanning ? phasePlanBrief(job.phasePlan ?? null, files[PHASED_SPEC], deep) : specWriteBrief(files)}`;
  if (phase) userText = `${userText}\n\n${phaseRunBrief(phase, phases, files[PHASED_SPEC] ?? "", files)}`;
  if (fromDraft) userText = `${userText}\n\n(Codaq: this continues from a draft of earlier work that isn't applied yet because its checks failed. Its files are loaded. Fix these first, with the smallest changes:\n${fromDraft.failures.slice(0, 8).map((f) => `- ${f}`).join("\n") || "- (run check_build and fix what it reports)"})`;
  if (readOnly) userText = `${userText}\n\n(Codaq: the user asked for no changes to the project, so its files are read-only in this task. Deliver what they asked without editing files.)`;
  if (freeTask) {
    await onEvent({ kind: "verify", text: "Scanning for security problems" });
    const first = await securityGate(ctx.files, "build", { withInspector: true, inspector: inspectOnce }).catch(() => null);
    const blocking = first?.findings.filter(isBlocking) ?? [];
    if (!first || !blocking.length) {
      const settled = await settle({ sub: job.sub, generationId: job.generationId, reservedMicro: 0, chargeMicro: 0, rawCostMicro: 0, modelId: model.id, projectId: job.projectId, inputTokens: 0, outputTokens: 0, plan: config.plan, reason: "security-fix-nothing" }).catch(() => ({ balanceMicro: undefined as number | undefined }));
      await send(job.connectionId, {
        type: "error",
        generationId: job.generationId,
        code: first ? "NOTHING_TO_FIX" : "SECURITY_SCAN_UNAVAILABLE",
        message: first ? "There are no Critical or High security problems to fix in the current version." : "The security scan couldn't run right now. Please try again in a minute.",
        balanceMicro: settled.balanceMicro,
      });
      return;
    }
    gateRuns.push(first);
    securityOnly = { fingerprints: blocking.map((f) => f.fingerprint) };
    userText = securityFixText(repairBrief(blocking), 1);
    await onEvent({ kind: "security", text: `Fixing ${blocking.length} security problem${blocking.length === 1 ? "" : "s"} (free)` });
  }

  const usedMicro = () => media.chargeMicro; // model spend is tracked by the loop's own accounting
  let result;
  let syncResult: ReturnType<typeof syncBack> | null = null;
  try {
   try {
    result = await runAgentLoop(
      { system: toolAgentSystemPrompt({ verifiedFinish: capability("verifiedFinish"), designSystem: capability("visualEditor"), webTools: Boolean(webTools), buildBoard: Boolean(board), strictWrites: capability("strictWrites"), deepBuild: deep }) + (specMode || listSpecs(files).length ? SPEC_TASK_RULES : ""), history: phase ? [] : history, userText, images: job.attached ? imageBlocks(job.attached.input) : undefined },
      {
        converse: async (m: ModelSpec, input: Omit<ConverseCommandInput, "modelId">, signal?: AbortSignal) => {
          // Lab only, for testing the quota fallback: the test account's chosen model answers
          // with the real daily-quota throttling error. Set straight on the profile, never via the API.
          if (testThrottleModel === m.id) throw Object.assign(new Error("Too many tokens per day, please wait before trying again."), { name: "ThrottlingException" });
          // E6: Stop also aborts the in-flight model call (a call can run for a minute), not just the next turn.
          const stop = new AbortController();
          const poll = setInterval(() => void stopRequested().then((c) => c && stop.abort()).catch(() => undefined), 2_000);
          try {
            const abortSignal = signal ? AbortSignal.any([signal, stop.signal]) : stop.signal;
            // The customer's own provider (BYOK): same agent, translated to their API, on their key.
            if (byok && isByokModelId(m.id)) {
              const { additionalModelRequestFields: _thinking, ...plain } = input;
              void _thinking;
              try {
                const r = await byokConverse(byok.provider, byok.apiKey, byok.model, plain, abortSignal);
                if (!byokOk) {
                  byokOk = true;
                  void clearKeyProblem(job.sub, byok.provider);
                }
                return r;
              } catch (e) {
                // A key problem the customer has to fix (out of credit, revoked): tell them straight
                // away, with the way out (switch to Codaq's models), and remember it for Settings.
                if (e instanceof ByokError && ["NO_CREDIT", "INVALID_KEY", "PERMISSION_DENIED", "MODEL_NOT_FOUND", "MODEL_NOT_ALLOWED"].includes(e.code) && !byokReported) {
                  byokReported = true;
                  await markKeyProblem(job.sub, byok.provider, e.code, e.message);
                  await send(job.connectionId, { type: "byok_problem", generationId: job.generationId, provider: byok.provider, code: e.code, message: e.message });
                }
                throw e;
              }
            }
            return await callModel({ modelId: m.bedrockModelId, ...input }, { purpose: "agent", signal: abortSignal });
          } finally {
            clearInterval(poll);
          }
        },
        models,
        ctx,
        verify,
        onEvent,
        // Verified finish (capability): the agent checks its own last change before the platform does.
        ...(capability("verifiedFinish") && !readOnly && !securityOnly && !specMode ? { beforeFinish: () => selfCheckPrompt(ctx) } : {}),
        isCancelled: () => stopRequested(),
        // Free security fixes are Codaq's own spend; everything else stops at the platform limit.
        ...(freeTask ? {} : { spendLimitReached: () => spendLimitReached(config.plan === "FREE") }),
        pollMessages,
        ...(board ? { maxRepairRounds: 3 } : {}),
        rate,
        securityOnly,
        securityFixBudgetRawMicro: freeFixBudgetMicro(config.plan),
        // Crash-safe metering: if the function is stopped mid-task, the sweeper settles at this amount
        // (model work so far + workspace time + design reviews) instead of $0.
        onCharge: (modelCharge) =>
          recordMetered(job.sub, job.generationId, Math.min(reservedMicro, (lastModelCharge = modelCharge) + router.chargeMicro + review.chargeMicro + media.chargeMicro + (workspaceStartedAt ? workspaceChargeMicro((Date.now() - workspaceStartedAt) / 1000, rate).chargeMicro : 0))),
        // The routing call is part of the bill, so it comes out of the task's budget too.
        budgetMicro: () => reservedMicro - router.chargeMicro - (workspaceStartedAt ? workspaceChargeMicro((Date.now() - workspaceStartedAt) / 1000, rate).chargeMicro : 0) - review.chargeMicro - usedMicro(),
        // Phased build: stop new model turns early enough that the visitor feature test still fits
        // (otherwise later phases build until the gate's 150s floor and skip the test).
        deadline: Math.min(startedAt + AGENT_DEADLINE_MS[complexity], hard, phase ? hard - PHASE_TEST_RESERVE_MS : Number.POSITIVE_INFINITY),
        hardDeadline: hard,
        // Phased build: up to three fix attempts per phase before it stops and reports.
        ...(phase ? { maxRepairRounds: 3, verifyAtDeadline: true } : {}),
        // Heavy (full-stack/commerce/dashboard) builds can hit the 40-step cap mid-build. Budget, deadline and hard deadline still bound cost and time.
        // Boost (Scale and up): a larger step budget, so big tasks finish in one go.
        ...moreSteps(
          limitsFor(config.plan).agentSteps
            ? { maxModelCalls: limitsFor(config.plan).agentSteps!.modelCalls, maxToolCalls: limitsFor(config.plan).agentSteps!.toolCalls }
            : modeSpec
              ? { maxModelCalls: modeSpec.steps.modelCalls, maxToolCalls: modeSpec.steps.toolCalls }
              : complexity === "heavy" ? { maxModelCalls: boost ? 90 : 70, maxToolCalls: boost ? 180 : 140 } : boost ? { maxModelCalls: 60, maxToolCalls: 120 } : deep ? { maxModelCalls: 40, maxToolCalls: 80 } : {},
        ),
        deep,
        // Extended thinking on the planning turn (shown to the user as "Thought"). Paid plans only
        // (free users get plain text), and only on meaningful work: a new build or a non-trivial
        // change. Claude-only is enforced in the loop (reasoning is an Anthropic feature). Codaq Max
        // plans carry their own thinking budget on every task.
        thinkingBudget: modeSpec?.thinkingBudget ? modeSpec.thinkingBudget : capability("extendedThinking") && isPaidPlan(config.plan) && (route.intent === "build" || (route.intent === "change" && route.complexity !== "light")) ? 4000 : 0,
      },
    );
   } finally {
    if (workspace) {
      // E4: keep files that commands created or changed in the workspace (lockfiles, migrations…).
      {
        try {
          const snap = await workspace.snapshot();
          // A read-only request keeps the project exactly as it was, whatever commands wrote.
          if (!readOnly) syncResult = syncBack(ctx, snap.files, LIMITS);
        } catch (e) {
          console.warn("workspace sync-back failed", e);
        }
      }
      await workspace.stop("agent task finished");
    }
   }
  } catch (err) {
    // Settle whatever the loop spent (plus workspace time), refund the rest, report cleanly.
    console.error("agent run crashed", { generationId: job.generationId, err });
    const wsSec = workspaceStartedAt ? (Date.now() - workspaceStartedAt) / 1000 : 0;
    const ws = wsSec ? workspaceChargeMicro(wsSec, rate) : { chargeMicro: 0, rawMicro: 0 };
    // Model work done before the crash is real AWS spend: charge it (raw cost recovered from the
    // charge at this task's markup) so margins and the console's cost figures stay true.
    const modelRaw = Math.ceil(lastModelCharge / Math.max(1, multiplierOf(rate)));
    const settled = await settle({
      sub: job.sub, generationId: job.generationId, reservedMicro,
      chargeMicro: lastModelCharge + router.chargeMicro + ws.chargeMicro + review.chargeMicro + media.chargeMicro,
      rawCostMicro: modelRaw + router.rawMicro + ws.rawMicro + review.rawMicro + media.rawMicro,
      modelId: model.id, projectId: job.projectId,
      inputTokens: 0, outputTokens: 0, plan: config.plan, reason: "agent-error",
    }).catch(() => ({ balanceMicro: undefined as number | undefined }));
    await addStats({ agent_errors: 1 }).catch(() => undefined);
    // Keep the work the task did before it crashed.
    let kept: number | undefined;
    let keptDraft = false;
    if (capability("safeDrafts")) {
      // safeDrafts: keep it as an interrupted draft (recoverable from the banner; never the current version).
      keptDraft = checkpoints ? await checkpoints.maybe(true).then(() => checkpoints.seq > 0).catch(() => false) : false;
      if (keptDraft) await s3Drafts.mark(job.projectId, checkpointId, "interrupted").catch(() => undefined);
    } else if (!readOnly && !freeTask && (ctx.changed.size || ctx.deleted.size)) {
      // Otherwise save the partial work onto the version it started from (never over the user's
      // newer edits), and record the task so "continue" can pick it up.
      kept = await saveVersion(owner, job.projectId, ctx.files, { model: model.id, expectedVersion: project.version }).catch((e) => {
        console.warn("partial work not saved after crash", { generationId: job.generationId, error: (e as Error).name });
        return undefined;
      });
    }
    const crashMessage = keptDraft
      ? "The build ran into a problem and was stopped. The work it had done is kept as a draft: open it from the banner to keep fixing, apply or discard it. You were only charged for the work completed; the rest is refunded."
      : kept !== undefined
        ? `The build ran into a problem and was stopped. What it did so far is saved as version ${kept}; ask Codaq to continue and it will pick up from there. You were only charged for the work completed; the rest is refunded.`
        : "The build ran into a problem and was stopped. You were only charged for the work completed; the rest is refunded.";
    if (kept !== undefined) {
      const changedNow = [...ctx.changed];
      await recordInterruptedTask({
        job,
        version: kept,
        message: crashMessage,
        changed: changedNow,
        created: changedNow.filter((f) => !(f in startFiles)),
        deleted: [...ctx.deleted],
        steps: activityLog,
        timeline: compactTimeline(timeline),
        model: model.id,
        intent: route.intent,
        chargedMicro: lastModelCharge + router.chargeMicro + ws.chargeMicro + review.chargeMicro + media.chargeMicro,
        latencyMs: Date.now() - startedAt,
        resume: resumeText({ plan: planSteps, finalText: "", changed: changedNow, deleted: [...ctx.deleted], activity: activityLog, failures: [], files: ctx.files, why: "error", prompt: job.prompt }),
      }).catch((e) => console.warn("crash record not saved", (e as Error).name));
    }
    await send(job.connectionId, {
      type: "error", generationId: job.generationId, code: "AGENT_ERROR",
      message: crashMessage,
      ...(keptDraft ? { draftId: checkpointId } : {}),
      balanceMicro: settled.balanceMicro,
    });
    // Branded failure email (best-effort; no-op unless SES is enabled for this stage).
    const runner = await getProfile(job.sub).catch(() => null);
    if (runner?.email) {
      await sendEmail({
        to: runner.email,
        category: "support",
        content: buildFailed({ projectName: project.name, reason: "The build ran into a problem and was stopped. You were only charged for completed work.", projectUrl: env.publicSiteUrl }, emailLinks()),
      }).catch(() => undefined);
    }
    return;
  }

  // Settle: model charge from real usage + workspace container minutes. Workspace time used while
  // A heal round the task never re-verified (it stopped for time, budget or steps first) isn't kept.
  if (heal.pending && result.stopped !== "user") {
    const p = heal.pending;
    heal.pending = null;
    const touched = Object.keys({ ...p.files, ...ctx.files }).some((f) => p.files[f] !== ctx.files[f]);
    if (touched) {
      restoreHeal(p);
      heal.outcome = { verdict: "revert", reason: "the task ended before the fix could be checked", items: p.items };
    }
  }
  // fixing security findings is free too (Codaq pays it).
  const workspaceSeconds = workspaceStartedAt ? (Date.now() - workspaceStartedAt) / 1000 : 0;
  const freeWsSeconds = freeTask ? workspaceSeconds : workspaceStartedAt ? Math.min(workspaceSeconds, result.securityFix.ms / 1000) : 0;
  const wsFull = workspaceSeconds ? workspaceChargeMicro(workspaceSeconds, rate) : { chargeMicro: 0, rawMicro: 0 };
  const wsBilled = workspaceSeconds - freeWsSeconds > 0 ? workspaceChargeMicro(workspaceSeconds - freeWsSeconds, rate) : { chargeMicro: 0, rawMicro: 0 };
  const wsCharge = { chargeMicro: wsBilled.chargeMicro, rawMicro: wsFull.rawMicro };
  const profile = await getProfile(job.sub);
  // Cost attribution by model and task type (raw AWS cost, µ$), stored on the generation so staff
  // can manage the quality/cost tradeoff per model and intent.
  const costBreakdown: Record<string, { calls: number; inputTokens: number; outputTokens: number; rawMicro: number; chargeMicro: number }> = {};
  const addCost = (key: string, c: { inputTokens: number; outputTokens: number; rawMicro: number; chargeMicro: number }, calls = 1) => {
    const e = (costBreakdown[key] ??= { calls: 0, inputTokens: 0, outputTokens: 0, rawMicro: 0, chargeMicro: 0 });
    e.calls += calls;
    e.inputTokens += c.inputTokens;
    e.outputTokens += c.outputTokens;
    e.rawMicro += c.rawMicro;
    e.chargeMicro += c.chargeMicro;
  };
  for (const c of result.calls) addCost(`${c.securityFix ? "security-fix" : "build"}:${c.model}`, { inputTokens: c.inputTokens + c.cacheReadTokens + c.cacheWriteTokens, outputTokens: c.outputTokens, rawMicro: c.rawMicro, chargeMicro: c.chargeMicro });
  if (review.runs) addCost(`review:${REVIEW_MODEL}`, { inputTokens: review.inputTokens, outputTokens: review.outputTokens, rawMicro: review.rawMicro - qa.rawMicro - heal.rawMicro, chargeMicro: review.chargeMicro - qa.chargeMicro - heal.chargeMicro }, review.runs);
  if (heal.detections) addCost(`visual-check:${REVIEW_MODEL}`, { inputTokens: heal.inputTokens, outputTokens: heal.outputTokens, rawMicro: heal.rawMicro, chargeMicro: heal.chargeMicro }, heal.detections);
  if (qa.runs) addCost(`featuretest:${TESTER_MODEL}`, { inputTokens: qa.inputTokens, outputTokens: qa.outputTokens, rawMicro: qa.rawMicro, chargeMicro: qa.chargeMicro }, qa.runs);
  const imageRaw = media.rawMicro - logos.rawMicro - webUse.rawMicro;
  if (media.images) addCost(`image:${IMAGE_MODEL}`, { inputTokens: 0, outputTokens: 0, rawMicro: imageRaw, chargeMicro: media.chargeMicro - logos.chargeMicro - webUse.chargeMicro }, media.images);
  if (webUse.searches) addCost(`websearch:${SEARCH_MODEL}`, { inputTokens: webUse.inputTokens, outputTokens: webUse.outputTokens, rawMicro: webUse.rawMicro, chargeMicro: webUse.chargeMicro }, webUse.searches);
  if (logos.count) addCost(`logo:${LOGO_MODEL}`, { inputTokens: logos.inputTokens, outputTokens: logos.outputTokens, rawMicro: logos.rawMicro, chargeMicro: logos.chargeMicro }, logos.calls);
  if (wsCharge.rawMicro) addCost("workspace:fargate", { inputTokens: 0, outputTokens: 0, rawMicro: wsCharge.rawMicro, chargeMicro: wsCharge.chargeMicro }, 1);

  const settled = await settle({
    sub: job.sub,
    generationId: job.generationId,
    reservedMicro,
    chargeMicro: result.chargeMicro + router.chargeMicro + wsCharge.chargeMicro + review.chargeMicro + media.chargeMicro,
    // Real AWS cost, including the free security fixes Codaq pays for.
    rawCostMicro: result.rawMicro + result.securityFix.rawMicro + router.rawMicro + wsCharge.rawMicro + review.rawMicro + media.rawMicro,
    modelId: result.modelsUsed[0] ?? model.id,
    projectId: job.projectId,
    inputTokens: result.calls.reduce((s, c) => s + c.inputTokens, 0),
    outputTokens: result.calls.reduce((s, c) => s + c.outputTokens, 0),
    plan: profile?.plan ?? "FREE",
    reason: result.stopped,
  });

  // Every website leaves with a brand kit (the agent usually writes it; if not, it's read from the site),
  // so the next deck, graphic or video matches without guessing.
  if (!readOnly && !specMode && result.stopped !== "user" && hasWebEntry(ctx.files) && !readBrand(ctx.files)) {
    const kit = deriveBrand(ctx.files);
    if (kit) {
      ctx.files[BRAND_FILE] = brandFile(kit);
      ctx.changed.add(BRAND_FILE);
    }
  }
  // Save changed files as a new version (dependency vetting adds pinned-version patches).
  const changed = [...ctx.changed].filter((p) => startFiles[p] !== ctx.files[p]);
  const manifests = Object.fromEntries(Object.entries(ctx.files).filter(([p]) => /(^|\/)(package\.json|requirements(-\w+)?\.txt)$/.test(p)));
  const deps = await vetDependencies(manifests).catch(() => ({ findings: [] as Finding[], patched: {} as FileMap }));
  Object.assign(ctx.files, deps.patched);
  // The report saved with this version describes the final files: rescan if anything changed since
  // the last gate run (dependency pins, or the loop ended before verifying).
  let gate = gateRuns.at(-1) ?? null;
  if (!gate || Object.keys(deps.patched).length) gate = await securityGate(ctx.files, "build", { withInspector: true, inspector: inspectOnce }).catch(() => gate);
  const supplyChain: GateFinding[] = deps.findings.map((f) => ({
    fingerprint: `deps:${f.rule}:${f.file}:${f.message}`.slice(0, 120),
    tool: "codaq",
    rule: f.rule,
    severity: f.severity === "HIGH" ? "high" : f.severity === "MEDIUM" ? "medium" : "low",
    category: "dependency",
    file: f.file,
    line: f.line,
    title: f.message,
    explanation: f.message,
    fix: f.rule === "deps.not-found" || f.rule === "deps.typosquat" ? "Remove the package or use the real, well-known package name." : "Review the dependency.",
  }));
  if (gate && supplyChain.length) {
    const findings = [...supplyChain, ...gate.findings];
    gate = { ...gate, findings, counts: { ...gate.counts, high: gate.counts.high + supplyChain.filter((f) => f.severity === "high").length, medium: gate.counts.medium + supplyChain.filter((f) => f.severity === "medium").length, low: gate.counts.low + supplyChain.filter((f) => f.severity === "low").length } };
    gate.blocked = gate.counts.critical + gate.counts.high > 0;
  }
  const firstBlocking = gateRuns[0] ? gateRuns[0].counts.critical + gateRuns[0].counts.high : 0;
  const nowBlocking = gate ? gate.counts.critical + gate.counts.high : 0;
  const autoFix = result.securityRounds ? { rounds: result.securityRounds, fixed: Math.max(0, firstBlocking - nowBlocking), stop: result.securityStop, rawMicro: result.securityFix.rawMicro } : undefined;
  const security = gateView(
    gate ?? { counts: { critical: 0, high: 0, medium: 0, low: 0 }, blocked: false, summary: "The security scan didn't run for this task.", findings: [], tools: [], suppressed: [] },
    autoFix,
  );
  let version: number | undefined;
  let mergeConflicts: string[] = [];
  const userStopped = result.stopped === "user";
  // Phased build: a phase counts only when it finished and every check passed.
  // A web phase also needs a real visitor feature test: checks that skipped it don't count.
  // ...and that test must have passed on the files being saved (a later repair round without a new
  // test doesn't count: it could break what the test saw working).
  // Tested in the final verification (the one that passed): files the platform itself adds after the
  // test in that round (lockfiles from the server check, SPEC.md) don't count as untested changes.
  const featureTested = !hasWebEntry(ctx.files) || (qa.last !== null && qa.last.results.length > 0 && qa.last.results.every((r) => r.works) && (qa.round === qa.verifyRounds || qa.filesKey === appFilesKey(ctx.files)));
  if (phase && !featureTested && qa.last) console.log(JSON.stringify({ event: "PHASE_UNTESTED", generationId: job.generationId, testRound: qa.round, verifyRounds: qa.verifyRounds, sameFiles: qa.filesKey === appFilesKey(ctx.files), allWork: qa.last.results.every((r) => r.works) }));
  const phaseUntested = Boolean(phase) && !result.stopped && result.verification?.ok === true && !featureTested;
  const phasePassed = Boolean(phase) && !result.stopped && result.verification?.ok === true && featureTested;
  // A phase that didn't pass (failed checks, stopped, out of time) never replaces the working app
  // the finished phases built: its work is kept as a draft and the retry continues from there.
  const phaseHold = Boolean(phase) && !phasePassed && phases.some((p) => p.done) && changed.length + ctx.deleted.size > 0;
  const phaseTests = phase ? [...phaseTestLines(result.verification ?? undefined, qa.last, result.stopped), ...(phaseUntested ? [qa.last ? "Tested like a visitor: not on the final version (it changed after the test), so the phase isn't marked done and is tested again" : "Tested like a visitor: not yet (the visitor test didn't finish), so the phase isn't marked done"] : [])] : [];
  const addSpecChange = () => {
    ctx.changed.add(PHASED_SPEC);
    if (!changed.includes(PHASED_SPEC)) changed.push(PHASED_SPEC);
  };
  if (phasePlanning && parsePhases(ctx.files[PHASED_SPEC]).length === 0) {
    // The planner didn't leave a usable plan: a default one, so the user always gets phases to edit.
    ctx.files[PHASED_SPEC] = initialSpec(job.prompt, defaultPhases(job.phasePlan ?? { modules: [], estimatedFiles: 0, large: true, reason: "" }));
    addSpecChange();
  }
  if (phase && phasePassed && ctx.files[PHASED_SPEC]) {
    // Codaq ticks the phase and writes its log entry (not the model), from the real check results.
    const built = summaryText(result.finalText).replace(/\s+/g, " ").trim().slice(0, 300) || phase.detail;
    ctx.files[PHASED_SPEC] = logPhase(markPhaseDone(ctx.files[PHASED_SPEC]!, phase.n), phase.n, phase.title, [`Built: ${built}`, ...phaseTests.map((t) => `Test: ${t}`), `Cost: $${(settled.chargedMicro / 1e6).toFixed(2)} of credit`, `Finished: ${nowIso()}`]);
    addSpecChange();
  }
  // safeDrafts: a result that fails required checks never replaces a version that worked. It's
  // kept as a draft the user can keep fixing, apply anyway, or discard. (Off on dev/prod, so there
  // the result saves as a version as usual, below.)
  // A Monitoring Agent fix that didn't pass its checks is always held: the owner wasn't there to ask.
  // ...including the visitor test when one ran: it must have passed on the final files, not on an
  // earlier round.
  const monitorTestOk = !qa.last || featureTested;
  const monitorHold = Boolean(job.monitoring) && !readOnly && (changed.length + ctx.deleted.size > 0) && (Boolean(result.stopped) || result.verification?.ok !== true || !monitorTestOk);
  const decision = phaseHold
    ? { hold: true, failures: (result.verification?.failures?.length ? result.verification.failures : [userStopped ? "you stopped the phase before it finished" : phaseUntested ? "the visitor feature test didn't run yet" : `the phase stopped before it finished (${result.stopped ?? "unknown"})`]).slice(0, 8) }
    : monitorHold
    ? { hold: true, failures: (result.verification?.failures?.length ? result.verification.failures : [`the fix stopped before it finished (${result.stopped ?? "checks didn't run"})`]).slice(0, 8) }
    : capability("safeDrafts") && !readOnly && !specMode && (changed.length || ctx.deleted.size) ? draftDecision({ startFiles, files: ctx.files, report: result.verification?.report, userStopped }) : { hold: false, failures: [] as string[] };
  let heldDraft: { draftId: string; failures: string[] } | null = null;
  if (decision.hold) {
    const draftId = fromDraftId ?? `d-${taskId}`;
    const iso = nowIso();
    await s3Drafts.put(owner, {
      draftId, projectId: job.projectId, generationId: job.generationId, kind: "failed", baseVersion, failures: decision.failures,
      changed: [...new Set([...changed, ...ctx.deleted])], prompt: (fromDraft?.prompt || job.prompt).slice(0, 500), sub: job.sub,
      createdAt: fromDraft?.createdAt ?? iso, updatedAt: iso, seq: (checkpoints?.seq ?? 0) + 1, files: ctx.files,
    });
    heldDraft = { draftId, failures: decision.failures };
  }
  // Stopped-by-user work is kept too (saved onto the version the task started from); the earlier
  // version stays one Restore away. Not saved when it's being held as a draft instead.
  if (!readOnly && !heldDraft && (changed.length || ctx.deleted.size || Object.keys(deps.patched).length)) {
    // E5: save only onto the version this task started from. If the user saved in the meantime,
    // replay this task's changes onto their latest files instead of overwriting them.
    let expected = baseVersion;
    let toSave: FileMap = ctx.files;
    for (let attempt = 0; ; attempt++) {
      try {
        version = await saveVersion(owner, job.projectId, toSave, { model: result.modelsUsed[0] ?? model.id, expectedVersion: expected });
        break;
      } catch (e) {
        if (!(e instanceof VersionConflictError) || attempt >= 3) throw e;
        const [latest, theirs] = await Promise.all([getProject(owner, job.projectId), getFiles(owner, job.projectId)]);
        const merged = mergeTaskChanges(startFiles, ctx.files, theirs);
        expected = latest.version;
        toSave = merged.files;
        mergeConflicts = merged.conflicts;
      }
    }
    if (toSave !== ctx.files) Object.assign(ctx, { files: toSave });
    if (project.name === "Untitled project" && Object.keys(startFiles).length === 0) {
      const { projectNameFromPrompt } = await import("@codaq/core");
      await renameProject(owner, job.projectId, projectNameFromPrompt(job.prompt));
    }
  }

  // The task's checkpoint has served its purpose; a draft it continued from is now applied.
  if (checkpoints) await s3Drafts.remove(owner, job.projectId, checkpointId).catch(() => undefined);
  if (fromDraftId && version !== undefined && !heldDraft) await s3Drafts.remove(owner, job.projectId, fromDraftId).catch(() => undefined);

  if (gate && version !== undefined) {
    await saveSecurityReport(owner, job.projectId, version, { ...gate, findings: gate.findings.slice(0, 50) }, { stage: "build", autoFix }).catch((e) => console.warn("security report not saved", e));
  }

  // Go-live checklist: the latest check results are saved for the version they ran on, so "is it
  // ready to go live?" is answered from real checks on the latest version, never from one passing edit.
  const checkedVersion = heldDraft ? undefined : version ?? (changed.length + ctx.deleted.size === 0 ? baseVersion : undefined);
  const vr = result.verification?.report as { skipped?: string; build?: string[]; browser?: { rendered?: boolean; pageErrors?: string[]; mobileOverflowPx?: number }; backend?: { ran?: boolean; failures?: string[] } } | undefined;
  const ranChecks = Boolean(vr && !vr.skipped);
  const prevChecks = (project as { launchChecks?: LaunchChecks }).launchChecks;
  const launchChecks: LaunchChecks | undefined =
    checkedVersion === undefined || readOnly
      ? undefined
      : ranChecks
        ? {
            version: checkedVersion,
            ...(vr!.build ? { build: vr!.build.length === 0 } : {}),
            ...(vr!.browser ? { loads: vr!.browser.rendered !== false, runtimeErrors: vr!.browser.pageErrors?.length ?? 0, mobileFits: (vr!.browser.mobileOverflowPx ?? 0) <= 2 } : {}),
            ...(qa.last ? { features: { passed: qa.last.results.filter((r) => r.works).length, total: qa.last.results.length, failing: qa.last.results.filter((r) => !r.works).map((r) => r.feature).slice(0, 5) } } : {}),
            ...(vr!.backend?.ran ? { server: !vr!.backend.failures?.length } : {}),
          }
        : version !== undefined
          ? { version } // changed without checks: nothing is verified for this version
          : prevChecks;
  if (launchChecks && launchChecks !== prevChecks) {
    await ddb
      .send(new UpdateCommand({ TableName: env.tableName, Key: keys.project(owner, job.projectId), UpdateExpression: "SET launchChecks = :c", ConditionExpression: "attribute_exists(PK)", ExpressionAttributeValues: { ":c": launchChecks } }))
      .catch((e) => console.warn("launch checks not saved", (e as Error).message));
  }
  const launch = readOnly && !launchCheck ? null : await launchStatus(job.projectId, { ...project, version: checkedVersion ?? project.version, launchChecks: launchChecks ?? prevChecks }, ctx.files).catch(() => null);

  const notes = [
    userStopped
      ? version !== undefined
        ? `You stopped this task. What it did so far is saved as version ${version}: ask Codaq to continue to finish it, or use Restore on the previous reply to undo it.`
        : "You stopped this task before it changed anything. Your project is unchanged."
      : "",
    security.blocked ? `Security: ${security.text}${autoFix ? ` Codaq tried to fix them automatically (${autoFix.rounds} round${autoFix.rounds === 1 ? "" : "s"}, free).` : ""}` : autoFix ? `Security: Codaq found and fixed ${autoFix.fixed} security problem${autoFix.fixed === 1 ? "" : "s"} automatically (free).` : "",
    businessDetails?.placeholders.length && ctx.files[BUSINESS_FILE] ? `Placeholder business details are in use (${businessDetails.placeholders.join(", ")}). Replace them from the banner above the preview, or tell Codaq the real ones.` : "",
    heal.outcome?.verdict === "revert" ? `Visual check: Codaq found ${heal.outcome.items.length} rendering problem${heal.outcome.items.length === 1 ? "" : "s"} and tried to fix ${heal.outcome.items.length === 1 ? "it" : "them"}, but didn't keep the fix because ${heal.outcome.reason}. Still to fix: ${heal.outcome.items.map((i) => i.replace(/^visual check \([^)]*\): /, "")).slice(0, 3).join("; ")}` : "",
    heldDraft
      ? `Your app still runs its last working version (version ${baseVersion}). These changes didn't pass the required checks, so Codaq kept them as a draft instead of replacing it: ${heldDraft.failures.slice(0, 3).join("; ")}. Keep fixing, apply anyway or discard it from the banner above the preview.`
      : "",
    userEdits.taken.size || userEdits.conflicts.size ? `Codaq took in your edits to ${[...userEdits.taken, ...userEdits.conflicts].join(", ")} while it worked${userEdits.conflicts.size ? ` and re-applied its own changes to ${[...userEdits.conflicts].join(", ")} on top of yours` : ""}.` : "",
    mergeConflicts.length ? `You edited ${mergeConflicts.join(", ")} while this task ran. Your version was kept and ${mergeConflicts.length === 1 ? "Codaq's change to it was" : "Codaq's changes to them were"} not applied — ask again if you still want it.` : "",
  ].filter(Boolean);
  // Problems the app already had before this task: told, not silently "fixed" or hidden.
  const preexisting = (result.verification?.report.preexisting as string[] | undefined) ?? [];
  if (preexisting.length) {
    const kinds = plainProblems(preexisting);
    notes.push(`Note: your app already had ${kinds.length === 1 ? `a problem before this request: ${kinds[0]}` : `some problems before this request: ${kinds.join(", ")}`}. This request didn't change ${kinds.length === 1 ? "it" : "them"}. Ask Codaq to fix ${kinds.length === 1 ? "it" : "them"}, or run Check project for details.`);
  }
  // Long tasks (capability "longTasks"): a part that ran out of time with work under way carries on
  // in a fresh worker from a hand-off, up to the Console's part limit, instead of stopping.
  const part = job.continuation?.part ?? 1;
  // A hard total: the limit is fixed when the task starts; if staff lower it meanwhile, the lower one applies.
  const longCfg = capability("longTasks") ? await platformConfig().catch(() => null) : null;
  const maxParts = Math.min(job.continuation?.maxParts ?? longCfg?.longTaskParts ?? 1, longCfg?.longTaskParts ?? 1);
  const prior = job.continuation?.prior ?? { chargedMicro: 0, rawMicro: 0, ms: 0 };
  const thisRaw = result.rawMicro + result.securityFix.rawMicro + router.rawMicro + wsCharge.rawMicro + review.rawMicro + media.rawMicro;
  const taskTotals = { parts: part, chargedMicro: prior.chargedMicro + settled.chargedMicro, rawMicro: prior.rawMicro + thisRaw, ms: prior.ms + (Date.now() - startedAt) };
  const withinBudget = taskTotals.chargedMicro < Math.round((longCfg?.longTaskMaxUsd ?? 15) * 1_000_000);
  let next: { generationId: string; part: number; maxParts: number; handoff: string; changed: string[]; draftId?: string; boardPlan?: PlanStep[] } | null = null;
  // A phase stopped by a model/quota error retries with backoff (below) instead of an instant next
  // part, which would just be throttled again within seconds.
  // No next part on crumbs of credit: each would reserve the little that's left and do nothing.
  const creditForPart = (settled.balanceMicro ?? 0) >= MIN_CREDIT_FOR_PART;
  const continueArgs = { enabled: maxParts > 1 && creditForPart && !(job.phase && (result.stopped === "model_error" || result.stopped === "capacity")), stopped: result.stopped, part, maxParts, agent: route.mode === "agent", readOnly, securityOnly: freeTask, progress: changed.length + ctx.deleted.size > 0, withinBudget };
  // Diagnosable: a part that stopped for time and didn't continue says which condition stopped it.
  if (result.stopped === "time" && !shouldContinue(continueArgs)) console.log(JSON.stringify({ event: "LONG_TASK_NOT_CONTINUED", generationId: job.generationId, capability: capability("longTasks"), configParts: longCfg?.longTaskParts ?? null, ...continueArgs }));
  if (shouldContinue(continueArgs)) {
    const unread = [...pendingMessages.splice(0), ...(await pollSteer().catch(() => []))].map((m) => m.text);
    next = {
      generationId: newId(),
      part: part + 1,
      maxParts,
      changed,
      ...(heldDraft ? { draftId: heldDraft.draftId } : {}),
      ...(board?.plan.length ? { boardPlan: board.plan } : {}),
      handoff: handoffText({ part, maxParts, plan: result.plan, finalText: result.finalText, changed, deleted: [...ctx.deleted], activity: activityLog, failures: [...(result.verification?.failures ?? []), ...(result.verification?.security?.failures ?? [])], unread, files: ctx.files }),
    };
    notes.unshift(`This is a big task. Everything so far is ${heldDraft ? "kept as a draft (its checks don't pass yet)" : `saved${version !== undefined ? ` (version ${version})` : ""}`}, and Codaq is carrying on with part ${next.part} of up to ${maxParts}.`);
  }
  // Out of time with nothing more to come: say so, never a bare "Done.".
  if (!next && result.stopped === "time" && !userStopped) {
    const why = part > 1 && part >= maxParts ? ` (it used all ${maxParts} parts)` : part > 1 || maxParts > 1 ? (withinBudget ? "" : " (it reached this task's credit limit)") : "";
    notes.unshift(`This task ran out of time before it was finished${why}. What it did is saved${version !== undefined ? ` as version ${version}` : ""}; ask Codaq to continue and it will pick up from there.`);
  }
  // Stopped at the task's credit budget or step limit: same honest note, so the reply isn't just
  // a half-finished sentence.
  if (!next && result.stopped === "capacity") {
    notes.unshift(`Codaq stopped this task because it reached today's spending limit for AI work. What it did is saved${version !== undefined ? ` as version ${version}` : ""}; ask Codaq to continue later and it will pick up from there.`);
  }
  if (!next && result.stopped === "model_error" && !userStopped) {
    notes.unshift(`The AI model stopped responding partway through this task, so it isn't finished. What it did is saved${version !== undefined ? ` as version ${version}` : ""}; ask Codaq to continue and it will pick up from there.`);
  }
  if (!next && (result.stopped === "budget" || result.stopped === "limit") && !userStopped) {
    notes.unshift(`This task reached its ${result.stopped === "budget" ? "credit budget" : "step limit"} before it was finished. What it did is saved${version !== undefined ? ` as version ${version}` : ""}; ask Codaq to continue and it will pick up from there.`);
  }
  // Phased build: report the phase with its real test results, then queue the next phase (auto),
  // retry this one (stopped unfinished), or offer the next one (ask after each phase).
  let phaseInfo: PhaseInfo | undefined;
  let phaseLead = "";
  let queuePhaseRun: ((followers: string[]) => Promise<unknown>) | null = null;
  if (phasePlanning) {
    const planned = parsePhases(ctx.files[PHASED_SPEC]);
    const estimate = costEstimate(planned.length, settled.balanceMicro ?? job.balanceMicro);
    const first = nextPhase(planned);
    await setPhased(job.projectId, { status: "planned", total: planned.length, ...(first ? { current: first.n } : {}) }).catch(() => undefined);
    phaseInfo = { kind: "plan", total: planned.length, phases: planned, status: phaseStatus(planned), mode: "ask", ...(first ? { next: { n: first.n, title: first.title } } : {}), estimate };
    phaseLead = `${files[PHASED_SPEC] ? "The phase plan is updated." : PHASED_ANNOUNCE} ${planned.length} phases, below. ${estimate.text} Edit the plan, or start building: each phase is tested before the next one starts.`;
  }
  if (phase && job.phase) {
    const after = parsePhases(version !== undefined ? ctx.files[PHASED_SPEC] : files[PHASED_SPEC]);
    const st = await getPhased(job.projectId).catch(() => null);
    const mode = st?.mode ?? job.phase.mode;
    const cost = await addPhaseCost(job.projectId, phase.n, settled.chargedMicro).catch(() => ({ phaseMicro: settled.chargedMicro, totalMicro: settled.chargedMicro }));
    const nx = phasePassed ? nextPhase(after) : null;
    const attempt = job.phase.attempt ?? 0;
    const unfinishedStop = !userStopped && !next && (phaseUntested || result.stopped === "time" || result.stopped === "budget" || result.stopped === "limit" || result.stopped === "model_error" || result.stopped === "capacity");
    const lowCredit = (settled.balanceMicro ?? 0) < MIN_BALANCE_TO_GENERATE;
    const base = { sub: job.sub, ownerSub: job.ownerSub, connectionId: job.connectionId, projectId: job.projectId, requestedModel: job.requestedModel, autonomy: job.autonomy, ...(job.board ? { board: true } : {}) };
    let queued: string | undefined;
    let retryNote = "";
    if (phasePassed && nx && mode === "auto" && !lowCredit && !next) {
      queued = newId();
      const id = queued;
      queuePhaseRun = (followers) => queuePhase(base, nx, { run: nx.n, mode }, followers, { generationId: id, fromGenerationId: job.generationId });
    } else if (unfinishedStop && attempt < (result.stopped === "model_error" || result.stopped === "capacity" ? MAX_PHASE_RETRIES : MAX_UNFINISHED_PHASE_RETRIES + (phaseUntested ? 2 : 0)) && !lowCredit) {
      queued = newId();
      const id = queued;
      // Waiting matters for these: the model or the spending limit needs time (the retry's own start is
      // refused while the limit holds, and is scheduled again with backoff).
      const delayMs = result.stopped === "model_error" || result.stopped === "capacity" ? retryDelayMs(attempt + 1) : 0;
      retryNote = `Codaq is retrying Phase ${phase.n} from where it got to${delayMs ? ` in ${Math.round(delayMs / 1000)} seconds` : ""} (retry ${attempt + 1} of ${result.stopped === "model_error" || result.stopped === "capacity" ? MAX_PHASE_RETRIES : MAX_UNFINISHED_PHASE_RETRIES + (phaseUntested ? 2 : 0)}).`;
      queuePhaseRun = (followers) => queuePhase(base, phase, { run: phase.n, mode, attempt: attempt + 1 }, followers, { generationId: id, fromGenerationId: job.generationId, delayMs, ...(heldDraft ? { draftId: heldDraft.draftId } : {}) });
    }
    await setPhased(job.projectId, {
      status: phasePassed && !nx ? "done" : queued ? "running" : next ? "running" : "paused",
      ...(phasePassed ? (nx ? { current: nx.n } : {}) : { current: phase.n }),
      ...(heldDraft ? { draftId: heldDraft.draftId, draftPhase: phase.n } : phasePassed ? { draftId: "", draftPhase: 0 } : {}),
    }).catch(() => undefined);
    const costLine = `Cost: $${(cost.phaseMicro / 1e6).toFixed(2)} for this phase, $${(cost.totalMicro / 1e6).toFixed(2)} for the project so far.`;
    const tests = phaseTests.map((t) => `- ${t}`).join("\n");
    if (phasePassed) {
      const then = !nx
        ? `All ${after.length} phases are built and passed their tests.`
        : queued
          ? `Starting Phase ${nx.n} of ${after.length}: ${nx.title}.`
          : lowCredit
            ? `Your credit is low, so Codaq stopped after a finished phase. Add credit, then continue with Phase ${nx.n}: ${nx.title}.`
            : `Next: Phase ${nx.n} of ${after.length}, ${nx.title}. Continue when you're ready.`;
      phaseLead = `Phase ${phase.n} of ${after.length}, ${phase.title}: passed its tests.\n${tests}\n\n${costLine} ${phaseStatus(after, queued ? nx?.n : undefined)} ${then}`;
    } else if (next) {
      phaseLead = `Phase ${phase.n} of ${phases.length}, ${phase.title}: still being built (it continues in a fresh part). ${phaseStatus(phases, phase.n)}`;
    } else {
      const kept = heldDraft ? "Your app stays on the working version from the finished phases; this phase's work is kept and the retry continues from it." : "";
      phaseLead = `Phase ${phase.n} of ${phases.length}, ${phase.title}: ${userStopped ? "stopped before it finished" : "didn't pass its tests yet"}.\n${tests}\n\n${[kept, costLine, retryNote || `Retry Phase ${phase.n} (or say "continue") when you're ready.`].filter(Boolean).join(" ")}`;
    }
    phaseInfo = {
      kind: "phase", n: phase.n, title: phase.title, passed: phasePassed, total: after.length || phases.length, phases: after.length ? after : phases,
      status: phaseStatus(after.length ? after : phases, queued ? (phasePassed ? nx?.n : phase.n) : undefined), mode,
      ...(nx ? { next: { n: nx.n, title: nx.title } } : !phasePassed ? { next: { n: phase.n, title: phase.title } } : {}),
      ...(queued ? { queued } : {}), tests: phaseTests, costMicro: cost.phaseMicro, totalMicro: cost.totalMicro,
    };
    console.log(JSON.stringify({ event: "PHASE_RESULT", projectId: job.projectId, phase: phase.n, passed: phasePassed, attempt, stopped: result.stopped ?? null, queued: queued ?? null, mode, costMicro: cost.phaseMicro, totalMicro: cost.totalMicro, generationId: job.generationId }));
  }
  // Out of time (or budget/steps) without a <summary>, the last text is a half-finished step ("Now wire…"): leave it out.
  // A model error mid-task: whatever the model wrote last is a half-finished step, never the answer
  // (a big build replied "Done." after its model call failed).
  const unfinished = ((result.stopped === "time" || result.stopped === "budget" || result.stopped === "limit") && !/<summary>/.test(result.finalText)) || result.stopped === "model_error" || result.stopped === "capacity";
  // Not ready to go live: the model's "ready to publish" / "you can now publish" lines are dropped.
  const launchSafe = (t: string) => (launch?.ready ? t : withoutLaunchClaims(t));
  const lead = launchSafe(unfinished ? "" : summaryText(result.finalText) || (userStopped ? "Stopped." : result.stopped === "time" ? "" : "Done."));
  if (launchCheck && launch && !next) {
    const open = launch.blockers.map((i) => `- ${i.label}${i.detail ? `: ${i.detail}` : ""}`);
    const owner = launch.owner.map((i) => `- ${i.label}`);
    notes.push(`**Go-live checklist.** ${launchHeadline(launch)}
${launch.ready ? `Check yourself before real users rely on it:\n${owner.join("\n")}` : `Still needed:\n${open.join("\n")}`}`);
  }
  // Verified finish: problems the final check still found are told plainly, not only in the checks panel.
  const stillFailing = capability("verifiedFinish") && !userStopped && !next ? stillFailingNote(result.verification?.ok === false ? result.verification.failures : [], lead) : null;
  // When the final check still fails, the reply leads with that, and the model's own "nothing left
  // to do" (written before the check ran) is dropped, so it can't contradict the failure note.
  const failing = result.verification?.ok === false && Boolean(stillFailing);
  const message = [phaseLead, ...(failing ? [stillFailing, withoutDoneClaims(lead), ...notes] : [lead, stillFailing, ...notes])].filter(Boolean).join("\n\n");
  // The Build Board's last word: the plan closed honestly and the summary card (a part that hands
  // off to the next one leaves the plan open; the next part carries on with it).
  if (board) {
    try {
      if (next) await board.note(`Continuing in part ${next.part} of up to ${next.maxParts}`, "Everything so far is saved; the next part picks up the plan where this one stopped.");
      else {
        const stopped = userStopped || Boolean(result.stopped && result.stopped !== "loop");
        await board.finishPlan(result.verification?.ok !== false, stopped);
        await board.summary(unfinished ? "" : launchSafe(summaryText(result.finalText)), { stopped: userStopped, limitations: [stillFailing ?? "", ...notes].filter(Boolean), ...(launch ? { launch: { ready: launch.ready, headline: launchHeadline(launch), open: launch.blockers.map((i) => i.label).slice(0, 6), owner: launch.owner.map((i) => i.label) } } : {}) });
      }
    } catch (e) {
      console.warn("board summary not sent", (e as Error).message);
    }
  }
  const resume =
    !next && !readOnly && (userStopped || result.stopped === "time" || result.stopped === "budget" || result.stopped === "limit" || result.stopped === "loop" || result.stopped === "capacity" || result.stopped === "model_error")
      ? resumeText({ plan: result.plan, finalText: result.finalText, changed, deleted: [...ctx.deleted], activity: activityLog, failures: result.verification?.failures ?? [], files: ctx.files, why: result.stopped ?? "stopped", prompt: job.prompt })
      : undefined;
  const web = hasWebEntry(ctx.files);
  const checks = {
    ...(mergeConflicts.length ? { mergeConflicts } : {}),
    ...(syncResult && (syncResult.added.length || syncResult.updated.length || syncResult.skipped.length) ? { workspaceSync: syncResult } : {}),
    ...(userStopped && version === undefined ? { savedFiles: false } : {}),
    ...(result.verification?.report.backend ? { backend: result.verification.report.backend } : {}),
    ...(media.designs.length ? { designs: media.designs } : {}),
    ...(heldDraft ? { draft: heldDraft, savedFiles: false } : {}),
    ...(userEdits.taken.size || userEdits.conflicts.size ? { liveEdits: { taken: [...userEdits.taken], conflicts: [...userEdits.conflicts] } } : {}),
    build: web
      ? { status: (result.verification?.report.build as string[] | undefined)?.length ? ("failed" as const) : ("passed" as const), errors: ((result.verification?.report.build as string[]) ?? []).slice(0, 10), warnings: 0 }
      : { status: "not-applicable" as const, errors: [], warnings: 0 },
    verification: result.verification ? { ok: result.verification.ok, failures: result.verification.failures } : undefined,
    evidence: {
      commands: ctx.evidence.commands.slice(-20),
      servers: ctx.evidence.servers,
      http: ctx.evidence.http.slice(-20),
      // Verified in a browser after the last change (not just at some point in the task).
      browserVerified: ctx.evidence.lastBrowserOk >= 0 && ctx.evidence.lastBrowserOk >= ctx.evidence.lastChange,
    },
    toolCalls: result.toolCalls,
    ...(permissions.length ? { permissions } : {}),
    ...(result.steered.length ? { steered: result.steered.length } : {}),
    autonomy: autonomous ? "auto" : "ask",
    repairRounds: result.repairRounds,
    selfCheckRounds: result.selfCheckRounds ?? 0,
    securityRounds: result.securityRounds,
    stopped: result.stopped,
    stopDetail: result.stopDetail,
    designReview: review.last ? { overall: review.last.overall, passed: review.last.passed, summary: review.last.summary } : undefined,
    visualHeal: heal.detections ? { detections: heal.detections, outcome: heal.outcome?.verdict ?? (heal.done ? "clean" : "not-run"), reason: heal.outcome?.reason } : undefined,
    businessDetails: businessDetails ?? undefined,
    featureTest: qa.last ? { results: qa.last.results.map((r) => ({ feature: r.feature, works: r.works })) } : undefined,
  };

  const iso = nowIso();
  const created = changed.filter((f) => !(f in startFiles));
  // Details → Changes: what this task changed in each file (kept apart from the generation item).
  await ddb
    .send(
      new PutCommand({
        TableName: env.tableName,
        Item: { PK: `PROJECT#${job.projectId}`, SK: `CHANGES#${job.generationId}`, type: "CHANGES", changes: taskChanges(startFiles, ctx.files, changed, [...ctx.deleted]), createdAt: iso, ttl: ttlIn(180 * 86400) },
      }),
    )
    .catch((e) => console.warn("changes not saved", (e as Error).name));
  await ddb.send(
    new PutCommand({
      TableName: env.tableName,
      Item: {
        ...keys.generation(job.projectId, iso, job.generationId),
        GSI2PK: sharded(`GEN#${iso.slice(0, 10)}`, job.generationId),
        GSI2SK: `${iso}#${job.generationId}`,
        type: "GENERATION",
        sub: job.sub,
        generationId: job.generationId,
        prompt: (job.displayPrompt ?? job.prompt).slice(0, 8000),
        message,
        files: changed,
        created,
        plan: result.plan,
        steps: activityLog.slice(0, 300),
        // The task timeline (narration, reasoning, tools with details), as the customer saw it live.
        timeline: compactTimeline(timeline),
        deletes: [...ctx.deleted],
        model: result.modelsUsed[0] ?? model.id,
        modelsUsed: result.modelsUsed,
        routeReason: route.reason,
        intent: phasePlanning ? "phase-plan" : phase ? "phase" : specMode ? "spec" : route.intent,
        ...(phaseInfo ? { phase: phaseInfo } : {}),
        mode: "agent",
        agent: "tools",
        inputTokens: result.calls.reduce((s, c) => s + c.inputTokens, 0),
        outputTokens: result.calls.reduce((s, c) => s + c.outputTokens, 0),
        chargedMicro: settled.chargedMicro,
        estimateMicro: reservedMicro,
        rawCostMicro: result.rawMicro + result.securityFix.rawMicro + wsCharge.rawMicro + review.rawMicro + media.rawMicro,
        ...(result.securityRounds ? { securityFix: { rounds: result.securityRounds, calls: result.securityFix.calls, rawMicro: result.securityFix.rawMicro, freeWorkspaceSeconds: Math.round(freeWsSeconds), stop: result.securityStop } } : {}),
        markupX: multiplierOf(rate),
        codaqMode: config.codaqMode ?? null,
        complexity: route.complexity,
        costBreakdown,
        designReview: review.last ? { overall: review.last.overall, scores: review.last.scores, passed: review.last.passed, summary: review.last.summary, runs: review.runs } : undefined,
        visualHeal: heal.detections ? { detections: heal.detections, outcome: heal.outcome?.verdict ?? (heal.done ? "clean" : "not-run"), reason: heal.outcome?.reason, items: heal.outcome?.items } : undefined,
        featureTest: qa.last ? { runs: qa.runs, tries: qa.last.tries, results: qa.last.results } : undefined,
        workspaceChargeMicro: wsCharge.chargeMicro,
        ...(media.images || media.edits || media.designs.length ? { generatedImages: media.images, imageEdits: media.edits, designs: media.designs.length, mediaChargeMicro: media.chargeMicro } : {}),
        modelCalls: result.calls.length,
        workspaceSeconds: Math.round(workspaceSeconds),
        stopped: result.stopped,
        ...(job.continuation || next ? { part, taskId: job.continuation?.taskId ?? job.generationId, taskTotals, ...(next ? { continuedAs: next.generationId } : {}) } : {}),
        version,
        security,
        checks,
        claims: unverifiedClaims(message),
        latencyMs: Date.now() - startedAt,
        createdAt: iso,
        // Unfinished (stopped, out of time, credit or steps, no next part): how to pick it up, for "continue".
        ...(resume ? { resume } : {}),
        ttl: ttlIn(365 * 86400),
      },
    }),
  );

  await addStats({
    [`intent_${route.intent}`]: 1,
    mode_agent: 1,
    agent_tool_runs: 1,
    [`model_${(result.modelsUsed[0] ?? model.id)}_count`]: 1,
    [`model_${(result.modelsUsed[0] ?? model.id)}_chargedMicro`]: settled.chargedMicro,
    agent_tool_calls: result.toolCalls,
    agent_repair_rounds: result.repairRounds,
    agent_self_checks: result.selfCheckRounds ?? 0,
    ...(result.keptBest ? { agent_kept_best: 1 } : {}),
    build_passed: checks.build.status === "passed" ? 1 : 0,
    build_failed: checks.build.status === "failed" ? 1 : 0,
    browser_verified: checks.evidence.browserVerified ? 1 : 0,
    security_scans: gateRuns.length,
    security_blocked: security.blocked ? 1 : 0,
    security_critical: security.counts.critical,
    security_high: security.counts.high,
    security_fix_rounds: result.securityRounds,
    security_fix_rawMicro: result.securityFix.rawMicro,
    ...(autoFix?.fixed ? { security_fixed: autoFix.fixed } : {}),
    unverified_claims: unverifiedClaims(message).length ? 1 : 0,
    [`stopped_${result.stopped ?? "ok"}`]: 1,
    // Long tasks: hand-offs, how multi-part tasks ended, and their whole cost and time (on the last part).
    ...(next ? { long_task_handoffs: 1 } : {}),
    ...(job.continuation || next ? { long_task_parts: 1 } : {}),
    ...(job.continuation && !next
      ? {
          [result.stopped === "time" ? "long_task_unfinished" : userStopped ? "long_task_stopped" : "long_task_finished"]: 1,
          long_task_charged_micro: taskTotals.chargedMicro,
          long_task_raw_micro: taskTotals.rawMicro,
          long_task_ms: taskTotals.ms,
          long_task_total_parts: part,
        }
      : {}),
    workspace_seconds: Math.round(workspaceSeconds),
    // Cost by model and task type, for the AI-operations cost report.
    ...Object.fromEntries(
      Object.entries(costBreakdown).flatMap(([k, v]) => {
        const key = k.replace(":", "_");
        return [[`cost_${key}_rawMicro`, v.rawMicro], [`cost_${key}_calls`, v.calls]];
      }),
    ),
    [`cost_intent_${route.intent}_${route.complexity}_rawMicro`]: result.rawMicro + wsCharge.rawMicro + review.rawMicro + media.rawMicro,
    [`cost_intent_${route.intent}_${route.complexity}_count`]: 1,
    ...(review.last ? { design_reviews: review.runs, design_review_passed: review.last.passed ? 1 : 0, design_review_score_x10: Math.round(review.last.overall * 10) } : {}),
  });

  // Everyone following this part follows the next one (read before "done" closes this part's record).
  const followers = next || queuePhaseRun ? await liveTargets(job.generationId, job.connectionId).catch(() => [job.connectionId]) : [];
  await send(job.connectionId, {
    type: "done",
    generationId: job.generationId,
    chargedMicro: settled.chargedMicro,
    balanceMicro: settled.balanceMicro,
    files: changed,
    mode: "agent",
    message: redact(message),
    security: customerSecurity(security),
    checks,
    intent: phasePlanning ? "phase-plan" : phase ? "phase" : specMode ? "spec" : route.intent,
    ...(phaseInfo ? { phase: phaseInfo } : {}),
    ...(next ? { continues: { generationId: next.generationId, part: next.part, maxParts: next.maxParts } } : phaseInfo?.queued ? { continues: { generationId: phaseInfo.queued, part: 1, maxParts: 1 } } : {}),
  });
  if (next) await startNextPart(job, { ...next, prior: { chargedMicro: taskTotals.chargedMicro, rawMicro: taskTotals.rawMicro, ms: taskTotals.ms } }, route, followers);
  else if (queuePhaseRun) await queuePhaseRun(followers);

  // What happened, for the weekly recap; the in-app notification; and the "agent run complete" email
  // (only for real build work that took a while, so a quick question doesn't send an email).
  const changedCount = changed.length + ctx.deleted.size;
  if (job.monitoring && !next) {
    await finishMonitoring({
      ownerSub: owner,
      projectId: job.projectId,
      projectName: project.name,
      ownerEmail: (await getProfile(owner).catch(() => null))?.email,
      monitoring: job.monitoring,
      version,
      ...(heldDraft ? { heldDraftId: heldDraft.draftId } : {}),
      checksPassed: result.verification?.ok === true && monitorTestOk,
      changedFiles: changedCount,
      ...(result.stopped ? { stopped: result.stopped } : {}),
      summary: summaryText(result.finalText).replace(/\s+\n/g, "\n").slice(0, 1200),
      checks: monitoringChecks(result.verification ?? undefined, qa.last, monitorTestOk ? undefined : "The visitor test didn't pass on the final version"),
      chargedMicro: settled.chargedMicro,
    }).catch((e) => console.warn("monitoring result not recorded", (e as Error).message));
    return;
  }
  if (!userStopped && route.mode === "agent") {
    await recordActivity({ sub: job.sub, kind: "agent_task", projectId: job.projectId, projectName: project.name, workspaceId: (project as { workspaceId?: string }).workspaceId, detail: job.prompt.slice(0, 200), count: changedCount });
    if (changedCount > 0) {
      const url = `/workspace?p=${job.projectId}`;
      // Build updates live in the editor (and the optional email below), not in the notification bell.
      const runSeconds = (Date.now() - startedAt) / 1000;
      if (!next && runSeconds >= 60 && profile?.email && mayEmail((profile as { notificationPrefs?: object }).notificationPrefs, "agentRun")) {
        const links = emailLinks();
        await sendEmail({
          to: profile.email,
          content: buildComplete({ projectName: project.name, projectUrl: `${links.appUrl}${url}`, summary: plainToolNames((result.finalText || "").replace(/<\/?summary>/g, "").trim()).slice(0, 600) || undefined, preferencesUrl: `${links.appUrl}/settings?tab=notifications` }, links),
          category: "noreply",
          idempotencyKey: `run#${job.generationId}`,
        }).catch((e) => console.warn("run-complete email failed", e));
      }
    }
  }
}

/**
 * A new project whose request fits a tested starter app: tell the agent which one, so it customizes
 * that instead of starting from scratch. (Kept out of the user's visible message.)
 */
export function withTemplateHint(prompt: string, files: Record<string, string>, intent: string): string {
  const substantial = Object.values(files).filter((c) => c.trim().length > 200).length;
  if (intent !== "build" || substantial > 2) return prompt;
  const t = matchTemplate(prompt);
  if (!t) return prompt;
  return `${prompt}\n\n[Codaq note: this request fits the tested "${t.title}" starter (template id ${t.id}). Start with use_template("${t.id}") and customize it to this request, rather than writing it from scratch.]`;
}

/**
 * One plain line for the activity feed: what the step did, in words a non-developer follows
 * ("Writing App.jsx", "Installing packages"), never raw commands or paths deep in the tree.
 */
export function activityLine(tool: string, summary: string | undefined, labels: Record<string, string>): string {
  const label = labels[tool] ?? tool.replace(/_/g, " ");
  const s = (summary ?? "").trim();
  const file = (prefix: string) => {
    const path = s.startsWith(prefix) ? s.slice(prefix.length).trim() : "";
    const name = path.split("/").pop();
    return name ? `${label} ${name}` : label;
  };
  switch (tool) {
    case "write_file":
      return file("write ");
    case "edit_file":
      return file("edit ");
    case "read_file":
      return file("read ");
    case "delete_file":
      return file("delete ");
    case "run_command": {
      const cmd = s.replace(/^\$\s*/, "");
      if (/^(npm|pnpm|yarn)\s+(i|install|add|ci)\b|^pip3?\s+install\b/.test(cmd)) return "Installing packages";
      if (/\b(test|vitest|jest|pytest)\b/.test(cmd)) return "Running the tests";
      if (/\b(build|tsc|vite build)\b/.test(cmd)) return "Building the app";
      if (/\b(lint|eslint)\b/.test(cmd)) return "Checking the code";
      return "Running a command";
    }
    case "find_images": {
      const q = s.replace(/^find images:\s*/, "").replace(/\s*\(.*\)$/, "");
      return q ? `${label}: ${q.slice(0, 40)}` : label;
    }
    default:
      return label;
  }
}

/** The model doesn't know today's date: sample content (issue lines, bylines, bookings) uses it. */
/**
 * The generation record for a task that crashed after saving partial work, so the chat shows what
 * happened and "continue" can pick it up (the normal record is written at the end of a task).
 */
async function recordInterruptedTask(t: {
  job: AgentJob;
  version: number;
  message: string;
  changed: string[];
  created: string[];
  deleted: string[];
  steps: string[];
  timeline: ReturnType<typeof compactTimeline>;
  model: string;
  intent: string;
  chargedMicro: number;
  latencyMs: number;
  resume: string;
}): Promise<void> {
  const iso = nowIso();
  await ddb.send(
    new PutCommand({
      TableName: env.tableName,
      Item: {
        ...keys.generation(t.job.projectId, iso, t.job.generationId),
        GSI2PK: sharded(`GEN#${iso.slice(0, 10)}`, t.job.generationId),
        GSI2SK: `${iso}#${t.job.generationId}`,
        type: "GENERATION",
        sub: t.job.sub,
        generationId: t.job.generationId,
        prompt: (t.job.displayPrompt ?? t.job.prompt).slice(0, 8000),
        message: t.message,
        files: t.changed,
        created: t.created,
        deletes: t.deleted,
        plan: [],
        steps: t.steps.slice(0, 300),
        timeline: t.timeline,
        model: t.model,
        intent: t.intent,
        mode: "agent",
        agent: "tools",
        chargedMicro: t.chargedMicro,
        version: t.version,
        stopped: "error",
        resume: t.resume,
        latencyMs: t.latencyMs,
        createdAt: iso,
        ttl: ttlIn(365 * 86400),
      },
    }),
  );
}

/** A summary without the lines that say nothing is left to do (used when a final check failed). */
export function withoutDoneClaims(summary: string): string {
  return summary
    .split("\n")
    .filter((l) => !/^\s*(?:[-*]\s*)?(?:\*\*)?\s*(?:still to do|left to do|remaining|known issues)?:?\s*(?:\*\*)?\s*(?:none|nothing)\b/i.test(l) && !/\b(?:everything|all (?:four |the )?(?:screens|features|pages|roles))\b[^.]*\b(?:fully (?:working|functional)|working end[- ]to[- ]end|complete and working)\b/i.test(l))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function withToday(text: string, now = new Date()): string {
  const day = now.toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
  return `${text}\n\n[Codaq note: today is ${day} (${now.toISOString().slice(0, 10)}). Date sample content around today, never years in the past.]`;
}

/** The owner's project rules ("steering"): standing instructions for every task in this project. */
export function withRules(rules: string | undefined, text: string): string {
  const r = (rules ?? "").trim();
  if (!r) return text;
  return `[Project rules from the owner: follow them in everything you do here, unless the latest message says otherwise]\n${r.slice(0, 4000)}\n[End of project rules]\n\n${text}`;
}


/**
 * Long tasks: queues the next part (a fresh worker with the full time limit) and moves every
 * editor that followed this part onto it, so the user sees it carry on without doing anything.
 */
async function startNextPart(job: AgentJob, next: { generationId: string; part: number; maxParts: number; handoff: string; changed: string[]; draftId?: string; boardPlan?: PlanStep[]; prior: { chargedMicro: number; rawMicro: number; ms: number } }, route: RouteDecision, followers: string[]) {
  const continuation: Continuation = { part: next.part, taskId: job.continuation?.taskId ?? job.generationId, route: `${route.intent} ${route.complexity}`, handoff: next.handoff, recent: [...new Set([...next.changed, ...(job.continuation?.recent ?? [])])].slice(0, 80), maxParts: next.maxParts, from: job.generationId, prior: next.prior, ...(next.draftId ? { draftId: next.draftId } : {}), ...(next.boardPlan?.length ? { boardPlan: next.boardPlan } : {}) };
  const nextJob = { sub: job.sub, ownerSub: job.ownerSub, connectionId: job.connectionId, generationId: next.generationId, projectId: job.projectId, prompt: job.prompt, model: job.requestedModel ?? "auto", autonomy: job.autonomy, continuation, ...(job.spec ? { specOnly: true } : {}), ...(job.specTask ? { specTask: true } : {}), ...(job.board ? { board: true } : {}), ...(job.displayPrompt ? { displayPrompt: job.displayPrompt } : {}), ...(job.phase ? { phase: job.phase } : {}), ...(job.phasePlan ? { phasePlan: job.phasePlan } : {}) };
  try {
    await startLive({ generationId: next.generationId, projectId: job.projectId, sub: job.sub, prompt: job.displayPrompt ?? job.prompt, connectionId: job.connectionId, alsoConnections: followers });
    await lambda.send(new InvokeCommand({ FunctionName: env.required("AWS_LAMBDA_FUNCTION_NAME"), InvocationType: "Event", Payload: Buffer.from(JSON.stringify(nextJob)) }));
  } catch (e) {
    console.error("next part not started", { generationId: job.generationId, err: e });
    for (const c of new Set([job.connectionId, ...followers])) await sendTo(c, { type: "notice", generationId: job.generationId, message: "Codaq couldn't start the next part on its own. Ask it to continue and it will pick up from the saved version." });
    return;
  }
  console.log(JSON.stringify({ event: "LONG_TASK_NEXT_PART", taskId: continuation.taskId, from: job.generationId, to: next.generationId, part: next.part, maxParts: next.maxParts }));
  const resume = { type: "resume" as const, generationId: next.generationId, projectId: job.projectId, prompt: job.displayPrompt ?? job.prompt, startedAt: new Date().toISOString(), mode: "agent" as const, stage: "routing", transcript: "", pending: [] };
  for (const c of new Set([job.connectionId, ...followers])) await sendTo(c, resume);
}

/** The checks a Monitoring Agent fix went through, in plain words, for the incident and the email. */
export function monitoringChecks(v: Verification | undefined, featureTest: FeatureTestReport | null, problem?: string): string[] {
  if (!v) return ["The checks didn't run."];
  const r = v.report as { skipped?: string; build?: string[]; browser?: { rendered?: boolean; pageErrors?: string[] }; backend?: { ran?: boolean; failures?: string[] } };
  const out: string[] = [];
  if (r.skipped) out.push(`Checks skipped: ${r.skipped}.`);
  if (r.build) out.push(r.build.length ? `Build: failed (${r.build[0]})` : "Build: passed");
  if (r.browser) out.push(r.browser.rendered === false ? "The app came up blank in a browser" : r.browser.pageErrors?.length ? `Opens in a browser with ${r.browser.pageErrors.length} error${r.browser.pageErrors.length === 1 ? "" : "s"}` : "Opens in a browser with no errors");
  if (featureTest?.results.length) {
    const ok = featureTest.results.filter((x) => x.works).length;
    out.push(`Used like a visitor: ${ok} of ${featureTest.results.length} features work`);
  }
  if (r.backend?.ran) out.push(r.backend.failures?.length ? `Server: ${r.backend.failures[0]}` : "Server: starts and responds");
  if (!v.ok && v.failures.length) out.push(`Still failing: ${v.failures[0]}`);
  if (problem) out.push(problem);
  return out;
}

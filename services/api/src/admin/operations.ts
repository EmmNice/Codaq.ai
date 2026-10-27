/** Overview, AI operations, agent monitoring and runtime (code runner) for the staff console. */
import { CloudWatchLogsClient, FilterLogEventsCommand, GetLogEventsCommand } from "@aws-sdk/client-cloudwatch-logs";
import { GetCommand, QueryCommand } from "@aws-sdk/lib-dynamodb";
import { MODELS, RUNNER_LIMITS, ROUTER_MODEL, SELECTABLE_MODELS, type ModelId } from "@codaq/core";
import { ddb, today } from "../lib/db.js";
import { env } from "../lib/env.js";
import { HttpError } from "../lib/http.js";
import { getDayStats } from "../lib/ledger.js";
import { platformConfig, spendCaps } from "../lib/platform-config.js";
import { ACTIVE_RUNS, finishRun, getRun } from "../runner/runs.js";
import { dailyCounters, globalCounters, isDay, page, rate, staffAudit } from "./common.js";
import { queryShards, shardPartitions } from "../lib/shards.js";
import type { Staff } from "./rbac.js";
import { activeRegression } from "./regression.js";
import { alarmStates, customerTotals } from "./platform.js";

/** Counts every matching item across all pages. */
async function countAll(input: Omit<import("@aws-sdk/lib-dynamodb").QueryCommandInput, "TableName" | "Select">): Promise<number> {
  let n = 0;
  let start: Record<string, unknown> | undefined;
  do {
    const r = await ddb.send(new QueryCommand({ TableName: env.tableName, ...input, Select: "COUNT", ExclusiveStartKey: start }));
    n += r.Count ?? 0;
    start = r.LastEvaluatedKey;
  } while (start);
  return n;
}

const logs = new CloudWatchLogsClient({});

// ───────────────────────── Overview ─────────────────────────

export async function overview() {
  const [g, { daily, total }, todayStats, caps, config, activeRuns, openFraud, alarms, customers] = await Promise.all([
    globalCounters(),
    dailyCounters(30),
    getDayStats(),
    spendCaps(),
    platformConfig(),
    Promise.all(shardPartitions(ACTIVE_RUNS).map((pk) => countAll({ IndexName: "GSI1", KeyConditionExpression: "GSI1PK = :pk", ExpressionAttributeValues: { ":pk": pk } }))).then((n) => n.reduce((a, b) => a + b, 0)),
    // Every alert, not just the oldest page: a filter applies after a page is read.
    countAll({ KeyConditionExpression: "PK = :pk", FilterExpression: "#s = :o", ExpressionAttributeNames: { "#s": "status" }, ExpressionAttributeValues: { ":pk": "FRAUD", ":o": "OPEN" } }),
    alarmStates(),
    customerTotals(),
  ]);
  const raw = g.rawCostMicro ?? 0;
  const charged = g.chargedMicro ?? 0;
  const builds = (total.build_passed ?? 0) + (total.build_failed ?? 0);
  return {
    // Accounts that exist now. The all-time sign-up counter also includes deleted accounts.
    users: {
      total: customers.counted,
      complete: customers.complete,
      closing: customers.byStatus.PENDING_DELETION ?? 0,
      everSignedUp: g.totalUsers ?? 0,
      signups30d: total.signups ?? null,
      byPlan: customers.byPlan,
    },
    revenue: { totalMicro: g.revenueMicro ?? 0, last30dMicro: total.revenueMicro ?? 0, invoices30d: total.invoices_paid ?? 0 },
    ai: {
      rawCostMicro: raw,
      chargedMicro: charged,
      last30dRawMicro: total.rawCostMicro ?? 0,
      last30dChargedMicro: total.chargedMicro ?? 0,
      grossMarginPct: charged > 0 ? Math.round(((charged - raw) / charged) * 1000) / 10 : null,
      shortfallMicro: g.shortfallMicro ?? 0,
      freeTierRawMicro: g.freeRawCostMicro ?? 0,
      last30dFreeRawMicro: total.freeRawCostMicro ?? 0,
      outstandingCreditMicro: customers.outstandingCreditMicro,
      creditsGrantedMicro: g.creditsGrantedMicro ?? 0,
    },
    agent: {
      requests30d: (total.mode_chat ?? 0) + (total.mode_agent ?? 0),
      builds30d: builds,
      buildSuccessPct: rate(total.build_passed ?? 0, builds),
      // Every failed AI task: chat stream errors, agent crashes, and workers stopped by a timeout.
      modelErrors30d: (total.model_errors ?? 0) + (total.agent_errors ?? 0) + (total.worker_failures ?? 0),
      errors30d: { model: total.model_errors ?? 0, agent: total.agent_errors ?? 0, worker: total.worker_failures ?? 0 },
      agentRefusedFree30d: total.agent_refused_free ?? 0,
    },
    health: {
      stage: env.stage,
      generationPaused: (todayStats.rawCostMicro ?? 0) >= caps.globalMicro || !config.features.generation,
      featuresOff: Object.entries(config.features).filter(([, on]) => !on).map(([f]) => f),
      todayRawMicro: todayStats.rawCostMicro ?? 0,
      globalCapMicro: caps.globalMicro,
      todayFreeRawMicro: todayStats.freeRawCostMicro ?? 0,
      freeCapMicro: caps.freeMicro,
      activeRuns,
      openFraudAlerts: openFraud,
      alarms: [...alarms],
      alarmsUnavailable: Boolean(alarms.unavailable),
    },
    daily: daily.map((d) => ({
      day: d.day,
      rawCostMicro: d.rawCostMicro ?? 0,
      chargedMicro: d.chargedMicro ?? 0,
      revenueMicro: d.revenueMicro ?? 0,
      generations: d.generations ?? 0,
      buildPassed: d.build_passed ?? 0,
      buildFailed: d.build_failed ?? 0,
    })),
  };
}

// ───────────────────────── AI operations ─────────────────────────

export async function aiOperations() {
  const [{ total }, config] = await Promise.all([dailyCounters(30), platformConfig()]);
  const models = [...SELECTABLE_MODELS, MODELS[ROUTER_MODEL]].map((m) => {
    const n = total[`model_${m.id}_count`] ?? 0;
    return {
      id: m.id,
      label: m.label,
      provider: m.provider,
      tier: m.tier,
      bedrockModelId: m.bedrockModelId,
      selectable: m.selectable,
      enabled: !config.disabledModels.includes(m.id as ModelId),
      // Prices per million tokens (what we pay AWS; customers pay 3x).
      inputUsdPerM: (m.pricing.input * 1_000_000) / 1e9,
      outputUsdPerM: (m.pricing.output * 1_000_000) / 1e9,
      maxOutputTokens: m.maxOutputTokens,
      requests30d: n,
      avgLatencyMs: n ? Math.round((total[`model_${m.id}_latencyMs`] ?? 0) / n) : null,
      chargedMicro30d: total[`model_${m.id}_chargedMicro`] ?? 0,
      outputTokens30d: total[`model_${m.id}_outputTokens`] ?? 0,
      errors30d: total[`model_${m.id}_errors`] ?? 0,
    };
  });
  const intents = ["conversation", "question", "clarify", "build", "change"].map((i) => ({ intent: i, count: total[`intent_${i}`] ?? 0 }));
  return {
    models,
    routing: {
      intents,
      chat: total.mode_chat ?? 0,
      agent: total.mode_agent ?? 0,
      fallbacks: total.fallbacks ?? 0,
      routerModel: MODELS[ROUTER_MODEL].label,
      autoTable: "Chat: Haiku (light/standard), Sonnet (heavy) · Agent: Haiku (light), Sonnet (standard/heavy) · Fallback: Haiku → Nova Pro",
    },
    quality: {
      buildPassed: total.build_passed ?? 0,
      buildFailed: total.build_failed ?? 0,
      securityHighFindings: total.security_high ?? 0,
      repliesWithUnverifiedClaims: total.unverified_claims ?? 0,
      stoppedForBalance: total.stopped_balance ?? 0,
      stoppedAtLengthLimit: total.stopped_limit ?? 0,
    },
    // Long tasks (capability longTasks): multi-part tasks over the last 30 days.
    longTasks: {
      handoffs: total.long_task_handoffs ?? 0,
      finished: total.long_task_finished ?? 0,
      unfinished: total.long_task_unfinished ?? 0,
      stopped: total.long_task_stopped ?? 0,
      parts: total.long_task_total_parts ?? 0,
      chargedMicro: total.long_task_charged_micro ?? 0,
      rawMicro: total.long_task_raw_micro ?? 0,
      ms: total.long_task_ms ?? 0,
      agentErrors: total.agent_errors ?? 0,
      timeStops: total.stopped_time ?? 0,
    },
  };
}

/** Agent eval runs written by services/api/eval (newest first). */
export async function evalRuns() {
  const res = await page({ KeyConditionExpression: "PK = :pk", ExpressionAttributeValues: { ":pk": `EVAL#${env.stage}` }, ScanIndexForward: false, Limit: 20 });
  return { runs: res.items.map(({ PK, SK, ...r }) => r), active: await activeRegression().catch(() => null) };
}

// ───────────────────────── Agent monitoring ─────────────────────────

export async function listGenerations(day: string | undefined, cursor?: string) {
  const d = isDay(day) ? day! : today();
  const res = await queryShards({ index: "GSI2", base: `GEN#${d}`, limit: 50, cursor });
  return {
    day: d,
    generations: res.items.map((g) => ({
      key: `${g.PK}|${g.SK}`,
      generationId: g.generationId,
      projectId: String(g.PK).replace("PROJECT#", ""),
      sub: g.sub,
      prompt: String(g.prompt ?? "").slice(0, 200),
      intent: g.intent,
      mode: g.mode,
      model: g.model,
      files: (g.files ?? []).length,
      build: g.checks?.build?.status ?? null,
      securityHigh: g.security?.summary?.high ?? 0,
      claims: (g.claims ?? []).length,
      stopped: g.stopped ?? null,
      latencyMs: g.latencyMs ?? null,
      chargedMicro: g.chargedMicro,
      createdAt: g.createdAt,
    })),
    cursor: res.cursor,
  };
}

export async function generationDetail(key: string) {
  const [PK, SK] = key.split("|");
  if (!PK?.startsWith("PROJECT#") || !SK?.startsWith("GEN#")) throw new HttpError(400, "INVALID_KEY");
  const res = await ddb.send(new GetCommand({ TableName: env.tableName, Key: { PK, SK } }));
  if (!res.Item) throw new HttpError(404, "NOT_FOUND");
  const g = res.Item;
  return {
    generation: {
      generationId: g.generationId,
      projectId: PK.replace("PROJECT#", ""),
      sub: g.sub,
      prompt: g.prompt,
      message: g.message,
      plan: g.plan ?? [],
      files: g.files ?? [],
      created: g.created ?? [],
      deletes: g.deletes ?? [],
      intent: g.intent,
      mode: g.mode,
      model: g.model,
      routeReason: g.routeReason,
      inputTokens: g.inputTokens,
      outputTokens: g.outputTokens,
      chargedMicro: g.chargedMicro,
      estimateMicro: g.estimateMicro ?? null,
      rawCostMicro: g.rawCostMicro ?? null,
      markupX: g.markupX ?? null,
      workspaceChargeMicro: g.workspaceChargeMicro ?? 0,
      workspaceSeconds: g.workspaceSeconds ?? 0,
      modelCalls: g.modelCalls ?? null,
      modelsUsed: g.modelsUsed ?? [g.model],
      stopped: g.stopped,
      version: g.version,
      checks: g.checks ?? null,
      security: g.security ?? null,
      claims: g.claims ?? [],
      latencyMs: g.latencyMs,
      createdAt: g.createdAt,
    },
  };
}

/** Functions whose logs staff may read. Customer code output is only in the runner group. */
const LOG_FUNCTIONS = ["worker", "app", "wsmessage", "signup", "publish", "deploy", "billing", "billingwebhook", "renewals", "runnerapi", "runnerreaper", "sweeper"] as const;

export async function recentLogs(fn: string | undefined, level: string | undefined, hours: number) {
  const name = (LOG_FUNCTIONS as readonly string[]).includes(fn ?? "") ? fn! : "worker";
  const pattern = level === "all" ? undefined : level === "warn" ? "?WARN ?ERROR" : "ERROR";
  const res = await logs
    .send(
      new FilterLogEventsCommand({
        logGroupName: `/aws/lambda/codaq-${env.stage}-${name}`,
        startTime: Date.now() - Math.min(Math.max(hours, 1), 72) * 3_600_000,
        filterPattern: pattern,
        limit: 100,
      }),
    )
    .catch((e) => {
      if ((e as { name?: string }).name === "ResourceNotFoundException") return { events: [] };
      throw e;
    });
  return {
    function: name,
    functions: LOG_FUNCTIONS,
    events: (res.events ?? []).slice(-100).reverse().map((e) => ({ time: new Date(e.timestamp ?? 0).toISOString(), message: (e.message ?? "").slice(0, 2000) })),
  };
}

// ───────────────────────── Runtime & previews ─────────────────────────

export async function listRuns(scope: string | undefined, cursor?: string) {
  const res =
    scope === "active"
      ? await queryShards({ index: "GSI1", base: ACTIVE_RUNS, limit: 100, cursor })
      : await queryShards({ index: "GSI2", base: "RUNS", limit: 50, cursor });
  const { total } = await dailyCounters(30);
  return {
    runs: res.items.map((r) => ({
      runId: r.runId,
      sub: r.sub,
      projectId: r.projectId,
      language: r.language,
      status: r.status,
      startedAt: r.startedAt,
      lastActivityAt: r.lastActivityAt,
      maxEndsAt: r.maxEndsAt,
      stoppedAt: r.stoppedAt,
      stopReason: r.stopReason,
      minutes: r.minutes,
      chargedMicro: r.chargedMicro,
    })),
    cursor: res.cursor,
    limits: { ...RUNNER_LIMITS, cpu: "0.25 vCPU", memory: "512 MB", architecture: "ARM64 (Fargate)" },
    last30d: {
      finished: total.runs_finished ?? 0,
      autoStopped: total.runs_auto_stopped ?? 0,
      failed: (total.runs_failed ?? 0) + (total.runs_start_failed ?? 0),
      minutes: total.run_minutes ?? 0,
      byLanguage: { python: total.runs_python ?? 0, node: total.runs_node ?? 0, go: total.runs_go ?? 0 },
    },
  };
}

export async function runLogs(sub: string, runId: string) {
  const run = await getRun(sub, runId);
  if (!run) throw new HttpError(404, "RUN_NOT_FOUND");
  const taskId = run.taskArn.split("/").pop();
  const res = await logs
    .send(new GetLogEventsCommand({ logGroupName: env.runnerLogGroup, logStreamName: `${run.language}/app/${taskId}`, startFromHead: false, limit: 200 }))
    .catch(() => ({ events: [] }));
  return { run, logs: (res.events ?? []).map((e) => ({ time: new Date(e.timestamp ?? 0).toISOString(), message: (e.message ?? "").slice(0, 2000) })) };
}

export async function stopRun(staff: Staff, sub: string, runId: string, reason: string) {
  const run = await getRun(sub, runId);
  if (!run) throw new HttpError(404, "RUN_NOT_FOUND");
  if (!["STARTING", "RUNNING"].includes(run.status)) throw new HttpError(409, "RUN_NOT_ACTIVE", "This run has already stopped.");
  const stopped = await finishRun(run, `stopped by staff: ${reason}`.slice(0, 200));
  await staffAudit(staff, "STOP_RUN", `${sub}/${runId}`, { reason, projectId: run.projectId, minutes: stopped.minutes });
  return { run: stopped };
}


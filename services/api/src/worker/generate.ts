import {
  BedrockRuntimeClient,
  ConverseCommand,
  ConverseStreamCommand,
  type Message,
} from "@aws-sdk/client-bedrock-runtime";
import { GetCommand, PutCommand } from "@aws-sdk/lib-dynamodb";
import {
  affordableOutputTokens,
  computeCharge,
  decideRoute,
  estimateTokens,
  getModel,
  keys,
  maxChargeForCall,
  MIN_BALANCE_TO_GENERATE,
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
  type ModelId,
  type ModelSpec,
} from "@codaq/core";
import { vetDependencies } from "../agent/packages.js";
import { AGENT_SYSTEM_PROMPT, CHAT_SYSTEM_PROMPT, parseAgentOutput, projectContext } from "../agent/prompt.js";
import { ddb, nowIso, ttlIn } from "../lib/db.js";
import { env } from "../lib/env.js";
import {
  AccountBlockedError,
  getDayStats,
  getProfile,
  InsufficientBalanceError,
  recordMetered,
  reserve,
  settle,
  TooManyConcurrentError,
} from "../lib/ledger.js";
import { getFiles, getProject, renameProject, saveVersion, validatePath } from "../lib/projects.js";
import { send } from "../lib/ws.js";
import { resolveBilledUsage } from "./usage.js";

const bedrock = new BedrockRuntimeClient({ maxAttempts: 2 });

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
const FALLBACK_MODELS: ModelId[] = ["claude-haiku-4-5", "nova-pro"];
const UNAVAILABLE_ERRORS = ["ResourceNotFoundException", "AccessDeniedException", "ServiceUnavailableException", "ModelNotReadyException"];
const FLUSH_MS = 80;
const CANCEL_CHECK_MS = 1500;

export interface GenerateJob {
  sub: string;
  connectionId: string;
  generationId: string;
  projectId: string;
  prompt: string;
  model: string; // "auto" or a ModelId
  /** Set for automatic/user "fix this error" requests: always agent mode. */
  fix?: boolean;
}

export const cancelKey = (generationId: string) => ({ PK: `CANCEL#${generationId}`, SK: "CANCEL" });

async function isCancelled(generationId: string): Promise<boolean> {
  const r = await ddb.send(new GetCommand({ TableName: env.tableName, Key: cancelKey(generationId) }));
  return Boolean(r.Item);
}

/**
 * Intent classification with Nova Micro (~$0.00002 per call). It sees only the latest message
 * and whether the project has files — never earlier instructions — so nothing can override what
 * the user just asked. Failure is fine: the heuristic in @codaq/core takes over.
 */
async function classify(prompt: string, hasFiles: boolean): Promise<{ text: string | null; charge: ChargeBreakdown | null }> {
  const router = MODELS[ROUTER_MODEL];
  try {
    const res = await bedrock.send(
      new ConverseCommand({
        modelId: router.bedrockModelId,
        system: [{ text: INTENT_SYSTEM_PROMPT }],
        messages: [{ role: "user", content: [{ text: `Project has files: ${hasFiles ? "yes" : "no"}\nLatest message: ${prompt.slice(0, 2000)}` }] }],
        inferenceConfig: { maxTokens: ROUTER_MAX_TOKENS, temperature: 0 },
      }),
      { abortSignal: AbortSignal.timeout(4000) },
    );
    const usage = { inputTokens: res.usage?.inputTokens ?? 0, outputTokens: res.usage?.outputTokens ?? 0 };
    return {
      text: res.output?.message?.content?.[0]?.text ?? null,
      charge: computeCharge(usage, router.pricing),
    };
  } catch (e) {
    console.warn("router failed, using heuristic", e);
    return { text: null, charge: null };
  }
}

function fail(job: GenerateJob, code: string, message: string, balanceMicro?: number) {
  return send(job.connectionId, { type: "error", generationId: job.generationId, code, message, balanceMicro });
}

/** Entry point: any unexpected failure still reaches the user (and any held credit is swept back). */
export async function main(job: GenerateJob): Promise<void> {
  try {
    await run(job);
  } catch (e) {
    console.error("generation crashed", { generationId: job.generationId, e });
    await fail(job, "INTERNAL", "Something went wrong. Any unused credit is returned automatically within 30 minutes.");
  }
}

async function run(job: GenerateJob): Promise<void> {
  const profile = await getProfile(job.sub);
  if (!profile) return void (await fail(job, "NO_PROFILE", "Account not found."));
  if (profile.status !== "ACTIVE") {
    return void (await fail(job, "ACCOUNT_BLOCKED", `Your account is paused. Contact ${env.supportEmail}.`));
  }
  if (profile.balanceMicro < MIN_BALANCE_TO_GENERATE) {
    return void (await fail(job, "INSUFFICIENT_BALANCE", "You're out of credits. Upgrade your plan to keep building.", profile.balanceMicro));
  }

  // Platform kill-switches: hard daily caps on raw AWS spend protect against runaway cost.
  const day = await getDayStats();
  if ((day.rawCostMicro ?? 0) >= env.globalDailyRawCapMicro) {
    console.error("GLOBAL DAILY SPEND CAP HIT", day);
    return void (await fail(job, "CAPACITY", "Codaq is at capacity right now. Please try again later."));
  }
  if (profile.plan === "FREE" && (day.freeRawCostMicro ?? 0) >= env.freeDailyRawCapMicro) {
    return void (await fail(job, "FREE_CAPACITY", "Free capacity for today is used up. Upgrade for priority access."));
  }

  const [project, files] = await Promise.all([getProject(job.sub, job.projectId), getFiles(job.sub, job.projectId)]);

  // 1) Route
  await send(job.connectionId, { type: "status", generationId: job.generationId, stage: "routing" });
  // Intent is classified for every message (even with a pinned model): the model choice says
  // nothing about whether the user wants code written.
  const fileCount = Object.keys(files).length;
  const c = job.fix ? { text: "change standard", charge: null } : await classify(job.prompt, fileCount > 0);
  const routerCharge: ChargeBreakdown | null = c.charge;
  const route = decideRoute({ requestedModel: job.model, classifierOutput: c.text, prompt: job.prompt, fileCount });
  const chat = route.mode === "chat";
  let model: ModelSpec = getModel(route.model);
  console.log(JSON.stringify({ generationId: job.generationId, intent: route.intent, mode: route.mode, model: model.id, reason: route.reason, classifier: c.text }));

  // 2) Size the call to what the user can afford, then reserve the worst case atomically.
  const systemPrompt = chat ? CHAT_SYSTEM_PROMPT : AGENT_SYSTEM_PROMPT;
  const context = chat ? projectContext(files, route.intent === "question" ? CHAT_CONTEXT_CHARS : 0) : projectContext(files);
  const userText = `${context}\n\n---\nLatest message from the user:\n${job.prompt}`;
  const inputEstimate = Math.ceil((estimateTokens(systemPrompt) + estimateTokens(userText)) * 1.15) + 50;
  const routerMicro = routerCharge?.userChargeMicro ?? 0;
  const spendable = profile.balanceMicro - routerMicro;
  const outputCap = chat ? CHAT_MAX_OUTPUT_TOKENS : model.maxOutputTokens;
  const minOutput = chat ? 200 : MIN_OUTPUT_TOKENS;
  const maxOut = Math.min(outputCap, affordableOutputTokens(model, inputEstimate, spendable));
  if (maxOut < minOutput) {
    return void (await fail(
      job,
      "INSUFFICIENT_BALANCE",
      `Not enough credit for ${model.label} on this project. Try a lighter model or upgrade your plan.`,
      profile.balanceMicro,
    ));
  }
  const reservedMicro = maxChargeForCall(model, inputEstimate, maxOut) + routerMicro;

  try {
    await reserve({
      sub: job.sub,
      amountMicro: Math.min(reservedMicro, profile.balanceMicro),
      minBalanceMicro: MIN_BALANCE_TO_GENERATE,
      generationId: job.generationId,
      projectId: job.projectId,
      modelId: model.id,
    });
  } catch (e) {
    if (e instanceof InsufficientBalanceError) {
      return void (await fail(job, "INSUFFICIENT_BALANCE", "You're out of credits. Upgrade your plan to keep building.", e.balanceMicro));
    }
    if (e instanceof TooManyConcurrentError) {
      return void (await fail(job, "TOO_MANY_CONCURRENT", "Another generation is still running. Wait for it to finish."));
    }
    if (e instanceof AccountBlockedError) return void (await fail(job, "ACCOUNT_BLOCKED", "Your account is paused."));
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
  let meter = new StreamMeter(model, inputEstimate, reserved - routerMicro);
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
    if (!alive) {
      clientGone = true;
      stopped = "user";
      abort.abort();
    }
  };

  try {
    const messages: Message[] = [{ role: "user", content: [{ text: userText }] }];
    const open = (m: ModelSpec, maxTokens: number) =>
      bedrock.send(
        new ConverseStreamCommand({
          modelId: m.bedrockModelId,
          system: [{ text: systemPrompt }],
          messages,
          inferenceConfig: { maxTokens, temperature: 0.3 },
        }),
        { abortSignal: abort.signal },
      );
    let res;
    // Model unavailable (no access / regional outage) before any tokens: on Auto, step down
    // through cheaper models. Only cheaper ones, so the reservation for the first model covers it.
    const fallbacks = FALLBACK_MODELS.map(getModel).filter(
      (f) => f.id !== model.id && f.pricing.input <= model.pricing.input && f.pricing.output <= model.pricing.output,
    );
    for (;;) {
      try {
        res = await open(model, Math.min(maxOut, model.maxOutputTokens));
        break;
      } catch (e) {
        const name = (e as { name?: string }).name ?? "";
        const next = fallbacks.shift();
        if (job.model !== "auto" || !UNAVAILABLE_ERRORS.includes(name) || !next) throw e;
        console.warn("model unavailable, falling back", { from: model.id, to: next.id, name });
        model = next;
        meter = new StreamMeter(model, inputEstimate, reserved - routerMicro);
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
          if (await isCancelled(job.generationId)) {
            stopped = "user";
            abort.abort();
            break;
          }
        }
      }
      if (ev.messageStop?.stopReason === "max_tokens") stopped ??= "limit";
      if (ev.metadata?.usage) {
        usage = { inputTokens: ev.metadata.usage.inputTokens ?? 0, outputTokens: ev.metadata.usage.outputTokens ?? 0 };
      }
    }
    await flush();
  } catch (e) {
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
  const charge = computeCharge(billedUsage, model.pricing);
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
    await fail(job, "MODEL_ERROR", "The AI model had a problem. You were only charged for what was generated.", result.balanceMicro);
    return;
  }

  // 5) Apply complete file blocks as a new version — agent mode only. Chat replies never touch files.
  const parsed = chat
    ? { message: output.replace(/<\/?[a-z]+[^>]*>/gi, "").trim().slice(0, 8000), plan: [], files: {}, deletes: [] }
    : parseAgentOutput(output);
  const changed = Object.keys(parsed.files);
  let version: number | undefined;
  let security: SecurityReport | undefined;
  if (changed.length || parsed.deletes.length) {
    const next = { ...files };
    for (const p of parsed.deletes) delete next[validatePath(p)];
    for (const [p, c] of Object.entries(parsed.files)) next[validatePath(p)] = c;
    // 6) Security gate: static scan of the changed files + supply-chain vetting.
    security = await securityReview(parsed.files, next);
    Object.assign(next, security.patched);
    version = await saveVersion(job.sub, project.projectId, next, { model: model.id });
    // A project started with small talk ("Hello") gets its real name from the first build.
    if (project.name === UNTITLED_PROJECT && fileCount === 0) {
      await renameProject(job.sub, project.projectId, projectNameFromPrompt(job.prompt));
    }
  }

  const iso = nowIso();
  await ddb.send(
    new PutCommand({
      TableName: env.tableName,
      Item: {
        ...keys.generation(job.projectId, iso, job.generationId),
        type: "GENERATION",
        sub: job.sub,
        generationId: job.generationId,
        prompt: job.prompt.slice(0, 8000),
        message: parsed.message,
        files: changed,
        created: changed.filter((f) => !(f in files)),
        plan: parsed.plan,
        deletes: parsed.deletes,
        model: model.id,
        routeReason: route.reason,
        intent: route.intent,
        mode: route.mode,
        inputTokens: billedUsage.inputTokens,
        outputTokens: billedUsage.outputTokens,
        chargedMicro: result.chargedMicro,
        stopped,
        version,
        security: security && { findings: security.findings, summary: security.summary },
        createdAt: iso,
        ttl: ttlIn(365 * 86400),
      },
    }),
  );

  if (!clientGone) {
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
    });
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

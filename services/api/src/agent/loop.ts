/**
 * The coding agent's control loop:
 *
 *   model turn → tool calls (real execution) → results back to the model → … → model finishes
 *   → platform verification (independent of the model) → if it fails: bounded repair rounds
 *
 * Hard limits keep it safe and affordable: a credit budget checked before every model call,
 * a wall-clock deadline, caps on model and tool calls, a repeated-failure breaker, and at most
 * MAX_REPAIR_ROUNDS automatic repair rounds. Whatever stops the loop is reported, never hidden.
 *
 * Dependencies (model call, tools, verification) are injected so the loop is unit-tested with
 * a scripted model (loop.test.ts) and runs against Bedrock in production.
 */
import type { ContentBlock, ConverseCommandInput, ConverseCommandOutput, Message, SystemContentBlock } from "@aws-sdk/client-bedrock-runtime";
import { computeChargeDetailed, MIN_TURN_OUTPUT_TOKENS, outputTokensForTime, PLATFORM_MULTIPLIER, type MarkupRate, type ModelSpec } from "@codaq/core";
import { runTool, toolSpecs, type ToolContext } from "./tools.js";

export const MAX_REPAIR_ROUNDS = 2;
const KEPT_BEST_NOTE = "Note: the last automatic repair made things worse, so Codaq kept the earlier version, which had fewer problems. That repair's changes weren't saved.";
/** Adds a line to the reply inside its <summary> (what the customer sees), or at the end. */
function withNote(text: string, note: string): string {
  return /<\/summary>/.test(text) ? text.replace(/<\/summary>(?![\s\S]*<\/summary>)/, `\n\n${note}</summary>`) : `${text}\n\n${note}`;
}
/** Automatic security-fix rounds (scan → fix → rescan); free to the customer. */
export const MAX_SECURITY_ROUNDS = 5;

/** Sent once when the step budget is nearly used up. */
export function wrapUpText(stepsLeft: number): string {
  return `Step budget: about ${stepsLeft} steps left for this task. Stop starting new features. Use the remaining steps to make what exists work end to end: connect the screens to the API, make sure the main screen the user asked for exists and renders, run check_build (and the backend check if there is one), fix what fails, then finish with your <summary> listing anything not done. Batch independent file writes into one turn.`;
}
const MAX_MODEL_CALLS = 40;
const MAX_TOOL_CALLS = 80;
const MAX_RESULT_CHARS = 16_000;
const COMPACT_ABOVE_CHARS = 220_000;
/**
 * Trimming goes well below the trigger in one step. Every change to an earlier message throws away
 * the prompt cache from that point on, and cache writes cost ~12x cache reads: trimming one more old
 * message on every turn made cache writes 70% of a big build's AI cost.
 */
const COMPACT_TO_CHARS = 110_000;
/**
 * Deep builds (capability deepBuild) on models with a 200k+ token window: keep far more of the
 * task before trimming (about 130k tokens), so a large app's files stay in view.
 */
export const DEEP_COMPACT = { above: 480_000, to: 300_000 };
/** Deep builds: longest answer per step, so a long file isn't cut off. */
export const DEEP_OUTPUT_TOKENS = 32_000;
const SAME_FAILURE_WARN = 3;
const SAME_FAILURE_STOP = 5;

/** capacity: the platform's daily spending limit was reached while the task ran. */
export type StopReason = "budget" | "time" | "limit" | "user" | "loop" | "model_error" | "capacity";

export interface ModelCall {
  model: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  latencyMs: number;
  chargeMicro: number;
  rawMicro: number;
  stopReason?: string;
  /** Made during a free security-fix round (chargeMicro is 0). */
  securityFix?: boolean;
}

export interface Verification {
  ok: boolean;
  /** Problems the model should fix (fed back as a repair round). */
  failures: string[];
  report: Record<string, unknown>;
  /**
   * Blocking security findings from the security gate, kept apart from `failures`: fixing them
   * is free to the customer and gets its own rounds (up to MAX_SECURITY_ROUNDS).
   */
  security?: { failures: string[]; fingerprints: string[] };
}

export interface LoopEvent {
  kind: "text" | "thinking" | "tool_start" | "tool_end" | "verify" | "repair" | "model" | "steer" | "security";
  text?: string;
  tool?: string;
  summary?: string;
  ok?: boolean;
  model?: string;
  /** tool_start / tool_end: the call's id (pairs the two), its input, and (tool_end) its full result. */
  id?: string;
  input?: unknown;
  result?: Record<string, unknown>;
}

export interface LoopDeps {
  /** One model call. `signal` aborts it at the hard deadline. */
  converse: (model: ModelSpec, input: Omit<ConverseCommandInput, "modelId">, signal?: AbortSignal) => Promise<ConverseCommandOutput>;
  /** Models to try in order when one is unavailable before any successful call (Auto only). */
  models: ModelSpec[];
  ctx: ToolContext;
  verify: (context?: { afterSecurityRound: boolean }) => Promise<Verification>;
  onEvent: (e: LoopEvent) => void | Promise<void>;
  /**
   * Called once when the model first says it's finished, before the platform's checks. Returns a
   * message when the agent hasn't checked its own work since its last change (or hasn't reviewed a
   * large diff); the agent then gets one turn to do that. Null to accept the finish as is.
   */
  beforeFinish?: () => string | null;
  /**
   * Messages the user sent while the task is running ("live steering"). Called before every
   * model turn and before the task is accepted as finished; each message is returned once.
   */
  pollMessages?: () => Promise<{ id: string; text: string }[]>;
  isCancelled: () => Promise<boolean>;
  /** Credit still available for model calls, in micro-USD (reservation minus other costs so far). */
  budgetMicro: () => number;
  /**
   * The platform's daily spending limit is reached: checked before every model call, and the task
   * stops (no more AI work) instead of running on to the end of its reservation.
   */
  spendLimitReached?: () => Promise<boolean>;
  /** Markup rate this task reserved at; all model charges in the loop use it. Defaults to 3×. */
  rate?: MarkupRate;
  /** No new model turn starts after this (soft deadline). */
  deadline: number;
  /**
   * Nothing the model asks for may run past this: model calls are sized and aborted to fit,
   * tools are refused after it. Leaves the platform time to verify, save and settle before the
   * worker Lambda is stopped. Unset means no hard limit (unit tests).
   */
  hardDeadline?: number;
  maxOutputTokens?: number;
  /** Deep build (capability deepBuild): longer memory and longer answers on Claude models. */
  deep?: boolean;
  /** Step caps for this task (default 40 model / 80 tool calls). Big full-stack builds get more. */
  maxModelCalls?: number;
  maxToolCalls?: number;
  /** Extended-thinking budget for the FIRST (planning) turn on Claude models. 0/undefined = off. */
  thinkingBudget?: number;
  /** Backoff base for transient-error retries (ms). Tests set this low. */
  retryBaseMs?: number;
  /** Called after every billed model call with the running charge (for crash-safe metering). */
  onCharge?: (chargeMicro: number) => void | Promise<void>;
  /**
   * Raw AWS cost Codaq will pay for security-fix rounds in this task (they're free to the
   * customer). When it runs out, the remaining findings are reported instead of fixed.
   */
  securityFixBudgetRawMicro?: number;
  /**
   * The whole task is a free security fix ("Fix with Codaq" on a blocked build): the first turn
   * already counts as security round 1 and nothing in it is charged, including any repair round
   * needed because a fix broke the build. `userText` should be securityFixText(...).
   */
  securityOnly?: { fingerprints: string[] };
  /** Automatic repair rounds after a failed final check (default MAX_REPAIR_ROUNDS; the Build Board allows 3). */
  maxRepairRounds?: number;
  /**
   * At the soft deadline, run the final checks once on what was built instead of stopping
   * untested (phased build: the time after the deadline is reserved for exactly these checks).
   * Passing checks finish the task; failing ones stop it for time with their failures recorded.
   */
  verifyAtDeadline?: boolean;
}

/** The instruction for one security-fix round. */
export function securityFixText(failures: string[], round: number): string {
  return `Codaq's security gate found problems that block publishing:\n${failures.map((f) => `- ${f}`).join("\n")}\n\nFix the root cause of each one in the code (move secrets to environment variables with request_secret, add server-side auth guards, use parameterized queries, verify webhook signatures, price on the server…). Do NOT delete or weaken checks, tests or security code, and do not add codaq-ignore comments unless the finding is truly a false positive, in which case write \`codaq-ignore <rule>: <why it is safe, in one sentence>\` on the line above. Then finish with an updated <summary> that says what you fixed, in plain words. Security round ${round} of ${MAX_SECURITY_ROUNDS}.`;
}

export interface LoopResult {
  finalText: string;
  plan: string[];
  calls: ModelCall[];
  chargeMicro: number;
  rawMicro: number;
  stopped?: StopReason;
  stopDetail?: string;
  repairRounds: number;
  /** A final repair round left more problems than an earlier state, which was restored. */
  keptBest?: boolean;
  /** Turns the agent was sent back to check its own work before finishing (0 or 1). */
  selfCheckRounds?: number;
  /** Security-fix rounds run (free to the customer). */
  securityRounds: number;
  /** Model cost of those rounds: Codaq pays it; the customer is charged 0. */
  securityFix: { calls: number; rawMicro: number; inputTokens: number; outputTokens: number; ms: number; models: string[] };
  /** Why security fixing stopped with findings left (unchanged, round limit, budget, time). */
  securityStop?: string;
  verification: Verification | null;
  modelsUsed: string[];
  toolCalls: number;
  /** Ids of mid-task user messages that were applied. */
  steered: string[];
}

const UNAVAILABLE = new Set(["ResourceNotFoundException", "AccessDeniedException", "ModelNotReadyException"]);
/** Temporary Bedrock conditions worth retrying. */
const TRANSIENT = new Set(["ServiceUnavailableException", "ThrottlingException", "InternalServerException", "ModelTimeoutException", "ModelStreamErrorException"]);
const TRANSIENT_RETRIES = 3;
/** Throttling is a shared quota that clears in seconds to a minute: wait longer before switching model. */
const THROTTLE_RETRIES = 6;
/** After a fallback, the chosen model is tried again this many model calls later. */
const RETRY_PRIMARY_AFTER = 6;

/**
 * What to do after a reply hit its output limit. The limit can be small near the end of a part
 * (it shrinks with the time left), and retrying the same whole-file write just gets cut off again,
 * so the agent is told the room it has and how to split the file.
 */
export function cutOffText(maxTokens: number, paths: string[]): string {
  const lines = Math.max(40, Math.floor((maxTokens * 0.8) / 12));
  return [
    `Your reply was cut off at its length limit (about ${maxTokens} tokens, roughly ${lines} lines of code)${paths.length ? `, so ${paths.join(", ")} was not written` : ""}.`,
    `Don't retry the same write. Keep each call under about ${lines} lines: split a large file into smaller components in their own files, or write its first part ending with the line \`// codaq:more\` and then use edit_file to replace that line with the next part.`,
  ].join(" ");
}

export function parsePlanText(text: string): string[] {
  const body = text.match(/<plan>([\s\S]*?)(<\/plan>|$)/)?.[1] ?? "";
  return body
    .split("\n")
    .map((l) => l.replace(/^\s*[-*\d.)]+\s*/, "").trim())
    .filter(Boolean)
    .slice(0, 8);
}

export function summaryText(text: string): string {
  // Some models wrap their reply in <thinking>/<response>; builders should only see the answer.
  const clean = text
    .replace(/<thinking>[\s\S]*?(<\/thinking>|$)/g, "")
    .replace(/<\/?response>/g, "");
  const s = clean.match(/<summary>([\s\S]*?)(<\/summary>|$)/)?.[1]?.trim();
  return plainToolNames((s || clean.replace(/<plan>[\s\S]*?(<\/plan>|$)/, "").trim()).slice(0, 6000));
}

/**
 * Builders read the summary, so the agent's internal tool names never reach them (the prompt asks
 * for plain words; this is the safety net). "`check_build`" and "check_build" both become words.
 */
const TOOL_WORDS: Record<string, string> = {
  check_build: "a build check",
  check_in_browser: "a browser test",
  look_at_page: "a look at the page",
  run_command: "a command",
  start_server: "starting the server",
  server_logs: "the server logs",
  http_request: "a test request",
  search_files: "a search of the code",
  list_files: "the file list",
  read_file: "reading the code",
  write_file: "writing the code",
  edit_file: "editing the code",
  find_images: "image search",
  generate_image: "image generation",
  edit_image: "image editing",
  create_graphic: "the design tool",
};
export function plainToolNames(text: string): string {
  return text.replace(/`?\b(check_build|check_in_browser|look_at_page|run_command|start_server|server_logs|http_request|search_files|list_files|read_file|write_file|edit_file|find_images|generate_image|edit_image|create_graphic)\b(\(\))?`?/g, (_m, name: string) => TOOL_WORDS[name] ?? name);
}

/** Rough size of a screenshot to the model (~1,400 tokens), so images don't skew estimates. */
const IMAGE_CHARS = 6_000;
const chars = (messages: Message[]) =>
  JSON.stringify(messages, (_k, v) => (v && typeof v === "object" && "image" in v && (v as { image?: unknown }).image ? "x".repeat(IMAGE_CHARS) : v)).length;
const estTokens = (n: number) => Math.ceil((n / 4) * 1.1);

/** Replaces old tool outputs with a stub once the conversation gets long (keeps cost bounded). */
export function compact(messages: Message[], limits = { above: COMPACT_ABOVE_CHARS, to: COMPACT_TO_CHARS }) {
  // Keep only the newest screenshot: older ones cost tokens on every turn and are out of date.
  let seenImage = false;
  for (let i = messages.length - 1; i >= 0; i--) {
    for (const block of messages[i]!.content ?? []) {
      const r = (block as ContentBlock.ToolResultMember).toolResult;
      if (!r?.content) continue;
      if (r.content.some((c) => "image" in c && c.image)) {
        if (seenImage) r.content = r.content.map((c) => ("image" in c && c.image ? { text: "[earlier screenshot removed — take a new one with look_at_page if needed]" } : c));
        seenImage = true;
      }
    }
  }
  let size = chars(messages);
  if (size < limits.above) return;
  // Oldest first, until well under the trigger; the latest 6 messages are always kept whole.
  for (const m of messages.slice(0, -6)) {
    for (const block of m.content ?? []) {
      if (size < limits.to) return;
      const r = (block as ContentBlock.ToolResultMember).toolResult;
      const first = r?.content?.[0] as { text?: string } | undefined;
      if (r && first?.text && first.text.length > 300) {
        size -= first.text.length - 250;
        r.content = [{ text: `${first.text.slice(0, 200)}… [older output removed to save space; read the file again if you need it]` }];
      }
    }
  }
}

/** Prompt caching (Claude only): one cache point after the system prompt, one on the latest message. */
function withCachePoints(messages: Message[], system: SystemContentBlock[], cache: boolean) {
  const strip = (blocks: ContentBlock[] = []) => blocks.filter((b) => !("cachePoint" in b && b.cachePoint));
  const msgs: Message[] = messages.map((m) => ({ ...m, content: strip(m.content) }));
  if (!cache) return { messages: msgs, system };
  const last = msgs.at(-1);
  if (last) last.content = [...(last.content ?? []), { cachePoint: { type: "default" } } as unknown as ContentBlock] as Message["content"];
  return { messages: msgs, system: [...system, { cachePoint: { type: "default" } } as SystemContentBlock] };
}

/** How a mid-task user message is put in front of the model. */
export function steeringText(texts: string[]): string {
  const quoted = texts.map((t) => `"""${t.slice(0, 4000)}"""`).join("\n");
  return `The user sent ${texts.length === 1 ? "a new message" : "new messages"} while you were working:\n${quoted}\n\nApply ${texts.length === 1 ? "it" : "them"} to the current task now. If it adds or changes requirements, incorporate them; if it contradicts earlier instructions or work, follow the new message and undo the parts it overrides; if it's a question, answer it briefly in your next text and keep working. Start your next text with one short line acknowledging what you're changing.`;
}

export async function runAgentLoop(input: { system: string; history: Message[]; userText: string; images?: ContentBlock[] }, deps: LoopDeps): Promise<LoopResult> {
  const system: SystemContentBlock[] = [{ text: input.system }];
  const messages: Message[] = [...input.history, { role: "user", content: [{ text: input.userText }, ...(input.images ?? [])] }];
  const tools = toolSpecs(deps.ctx);
  const maxRepairs = deps.maxRepairRounds ?? MAX_REPAIR_ROUNDS;
  const calls: ModelCall[] = [];
  const failures = new Map<string, number>();
  let modelIndex = 0;
  /** Model calls made when the task last switched to a fallback (to try the chosen model again). */
  let switchedAt = -1;
  let primaryOutForTheDay = false;
  let anySuccess = false;
  let charge = 0;
  let raw = 0;
  let toolCalls = 0;
  let repairRounds = 0;
  /** The verified state with the fewest problems so far (restored if a final repair made it worse). */
  let best: { fails: number; files: Record<string, string>; changed: Set<string>; deleted: Set<string>; verification: Verification } | null = null;
  let keptBest = false;
  let selfChecked = false;
  let selfCheckRounds = 0;
  let securityRounds = 0;
  let securityStop: string | undefined;
  /** True while the model is working on a security-fix round (its calls are free). */
  let freeMode = false;
  let freeStartedAt = 0;
  const securityFix = { calls: 0, rawMicro: 0, inputTokens: 0, outputTokens: 0, ms: 0, models: [] as string[] };
  let lastSecurity: string[] | null = null;
  const steered: string[] = [];
  let finalText = "";
  let plan: string[] = [];
  let verification: Verification | null = null;
  if (deps.securityOnly) {
    freeMode = true;
    freeStartedAt = Date.now();
    securityRounds = 1;
    lastSecurity = [...deps.securityOnly.fingerprints].sort();
  }

  const done = (stopped?: StopReason, stopDetail?: string): LoopResult => ({
    finalText: keptBest ? withNote(finalText, KEPT_BEST_NOTE) : finalText,
    ...(keptBest ? { keptBest: true } : {}),
    plan,
    calls,
    chargeMicro: charge,
    rawMicro: raw,
    stopped,
    stopDetail,
    repairRounds,
    selfCheckRounds,
    securityRounds,
    securityFix: { ...securityFix, ms: securityFix.ms + (freeMode ? Date.now() - freeStartedAt : 0), models: [...new Set(securityFix.models)] },
    securityStop,
    verification,
    modelsUsed: [...new Set(calls.map((c) => c.model))],
    toolCalls,
    steered,
  });

  const hard = deps.hardDeadline ?? Number.POSITIVE_INFINITY;
  const maxModelCalls = deps.maxModelCalls ?? MAX_MODEL_CALLS;
  const maxToolCalls = deps.maxToolCalls ?? MAX_TOOL_CALLS;
  // Warn once before the step budget runs out, so the agent finishes a working app instead of
  // stopping mid-build with half-wired code.
  const wrapUpAt = Math.max(6, Math.round(maxModelCalls * 0.2));
  let warned = false;
  for (let turn = 0; turn < maxModelCalls; turn++) {
    if (await deps.isCancelled()) return done("user");
    if (Date.now() > Math.min(deps.deadline, hard)) {
      // At the deadline, use the reserved checking time to verify what was built instead of
      // stopping "not tested".
      if (deps.verifyAtDeadline && Date.now() < hard && (deps.ctx.changed.size > 0 || deps.ctx.deleted.size > 0) && !deps.securityOnly) {
        await deps.onEvent({ kind: "verify", text: "Out of building time: checking what was built" });
        verification = await deps.verify({ afterSecurityRound: false });
        const secFailures = verification.security?.failures ?? [];
        const passed = verification.ok && secFailures.length === 0;
        await deps.onEvent({ kind: "verify", ok: passed, text: passed ? "Checks passed" : `Checks found ${verification.failures.length + secFailures.length} problem(s)` });
        if (passed) return done();
      }
      return done("time", "The task ran out of time.");
    }
    if (await deps.spendLimitReached?.().catch(() => false)) return done("capacity", "Codaq's daily spending limit was reached.");
    const incoming = (await deps.pollMessages?.().catch(() => [])) ?? [];
    if (incoming.length) {
      const last = messages.at(-1);
      const block = { text: steeringText(incoming.map((m) => m.text)) } as ContentBlock;
      if (last?.role === "user") last.content = [...(last.content ?? []), block];
      else messages.push({ role: "user", content: [block] });
      steered.push(...incoming.map((m) => m.id));
      await deps.onEvent({ kind: "steer", text: incoming.map((m) => m.id).join(",") });
    }
    const stepsLeft = maxModelCalls - turn;
    // The credit budget can run out mid-step too: warn at 80% of it, the same way as near the step
    // limit, so the agent finishes and reports.
    const nearBudget = !freeMode && charge >= 0.8 * deps.budgetMicro();
    if (!warned && turn > 0 && (stepsLeft <= wrapUpAt || toolCalls >= maxToolCalls - wrapUpAt * 2 || nearBudget)) {
      warned = true;
      const block = { text: wrapUpText(Math.min(stepsLeft, Math.max(1, Math.floor((maxToolCalls - toolCalls) / 2)))) } as ContentBlock;
      const last = messages.at(-1);
      if (last?.role === "user") last.content = [...(last.content ?? []), block];
      else messages.push({ role: "user", content: [block] });
    }

    // On a fallback for a while: go back to the chosen model (same provider, so the conversation
    // carries over). Throttling usually clears in a minute; the rest of the task shouldn't pay for it.
    if (modelIndex > 0 && switchedAt >= 0 && !primaryOutForTheDay && calls.length - switchedAt >= RETRY_PRIMARY_AFTER && deps.models[0]!.provider === deps.models[modelIndex]!.provider) {
      modelIndex = 0;
      switchedAt = -1;
      for (const m of messages) if (m.content) m.content = m.content.filter((b) => !("reasoningContent" in b && b.reasoningContent));
      await deps.onEvent({ kind: "model", model: deps.models[0]!.id, text: `${deps.models[0]!.label} is back, so it continues this task.` });
    }

    const model = deps.models[modelIndex]!;
    // Trimmed for the model that runs this turn: a fallback may have a smaller window.
    const deep = Boolean(deps.deep) && model.provider === "Anthropic";
    compact(messages, deep && model.contextWindow >= 200_000 ? DEEP_COMPACT : undefined);
    // A call must be able to finish before the hard deadline, even at a slow output speed.
    const timeTokens = outputTokensForTime(hard - Date.now());
    if (timeTokens < MIN_TURN_OUTPUT_TOKENS) return done("time", "The task ran out of time.");
    // The direct Anthropic path isn't streamed here, and very long unstreamed answers can time out,
    // so it keeps the normal cap. Models capped below 16k keep their own limit.
    const longer = deep && model.maxOutputTokens >= 16_000 && !(process.env.CODAQ_CAPABILITIES ?? "").split(",").includes("anthropicApi");
    const maxTokens = Math.min(deps.maxOutputTokens ?? (longer ? DEEP_OUTPUT_TOKENS : 16_000), longer ? DEEP_OUTPUT_TOKENS : model.maxOutputTokens, timeTokens);
    const rate = deps.rate ?? PLATFORM_MULTIPLIER;
    // Worst case for this call, priced as if nothing were cached.
    const worst = computeChargeDetailed({ inputTokens: estTokens(chars(messages) + input.system.length + 12_000), outputTokens: maxTokens }, model.pricing, rate).userChargeMicro;
    let callMax = maxTokens;
    if (freeMode) {
      // Security fixes are paid by Codaq, within the task's security budget (raw cost).
      const worstRaw = computeChargeDetailed({ inputTokens: estTokens(chars(messages) + input.system.length + 12_000), outputTokens: maxTokens }, model.pricing, rate).rawCostMicro;
      if (securityFix.rawMicro + worstRaw > (deps.securityFixBudgetRawMicro ?? 1_500_000)) {
        securityStop = "budget";
        freeMode = false;
        securityFix.ms += Date.now() - freeStartedAt;
        return done(undefined, "The automatic security fixes reached their limit for this task.");
      }
    } else if (charge + worst > deps.budgetMicro()) {
      // Try smaller answers before giving up.
      const cost = (outputTokens: number) => computeChargeDetailed({ inputTokens: estTokens(chars(messages) + input.system.length + 12_000), outputTokens }, model.pricing, rate).userChargeMicro;
      const normal = Math.min(16_000, maxTokens);
      callMax = normal < maxTokens && charge + cost(normal) <= deps.budgetMicro() ? normal : Math.min(2_048, maxTokens);
      if (charge + cost(callMax) > deps.budgetMicro()) return done("budget", "The task used its credit budget.");
    }

    const cached = withCachePoints(messages, system, model.provider === "Anthropic");
    // Extended thinking on the planning turn only: the model reasons about requirements, design and
    // architecture before acting; later turns run without it (cheaper, faster). Thinking requires the
    // default temperature and a token budget below maxTokens.
    const thinking = turn === 0 && model.provider === "Anthropic" && (deps.thinkingBudget ?? 0) >= 1024 && callMax > (deps.thinkingBudget ?? 0) + 1024;
    const started = Date.now();
    let res: ConverseCommandOutput;
    try {
      const call = () =>
        deps.converse(
          model,
          {
            system: cached.system,
            messages: cached.messages,
            toolConfig: { tools, toolChoice: { auto: {} } },
            inferenceConfig: thinking ? { maxTokens: callMax } : { maxTokens: callMax, temperature: 0.2 },
            ...(thinking ? { additionalModelRequestFields: { thinking: { type: "enabled", budget_tokens: deps.thinkingBudget ?? 0 } } } : {}),
          },
          Number.isFinite(hard) ? AbortSignal.timeout(Math.max(1, hard - Date.now())) : undefined,
        );
      // Transient Bedrock errors (throttling, brief outages) are retried with backoff before the
      // task gives up or falls back. One blip must not end a build.
      let attempt = 0;
      for (;;) {
        try {
          res = await call();
          break;
        } catch (e) {
          const n = (e as { name?: string }).name ?? "";
          if (!TRANSIENT.has(n) || attempt >= (n === "ThrottlingException" ? THROTTLE_RETRIES : TRANSIENT_RETRIES) || Date.now() > Math.min(deps.deadline, hard)) throw e;
          // Throttling is a shared account quota: back off longer (with jitter) than for a blip.
          const base = (deps.retryBaseMs ?? 1500) * (n === "ThrottlingException" ? 2 : 1);
          await new Promise((r) => setTimeout(r, base * 2 ** attempt * (0.75 + Math.random() * 0.5)));
          attempt++;
        }
      }
    } catch (e) {
      const name = (e as { name?: string }).name ?? "";
      if (name === "AbortError" && (await deps.isCancelled())) return done("user");
      if (Date.now() >= hard || name === "TimeoutError" || name === "AbortError") return done("time", "The task ran out of time during a model call.");
      // Still failing after retries: on the first call, step down to the next model (Auto).
      // Mid-task, only a model of the same provider can continue: the conversation (tool calls,
      // reasoning blocks) is portable between Claude models but not to other providers. Without this,
      // throttling on Opus halfway through would end the whole build.
      const next = deps.models[modelIndex + 1];
      const canSwitch = next && (!anySuccess || (next.provider === model.provider && TRANSIENT.has(name)));
      if (canSwitch && (UNAVAILABLE.has(name) || TRANSIENT.has(name))) {
        // A daily quota doesn't come back in minutes: stay on the fallback for the rest of the task.
        if (modelIndex === 0 && /per day|daily/i.test(String((e as Error).message ?? ""))) primaryOutForTheDay = true;
        modelIndex++;
        switchedAt = calls.length;
        // Reasoning blocks are signed by the model that wrote them; another model must not get them.
        if (anySuccess) for (const m of messages) if (m.content) m.content = m.content.filter((b) => !("reasoningContent" in b && b.reasoningContent));
        await deps.onEvent({ kind: "model", model: deps.models[modelIndex]!.id, text: `${model.label} is unavailable right now, so ${deps.models[modelIndex]!.label} is continuing this task.` });
        turn--;
        continue;
      }
      console.warn(JSON.stringify({ event: "AGENT_MODEL_ERROR", model: model.id, name, message: String((e as Error).message ?? "").slice(0, 300), calls: calls.length }));
      return done("model_error", `${model.label}: ${name || (e as Error).message}`.slice(0, 300));
    }
    anySuccess = true;

    const u = (res.usage ?? {}) as { inputTokens?: number; outputTokens?: number };
    const usage = {
      inputTokens: u.inputTokens ?? 0,
      outputTokens: u.outputTokens ?? 0,
      cacheReadTokens: (u as { cacheReadInputTokens?: number }).cacheReadInputTokens ?? 0,
      cacheWriteTokens: (u as { cacheWriteInputTokens?: number }).cacheWriteInputTokens ?? 0,
    };
    const c = computeChargeDetailed(usage, model.pricing, rate);
    if (freeMode) {
      // Security-fix round: Codaq pays the model cost; nothing is charged to the customer.
      securityFix.calls++;
      securityFix.rawMicro += c.rawCostMicro;
      securityFix.inputTokens += usage.inputTokens + usage.cacheReadTokens + usage.cacheWriteTokens;
      securityFix.outputTokens += usage.outputTokens;
      securityFix.models.push(model.id);
      calls.push({ model: model.id, ...usage, latencyMs: Date.now() - started, chargeMicro: 0, rawMicro: c.rawCostMicro, stopReason: res.stopReason, securityFix: true });
    } else {
      charge += c.userChargeMicro;
      raw += c.rawCostMicro;
      await Promise.resolve(deps.onCharge?.(charge)).catch(() => undefined);
      calls.push({ model: model.id, ...usage, latencyMs: Date.now() - started, chargeMicro: c.userChargeMicro, rawMicro: c.rawCostMicro, stopReason: res.stopReason });
    }

    const content = res.output?.message?.content ?? [];
    messages.push({ role: "assistant", content });
    // The model's own reasoning (extended thinking), shown to the customer as "Thought".
    const reasoning = content
      .map((b) => ((b as { reasoningContent?: { reasoningText?: { text?: string } } }).reasoningContent?.reasoningText?.text ?? "").trim())
      .filter(Boolean)
      .join("\n\n");
    if (reasoning) await deps.onEvent({ kind: "thinking", text: reasoning });
    const text = content.map((b) => ("text" in b ? (b.text ?? "") : "")).join("").trim();
    const callsTools = res.stopReason === "tool_use";
    if (text) {
      // A turn's narration before its tool calls isn't the task's answer: the last word is the
      // text of a turn that ends the task (or a <summary> anywhere).
      if (!callsTools || /<summary>/.test(text)) finalText = text;
      else if (!/<summary>/.test(finalText)) finalText = "";
      if (!plan.length) plan = parsePlanText(text);
      await deps.onEvent({ kind: "text", text });
    } else if (!callsTools && !/<summary>/.test(finalText)) finalText = "";

    // A declined request must not pass as a finished task.
    if (res.stopReason === "content_filtered") return done("model_error", "The model declined this request. Try rephrasing it.");

    const uses = content.filter((b): b is ContentBlock.ToolUseMember => "toolUse" in b && Boolean(b.toolUse));
    if (res.stopReason === "tool_use" && uses.length) {
      const results: ContentBlock[] = [];
      for (const u2 of uses) {
        const { toolUseId, name, input: toolInput } = u2.toolUse!;
        // Keeping the user's plan board current is bookkeeping, not work: it doesn't use up the cap.
        if (name !== "update_plan") toolCalls++;
        if (await deps.isCancelled()) return done("user");
        if (Date.now() >= hard) {
          results.push({ toolResult: { toolUseId, status: "error", content: [{ text: JSON.stringify({ ok: false, error: "Out of time: this step was not run. Finish now with a <summary> of what is done and what isn't." }) }] } });
          continue;
        }
        if (toolCalls > maxToolCalls) {
          results.push({ toolResult: { toolUseId, status: "error", content: [{ text: JSON.stringify({ ok: false, error: "Tool call limit reached. Finish now and report what is done and what isn't." }) }] } });
          continue;
        }
        await deps.onEvent({ kind: "tool_start", tool: name, id: toolUseId, input: toolInput });
        const { result, ok, summary } = await runTool(name!, toolInput, deps.ctx);
        const sig = `${name}:${JSON.stringify(toolInput).slice(0, 500)}`;
        if (!ok) {
          const n = (failures.get(sig) ?? 0) + 1;
          failures.set(sig, n);
          if (n >= SAME_FAILURE_STOP) {
            await deps.onEvent({ kind: "tool_end", tool: name, summary, ok, id: toolUseId, input: toolInput, result });
            return done("loop", `The same step failed ${n} times: ${summary}`);
          }
          if (n >= SAME_FAILURE_WARN) result.note = `This exact call has failed ${n} times. Change your approach, or stop and report the problem.`;
        }
        await deps.onEvent({ kind: "tool_end", tool: name, summary, ok, id: toolUseId, input: toolInput, result });
        // A tool can return a screenshot (_image, base64 PNG) for the model to look at.
        const image = typeof result._image === "string" ? result._image : null;
        delete result._image;
        let body = JSON.stringify(result);
        if (body.length > MAX_RESULT_CHARS) body = `${body.slice(0, MAX_RESULT_CHARS)}… [truncated]`;
        const content: ContentBlock[] = [{ text: body }];
        if (image) content.push({ image: { format: "png", source: { bytes: Buffer.from(image, "base64") } } } as ContentBlock);
        results.push({ toolResult: { toolUseId, status: ok ? "success" : "error", content: content as never } });
      }
      messages.push({ role: "user", content: results });
      continue;
    }

    if (res.stopReason === "max_tokens") {
      // A reply cut off mid tool call still carries the toolUse block, and the model provider
      // rejects the next request unless every toolUse gets a toolResult (ValidationException).
      // Answer each one as not run, then ask for smaller steps.
      const cut: ContentBlock[] = uses.map((u2) => ({ toolResult: { toolUseId: u2.toolUse!.toolUseId, status: "error", content: [{ text: JSON.stringify({ ok: false, error: "Your reply was cut off before this call was complete, so it was not run." }) }] } }) as ContentBlock);
      messages.push({ role: "user", content: [...cut, { text: cutOffText(callMax, uses.map((u2) => String((u2.toolUse!.input as { path?: string } | undefined)?.path ?? "")).filter(Boolean)) }] });
      continue;
    }

    // A message that arrived during the last turn is applied before the task is accepted as done.
    const late = (await deps.pollMessages?.().catch(() => [])) ?? [];
    if (late.length) {
      messages.push({ role: "user", content: [{ text: steeringText(late.map((m) => m.text)) }] });
      steered.push(...late.map((m) => m.id));
      await deps.onEvent({ kind: "steer", text: late.map((m) => m.id).join(",") });
      continue;
    }

    // The model says it's finished. First, once: has it verified its own last change? A finish
    // without its own check is sent back for one turn (if there's room for it), so the summary the
    // customer reads is based on checks it actually ran.
    if (!selfChecked && !freeMode && deps.beforeFinish && maxModelCalls - turn > 3 && outputTokensForTime(hard - Date.now()) >= MIN_TURN_OUTPUT_TOKENS * 2) {
      selfChecked = true;
      const text = deps.beforeFinish();
      if (text) {
        selfCheckRounds++;
        await deps.onEvent({ kind: "verify", text: "Checking its own work before finishing" });
        messages.push({ role: "user", content: [{ text }] });
        continue;
      }
    }

    // The model says it's finished: check independently before accepting.
    const afterSecurityRound = freeMode;
    if (freeMode) {
      securityFix.ms += Date.now() - freeStartedAt;
      freeMode = false;
    }
    await deps.onEvent({ kind: "verify", text: afterSecurityRound ? "Rescanning for security problems" : "Checking the result" });
    verification = await deps.verify({ afterSecurityRound });
    const sec = verification.security;
    const secFailures = sec?.failures ?? [];
    await deps.onEvent({
      kind: "verify",
      ok: verification.ok && secFailures.length === 0,
      text: verification.ok && !secFailures.length ? "Checks passed" : `Checks found ${verification.failures.length + secFailures.length} problem(s)${secFailures.length ? ` (${secFailures.length} security)` : ""}`,
    });

    // Ship the best version (open-design's "ship_best" fallback): remember the files with the fewest
    // problems; if the last repair round left MORE problems and no round is left, go back to that version.
    const fails = verification.failures.length;
    if (!best || fails < best.fails) best = { fails, files: { ...deps.ctx.files }, changed: new Set(deps.ctx.changed), deleted: new Set(deps.ctx.deleted), verification };
    else if (fails > best.fails && repairRounds > 0 && !(repairRounds < maxRepairs) && !deps.securityOnly) {
      for (const k of Object.keys(deps.ctx.files)) if (!(k in best.files)) delete deps.ctx.files[k];
      Object.assign(deps.ctx.files, best.files);
      deps.ctx.changed.clear();
      for (const c of best.changed) deps.ctx.changed.add(c);
      deps.ctx.deleted.clear();
      for (const d of best.deleted) deps.ctx.deleted.add(d);
      verification = { ...best.verification, report: { ...best.verification.report, keptBest: { problemsInLast: fails, problemsKept: best.fails } } };
      keptBest = true;
      await deps.onEvent({ kind: "repair", text: `The last repair made things worse (${fails} problems vs ${best.fails}), so Codaq kept the better version` });
    }

    // Ordinary problems first (build, runtime, layout): the customer's normal repair rounds.
    if (!verification.ok && repairRounds < maxRepairs) {
      if (outputTokensForTime(hard - Date.now()) < MIN_TURN_OUTPUT_TOKENS) return done("time", "No time left for a repair round.");
      repairRounds++;
      if (deps.securityOnly) {
        // A free security-fix task: repairing what the fix broke is free too.
        freeMode = true;
        freeStartedAt = Date.now();
      }
      await deps.onEvent({ kind: "repair", text: `Repair round ${repairRounds} of ${maxRepairs}` });
      messages.push({
        role: "user",
        content: [
          {
            text: `Codaq's automatic check after your changes found problems:\n${verification.failures.map((f) => `- ${f}`).join("\n")}\n\nReproduce, fix the root cause with the smallest change, rerun the relevant check, then finish with an updated <summary>. This is repair round ${repairRounds} of ${maxRepairs}.`,
          },
        ],
      });
      continue;
    }

    // Then blocking security findings: free fix rounds, rescanned each time.
    if (secFailures.length) {
      const now = [...(sec?.fingerprints ?? [])].sort();
      if (lastSecurity && now.length === lastSecurity.length && now.every((f, i) => f === lastSecurity![i])) {
        securityStop = "unchanged";
        return done(undefined, "The same security findings remained after a fix attempt, so automatic fixing stopped.");
      }
      if (securityRounds >= MAX_SECURITY_ROUNDS) {
        securityStop = "limit";
        return done(undefined, `Automatic security fixing stopped after ${MAX_SECURITY_ROUNDS} rounds.`);
      }
      if (outputTokensForTime(hard - Date.now()) < MIN_TURN_OUTPUT_TOKENS || Date.now() > deps.deadline) {
        securityStop = "time";
        return done("time", "No time left to fix the security findings.");
      }
      lastSecurity = now;
      securityRounds++;
      freeMode = true;
      freeStartedAt = Date.now();
      await deps.onEvent({ kind: "security", text: `Fixing security problems (round ${securityRounds} of ${MAX_SECURITY_ROUNDS}, free)` });
      messages.push({
        role: "user",
        content: [
          {
            text: securityFixText(secFailures, securityRounds),
          },
        ],
      });
      continue;
    }
    return done();
  }
  return done("limit", "The task reached the maximum number of steps.");
}

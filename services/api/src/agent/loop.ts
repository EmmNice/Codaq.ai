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

/** Sent once when the step budget is nearly used up. */
export function wrapUpText(stepsLeft: number): string {
  return `Step budget: about ${stepsLeft} steps left for this task. Stop starting new features. Use the remaining steps to make what exists work end to end: connect the screens to the API, make sure the main screen the user asked for exists and renders, run check_build (and the backend check if there is one), fix what fails, then finish with your <summary> listing anything not done. Batch independent file writes into one turn.`;
}
const MAX_MODEL_CALLS = 40;
const MAX_TOOL_CALLS = 80;
const MAX_RESULT_CHARS = 16_000;
const COMPACT_ABOVE_CHARS = 220_000;
const SAME_FAILURE_WARN = 3;
const SAME_FAILURE_STOP = 5;

export type StopReason = "budget" | "time" | "limit" | "user" | "loop" | "model_error";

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
}

export interface Verification {
  ok: boolean;
  /** Problems the model should fix (fed back as a repair round). */
  failures: string[];
  report: Record<string, unknown>;
}

export interface LoopEvent {
  kind: "text" | "tool_start" | "tool_end" | "verify" | "repair" | "model" | "steer";
  text?: string;
  tool?: string;
  summary?: string;
  ok?: boolean;
  model?: string;
}

export interface LoopDeps {
  /** One model call. `signal` aborts it at the hard deadline. */
  converse: (model: ModelSpec, input: Omit<ConverseCommandInput, "modelId">, signal?: AbortSignal) => Promise<ConverseCommandOutput>;
  /** Models to try in order when one is unavailable before any successful call (Auto only). */
  models: ModelSpec[];
  ctx: ToolContext;
  verify: () => Promise<Verification>;
  onEvent: (e: LoopEvent) => void | Promise<void>;
  /**
   * Messages the user sent while the task is running ("live steering"). Called before every
   * model turn and before the task is accepted as finished; each message is returned once.
   */
  pollMessages?: () => Promise<{ id: string; text: string }[]>;
  isCancelled: () => Promise<boolean>;
  /** Credit still available for model calls, in micro-USD (reservation minus other costs so far). */
  budgetMicro: () => number;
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
  /** Step caps for this task (default 40 model / 80 tool calls). Big full-stack builds get more. */
  maxModelCalls?: number;
  maxToolCalls?: number;
  /** Extended-thinking budget for the FIRST (planning) turn on Claude models. 0/undefined = off. */
  thinkingBudget?: number;
  /** Backoff base for transient-error retries (ms). Tests set this low. */
  retryBaseMs?: number;
  /** Called after every billed model call with the running charge (for crash-safe metering). */
  onCharge?: (chargeMicro: number) => void | Promise<void>;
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

export function parsePlanText(text: string): string[] {
  const body = text.match(/<plan>([\s\S]*?)(<\/plan>|$)/)?.[1] ?? "";
  return body
    .split("\n")
    .map((l) => l.replace(/^\s*[-*\d.)]+\s*/, "").trim())
    .filter(Boolean)
    .slice(0, 8);
}

export function summaryText(text: string): string {
  const s = text.match(/<summary>([\s\S]*?)(<\/summary>|$)/)?.[1]?.trim();
  return (s || text.replace(/<plan>[\s\S]*?(<\/plan>|$)/, "").trim()).slice(0, 6000);
}

/** Rough size of a screenshot to the model (~1,400 tokens), so images don't skew estimates. */
const IMAGE_CHARS = 6_000;
const chars = (messages: Message[]) =>
  JSON.stringify(messages, (_k, v) => (v && typeof v === "object" && "image" in v && (v as { image?: unknown }).image ? "x".repeat(IMAGE_CHARS) : v)).length;
const estTokens = (n: number) => Math.ceil((n / 4) * 1.1);

/** Replaces old tool outputs with a stub once the conversation gets long (keeps cost bounded). */
function compact(messages: Message[]) {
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
  if (chars(messages) < COMPACT_ABOVE_CHARS) return;
  for (const m of messages.slice(0, -6)) {
    for (const block of m.content ?? []) {
      const r = (block as ContentBlock.ToolResultMember).toolResult;
      const first = r?.content?.[0] as { text?: string } | undefined;
      if (r && first?.text && first.text.length > 300) {
        r.content = [{ text: `${first.text.slice(0, 200)}… [older output removed to save space]` }];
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

export async function runAgentLoop(input: { system: string; history: Message[]; userText: string }, deps: LoopDeps): Promise<LoopResult> {
  const system: SystemContentBlock[] = [{ text: input.system }];
  const messages: Message[] = [...input.history, { role: "user", content: [{ text: input.userText }] }];
  const tools = toolSpecs(deps.ctx);
  const calls: ModelCall[] = [];
  const failures = new Map<string, number>();
  let modelIndex = 0;
  let anySuccess = false;
  let charge = 0;
  let raw = 0;
  let toolCalls = 0;
  let repairRounds = 0;
  const steered: string[] = [];
  let finalText = "";
  let plan: string[] = [];
  let verification: Verification | null = null;

  const done = (stopped?: StopReason, stopDetail?: string): LoopResult => ({
    finalText,
    plan,
    calls,
    chargeMicro: charge,
    rawMicro: raw,
    stopped,
    stopDetail,
    repairRounds,
    verification,
    modelsUsed: [...new Set(calls.map((c) => c.model))],
    toolCalls,
    steered,
  });

  const hard = deps.hardDeadline ?? Number.POSITIVE_INFINITY;
  const maxModelCalls = deps.maxModelCalls ?? MAX_MODEL_CALLS;
  const maxToolCalls = deps.maxToolCalls ?? MAX_TOOL_CALLS;
  // Warn once before the step budget runs out, so the agent finishes a working app instead of
  // stopping mid-build with half-wired code (full-stack builds hit the cap in the quality eval).
  const wrapUpAt = Math.max(6, Math.round(maxModelCalls * 0.2));
  let warned = false;
  for (let turn = 0; turn < maxModelCalls; turn++) {
    if (await deps.isCancelled()) return done("user");
    if (Date.now() > Math.min(deps.deadline, hard)) return done("time", "The task ran out of time.");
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
    if (!warned && turn > 0 && (stepsLeft <= wrapUpAt || toolCalls >= maxToolCalls - wrapUpAt * 2)) {
      warned = true;
      const block = { text: wrapUpText(Math.min(stepsLeft, Math.max(1, Math.floor((maxToolCalls - toolCalls) / 2)))) } as ContentBlock;
      const last = messages.at(-1);
      if (last?.role === "user") last.content = [...(last.content ?? []), block];
      else messages.push({ role: "user", content: [block] });
    }
    compact(messages);

    const model = deps.models[modelIndex]!;
    // A call must be able to finish before the hard deadline, even at a slow output speed.
    const timeTokens = outputTokensForTime(hard - Date.now());
    if (timeTokens < MIN_TURN_OUTPUT_TOKENS) return done("time", "The task ran out of time.");
    const maxTokens = Math.min(deps.maxOutputTokens ?? 16_000, model.maxOutputTokens, timeTokens);
    const rate = deps.rate ?? PLATFORM_MULTIPLIER;
    // Worst case for this call, priced as if nothing were cached.
    const worst = computeChargeDetailed({ inputTokens: estTokens(chars(messages) + input.system.length + 12_000), outputTokens: maxTokens }, model.pricing, rate).userChargeMicro;
    let callMax = maxTokens;
    if (charge + worst > deps.budgetMicro()) {
      // Try a smaller answer before giving up.
      callMax = Math.min(2_048, maxTokens);
      const small = computeChargeDetailed({ inputTokens: estTokens(chars(messages) + input.system.length + 12_000), outputTokens: callMax }, model.pricing, rate).userChargeMicro;
      if (charge + small > deps.budgetMicro()) return done("budget", "The task used its credit budget.");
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
      // task gives up or falls back — one blip must not end a build.
      let attempt = 0;
      for (;;) {
        try {
          res = await call();
          break;
        } catch (e) {
          const n = (e as { name?: string }).name ?? "";
          if (!TRANSIENT.has(n) || attempt >= TRANSIENT_RETRIES || Date.now() > Math.min(deps.deadline, hard)) throw e;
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
      // throttling on Opus halfway through ended the whole build (seen 6x in the quality eval).
      const next = deps.models[modelIndex + 1];
      const canSwitch = next && (!anySuccess || (next.provider === model.provider && TRANSIENT.has(name)));
      if (canSwitch && (UNAVAILABLE.has(name) || TRANSIENT.has(name))) {
        modelIndex++;
        // Reasoning blocks are signed by the model that wrote them; another model must not get them.
        if (anySuccess) for (const m of messages) if (m.content) m.content = m.content.filter((b) => !("reasoningContent" in b && b.reasoningContent));
        await deps.onEvent({ kind: "model", model: deps.models[modelIndex]!.id, text: `${model.label} is unavailable right now, so ${deps.models[modelIndex]!.label} is continuing this task.` });
        turn--;
        continue;
      }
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
    charge += c.userChargeMicro;
    raw += c.rawCostMicro;
    await Promise.resolve(deps.onCharge?.(charge)).catch(() => undefined);
    calls.push({ model: model.id, ...usage, latencyMs: Date.now() - started, chargeMicro: c.userChargeMicro, rawMicro: c.rawCostMicro, stopReason: res.stopReason });

    const content = res.output?.message?.content ?? [];
    messages.push({ role: "assistant", content });
    const text = content.map((b) => ("text" in b ? (b.text ?? "") : "")).join("").trim();
    if (text) {
      finalText = text;
      if (!plan.length) plan = parsePlanText(text);
      await deps.onEvent({ kind: "text", text });
    }

    const uses = content.filter((b): b is ContentBlock.ToolUseMember => "toolUse" in b && Boolean(b.toolUse));
    if (res.stopReason === "tool_use" && uses.length) {
      const results: ContentBlock[] = [];
      for (const u2 of uses) {
        const { toolUseId, name, input: toolInput } = u2.toolUse!;
        toolCalls++;
        if (await deps.isCancelled()) return done("user");
        if (Date.now() >= hard) {
          results.push({ toolResult: { toolUseId, status: "error", content: [{ text: JSON.stringify({ ok: false, error: "Out of time: this step was not run. Finish now with a <summary> of what is done and what isn't." }) }] } });
          continue;
        }
        if (toolCalls > maxToolCalls) {
          results.push({ toolResult: { toolUseId, status: "error", content: [{ text: JSON.stringify({ ok: false, error: "Tool call limit reached. Finish now and report what is done and what isn't." }) }] } });
          continue;
        }
        await deps.onEvent({ kind: "tool_start", tool: name });
        const { result, ok, summary } = await runTool(name!, toolInput, deps.ctx);
        const sig = `${name}:${JSON.stringify(toolInput).slice(0, 500)}`;
        if (!ok) {
          const n = (failures.get(sig) ?? 0) + 1;
          failures.set(sig, n);
          if (n >= SAME_FAILURE_STOP) {
            await deps.onEvent({ kind: "tool_end", tool: name, summary, ok });
            return done("loop", `The same step failed ${n} times: ${summary}`);
          }
          if (n >= SAME_FAILURE_WARN) result.note = `This exact call has failed ${n} times. Change your approach, or stop and report the problem.`;
        }
        await deps.onEvent({ kind: "tool_end", tool: name, summary, ok });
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
      messages.push({ role: "user", content: [{ text: "Your reply was cut off at the length limit. Continue with smaller steps (one file per write_file call)." }] });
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

    // The model says it's finished: check independently before accepting.
    await deps.onEvent({ kind: "verify", text: "Checking the result" });
    verification = await deps.verify();
    await deps.onEvent({ kind: "verify", ok: verification.ok, text: verification.ok ? "Checks passed" : `Checks found ${verification.failures.length} problem(s)` });
    if (verification.ok || repairRounds >= MAX_REPAIR_ROUNDS) return done();
    if (outputTokensForTime(hard - Date.now()) < MIN_TURN_OUTPUT_TOKENS) return done("time", "No time left for a repair round.");
    repairRounds++;
    await deps.onEvent({ kind: "repair", text: `Repair round ${repairRounds} of ${MAX_REPAIR_ROUNDS}` });
    messages.push({
      role: "user",
      content: [
        {
          text: `Codaq's automatic check after your changes found problems:\n${verification.failures.map((f) => `- ${f}`).join("\n")}\n\nReproduce, fix the root cause with the smallest change, rerun the relevant check, then finish with an updated <summary>. This is repair round ${repairRounds} of ${MAX_REPAIR_ROUNDS}.`,
        },
      ],
    });
  }
  return done("limit", "The task reached the maximum number of steps.");
}

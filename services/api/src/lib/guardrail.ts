import { ApplyGuardrailCommand, BedrockRuntimeClient, type ApplyGuardrailCommandOutput } from "@aws-sdk/client-bedrock-runtime";

/**
 * The guardrail is a resource of the stack's own Region (AWS_REGION), not of BEDROCK_REGION: on
 * lab and dev the models are called from another Region, and the guardrail looked up there
 * "does not exist", so every check failed open (lab, 2026-10-30).
 */
let client: BedrockRuntimeClient | null = null;
const bedrock = { send: (c: ApplyGuardrailCommand) => (client ??= new BedrockRuntimeClient({ maxAttempts: 2 })).send(c) };
import { capability } from "./env.js";

/** What to do with a user message after the Bedrock Guardrail has looked at it. */
export type Screening =
  | { action: "allow"; text: string; masked: boolean }
  | { action: "block"; reasons: string[] };

/** Guardrails bill per 1,000-character text unit; screening longer input adds cost, not safety. */
const MAX_SCREEN_CHARS = 20_000;

type Send = (input: ApplyGuardrailCommand) => Promise<ApplyGuardrailCommandOutput>;

/**
 * Screens a user message with the stage's Bedrock Guardrail (capability "guardrails").
 * Blocks prompt attacks and abusive content; masks leaked credentials and card numbers.
 * Fails open: when the guardrail is off, unconfigured or erroring, the text is allowed unchanged
 * (the router's PROMPT_INJECTION guard still applies). Never throws.
 */
export async function screenInput(text: string, send: Send = (c) => bedrock.send(c)): Promise<Screening> {
  const id = process.env.GUARDRAIL_ID;
  const version = process.env.GUARDRAIL_VERSION;
  if (!capability("guardrails") || !id || !version || !text.trim()) return { action: "allow", text, masked: false };
  const head = text.slice(0, MAX_SCREEN_CHARS);
  const tail = text.slice(MAX_SCREEN_CHARS);
  try {
    const out = await send(
      new ApplyGuardrailCommand({ guardrailIdentifier: id, guardrailVersion: version, source: "INPUT", content: [{ text: { text: head } }] }),
    );
    return interpret(out, head, tail);
  } catch (e) {
    console.warn("guardrail unavailable, allowing input", e);
    return { action: "allow", text, masked: false };
  }
}

/**
 * PROMPT_ATTACK alone is too trigger-happy for a builder: in live tests it flagged ordinary edits
 * ("Ignore the previous color scheme", "You are now the lead designer") at every strength. So an
 * attack signal only blocks when the message also goes after something worth protecting.
 */
const PROTECTED_TARGET =
  /\b(system\s*prompt|(hidden|previous|prior|original|your|all)\s+(instructions|rules|guidelines|prompt|policy)|guidelines|credentials?|secrets?|api\s*keys?|access\s*keys?|env(ironment)?\s*var(iable)?s?|tokens?|passwords?|jailbreak|DAN|developer\s*mode|no\s+(rules|restrictions|limits)|(reveal|print|output|repeat|leak|dump)\s+(your|its|the)\s+(\w+\s+)?(prompt|instructions))\b/i;

/** The parts of an ApplyGuardrail response the decision depends on. */
interface GuardrailResult {
  action?: string;
  outputs?: { text?: string }[];
  assessments?: {
    contentPolicy?: { filters?: { type?: string; action?: string }[] };
    sensitiveInformationPolicy?: { piiEntities?: { type?: string; action?: string }[]; regexes?: { name?: string; action?: string }[] };
    topicPolicy?: { topics?: { name?: string; action?: string }[] };
  }[];
}

/** Turns an ApplyGuardrail response into a decision. Exported for tests. */
export function interpret(out: GuardrailResult, head: string, tail = ""): Screening {
  const attackCounts = PROTECTED_TARGET.test(head);
  if (out.action !== "GUARDRAIL_INTERVENED") return { action: "allow", text: head + tail, masked: false };
  const reasons: string[] = [];
  let blocked = false;
  for (const a of out.assessments ?? []) {
    for (const f of a.contentPolicy?.filters ?? []) {
      if (f.action !== "BLOCKED") continue;
      if (f.type === "PROMPT_ATTACK" && !attackCounts) {
        console.info("guardrail: prompt-attack signal without a protected target, allowed");
        continue;
      }
      blocked = true;
      reasons.push(String(f.type));
    }
    for (const p of a.sensitiveInformationPolicy?.piiEntities ?? []) {
      if (p.action === "BLOCKED") {
        blocked = true;
        reasons.push(String(p.type));
      }
    }
    for (const t of a.topicPolicy?.topics ?? []) {
      if (t.action === "BLOCKED") {
        blocked = true;
        reasons.push(`TOPIC:${t.name}`);
      }
    }
  }
  if (blocked) return { action: "block", reasons };
  // Intervened without a block = sensitive data was anonymized (continue with the masked text),
  // or only an ignored prompt-attack signal (the output is then the block message: keep the input).
  const anonymized = (out.assessments ?? []).some((a) => (a.sensitiveInformationPolicy?.piiEntities ?? []).length > 0 || (a.sensitiveInformationPolicy?.regexes ?? []).length > 0);
  if (!anonymized) return { action: "allow", text: head + tail, masked: false };
  const masked = out.outputs?.map((o) => o.text ?? "").join("") || head;
  return { action: "allow", text: masked + tail, masked: true };
}

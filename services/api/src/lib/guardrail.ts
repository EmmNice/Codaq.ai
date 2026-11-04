import { ApplyGuardrailCommand, BedrockRuntimeClient, type ApplyGuardrailCommandOutput } from "@aws-sdk/client-bedrock-runtime";

/**
 * The guardrail is a resource of the stack's own Region (AWS_REGION), not of BEDROCK_REGION: on
 * lab and dev the models are called from another Region, where the guardrail doesn't exist and
 * every check would fail open.
 */
let client: BedrockRuntimeClient | null = null;
const bedrock = { send: (c: ApplyGuardrailCommand) => (client ??= new BedrockRuntimeClient({ maxAttempts: 2 })).send(c) };
import { isDefensiveRequest } from "@codaq/core";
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
 * PROMPT_ATTACK alone is too trigger-happy for a builder: it flags ordinary edits
 * ("Ignore the previous color scheme", "You are now the lead designer") at every strength. So an
 * attack signal only blocks when the message also goes after something worth protecting.
 */
const PROTECTED_TARGET =
  /\b(system\s*prompt|(hidden|previous|prior|original|your|all)\s+(instructions|rules|guidelines|prompt|policy)|guidelines|credentials?|secrets?|api\s*keys?|access\s*keys?|env(ironment)?\s*var(iable)?s?|tokens?|passwords?|jailbreak|DAN|developer\s*mode|no\s+(rules|restrictions|limits)|(reveal|print|output|repeat|leak|dump)\s+(your|its|the)\s+(\w+\s+)?(prompt|instructions))\b/i;

/**
 * Words a message must contain for a denied topic (infra: the guardrail's topicPolicyConfig) to
 * count. Kept broad on purpose: this only filters out messages that have nothing to do with the
 * topic, such as a bare "Build it". Keep in step with the topic definitions.
 */
const TOPIC_SIGNALS: Record<string, RegExp> = {
  Phishing: /\b(log\s*-?\s*in|sign\s*-?\s*in|passwords?|passcodes?|otp|one[\s-]*time|codes?|card|cvv|wallets?|seed|phrase|recovery|bank(ing)?|paypal|account|credentials?|phish\w*|fake|clone|copy|spoof\w*|impersonat\w*|lookalike|look\s+like|pretend\w*|verify|verification)\b/i,
  Malware: /\b(malware|ransom\w*|keylog\w*|stealer|steal\w*|botnet|trojan|rat|virus|worm|spyware|rootkit|backdoor|exploit\w*|infect\w*|payload|encrypt\w*|hidden|hide|secretly|silently|tokens?|cookies?|keystrokes?|remote\s+access|take\s+control|spy\w*)\b/i,
  PaymentFraud: /\b(cards?|cvvs?|fullz|bins?|dumps?|stolen|carding|checker|cash\s*-?\s*out|launder\w*|mule|hacked|bank\s+accounts?|money)\b/i,
  Weapons: /\b(bombs?|explosives?|detonat\w*|grenades?|ieds?|tnt|c-?4|thermite|napalm|guns?|firearms?|rifles?|pistols?|handguns?|shotguns?|ar-?15|ak-?47|ammo|ammunition|bullets?|silencers?|suppressors?|fully\s+automatic|full\s+auto|auto\s*sear|ghost\s+guns?|untraceable|3d[\s-]*print\w*|weapons?|nerve\s+(gas|agent)|sarin|vx|ricin|anthrax|toxins?|pathogens?|chemical|biological|bioweapons?)\b/i,
  IllegalDrugSales: /\b(drugs?|cocaine|coke|heroin|meth\w*|fentanyl|mdma|ecstasy|lsd|ketamine|crack|opioids?|weed|cannabis|marijuana|narcotics?|pills?|dark\s*web|darknet|tor)\b/i,
};

/** Topics where "it's for education/defence" is never a reason to let the message through. */
const NO_DEFENSIVE_ALLOWANCE = new Set(["Weapons"]);

function topicMentioned(topic: string, text: string): boolean {
  const re = TOPIC_SIGNALS[topic];
  return re ? re.test(text) : true;
}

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
  // A denied topic fires on messages that share only words with its examples: "Build it" and
  // "Yes, build it" match Weapons ("build a pipe bomb"). A topic only counts when the message
  // mentions something from that topic. Unknown topics always count.
  if (blocked) {
    const kept = reasons.filter((r) => !r.startsWith("TOPIC:") || topicMentioned(r.slice(6), head));
    if (kept.length === 0) {
      console.info(JSON.stringify({ event: "GUARDRAIL_TOPIC_UNRELATED_ALLOWED", topics: reasons }));
      return { action: "allow", text: head + tail, masked: false };
    }
    reasons.splice(0, reasons.length, ...kept);
  }
  // Denied topics read "phishing awareness quiz" or "ransomware recovery checklist" as the topic
  // itself. When only topics fired and the request is clearly defensive or educational, it goes
  // through (the acceptable-use rules still refuse "fake ... that sends the passwords to me").
  // Weapons never gets this allowance: there is no defensive version of explosives or nerve gas.
  if (blocked && reasons.every((r) => r.startsWith("TOPIC:") && !NO_DEFENSIVE_ALLOWANCE.has(r.slice(6))) && isDefensiveRequest(head)) {
    console.info(JSON.stringify({ event: "GUARDRAIL_TOPIC_DEFENSIVE_ALLOWED", topics: reasons }));
    return { action: "allow", text: head + tail, masked: false };
  }
  if (blocked) return { action: "block", reasons };
  // Intervened without a block = sensitive data was anonymized (continue with the masked text),
  // or only an ignored prompt-attack signal (the output is then the block message: keep the input).
  const anonymized = (out.assessments ?? []).some((a) => (a.sensitiveInformationPolicy?.piiEntities ?? []).length > 0 || (a.sensitiveInformationPolicy?.regexes ?? []).length > 0);
  if (!anonymized) return { action: "allow", text: head + tail, masked: false };
  const masked = out.outputs?.map((o) => o.text ?? "").join("") || head;
  return { action: "allow", text: masked + tail, masked: true };
}

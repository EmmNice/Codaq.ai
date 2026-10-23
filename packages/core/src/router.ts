import { isModelId, MODELS, type ModelId } from "./models.js";

/**
 * Request routing: two independent decisions for every message.
 *
 *  1. INTENT — what the user wants. Decides the MODE:
 *       conversation  greetings, thanks, small talk          → chat mode (no files)
 *       question      explain / how / why / advice           → chat mode (no files)
 *       build         create a new app, page or feature      → agent mode
 *       change        modify, fix or remove something        → agent mode
 *     Classified from the LATEST message only, by Nova Micro, with a heuristic fallback.
 *     It runs even when the user picked a model, because the model choice says nothing
 *     about whether they want code written.
 *
 *  2. MODEL — which model handles it: the user's pick, or the cheapest suitable one.
 */
export type Intent = "conversation" | "question" | "build" | "change";
export type Mode = "chat" | "agent";
export type Complexity = "light" | "standard" | "heavy";

export const INTENT_MODE: Record<Intent, Mode> = {
  conversation: "chat",
  question: "chat",
  build: "agent",
  change: "agent",
};

export const INTENTS: readonly Intent[] = ["conversation", "question", "build", "change"];

export const INTENT_SYSTEM_PROMPT = `You route messages sent to Codaq, an AI app builder.
Classify ONLY the user's latest message. Reply with exactly two words: <intent> <size>

intent:
- conversation: greeting, thanks, small talk, or a message with no request ("hello", "hi there", "thanks!", "ok")
- question: asks for information, an explanation or advice and does not ask to change the project ("what is React?", "how does auth work here?", "which database should I use?")
- build: asks to create a new app, page, component or feature ("build a CRM", "add a login page", "make me a portfolio")
- change: asks to modify, fix, restyle, rename or remove existing code ("make the header blue", "fix the error", "remove the footer")

size (effort needed): light | standard | heavy
Do not assume a build just because the project is empty.`;

const SIZES: readonly Complexity[] = ["light", "standard", "heavy"];

export function parseIntentOutput(text: string): { intent: Intent; complexity: Complexity } | null {
  const words = text.toLowerCase().match(/[a-z]+/g) ?? [];
  const intent = words.find((w) => (INTENTS as readonly string[]).includes(w)) as Intent | undefined;
  if (!intent) return null;
  const complexity = (words.find((w) => (SIZES as readonly string[]).includes(w)) as Complexity | undefined) ?? "standard";
  return { intent, complexity };
}

// ── Heuristic fallback (used when the classifier is unavailable) ─────────────
const BUILD_VERBS = /\b(build|create|make|generate|scaffold|develop|design|implement|set up|setup|write|code|add|integrate|connect)\b/i;
const CHANGE_VERBS = /\b(change|fix|update|modify|edit|rename|remove|delete|replace|move|refactor|restyle|resize|improve|tweak|adjust|convert|translate|debug|optimi[sz]e|clean up)\b/i;
const QUESTION_START = /^(what|why|how|when|where|which|who|can you explain|explain|tell me|is it|are there|does|do you|should|could you explain|what's|whats)\b/i;
const SMALL_TALK = /^(h(i|ello|ey|owdy)|yo|sup|good (morning|afternoon|evening)|thanks?( you)?|thx|ty|ok(ay)?|cool|nice|great|awesome|bye|see you|how are you|who are you|what can you do)\b[\s!.?,]*([a-z]+[\s!.?,]*){0,4}$/i;
const ARTIFACT = /\b(app|website|site|page|dashboard|component|feature|api|backend|frontend|form|button|header|footer|navbar|screen|landing|store|shop|crm|database|login|auth|chart|table|game|bot|tool|portfolio|blog)\b/i;
const HEAVY = /\b(refactor|architecture|migrate|rewrite|entire|whole|multi[- ]tenant|microservices?|full[- ]stack|auth(entication)?|payments?|database schema)\b/i;

export function heuristicIntent(prompt: string, hasFiles: boolean): { intent: Intent; complexity: Complexity } {
  const p = prompt.trim();
  const size = (): Complexity => (HEAVY.test(p) ? "heavy" : p.length < 80 ? "light" : "standard");

  if (SMALL_TALK.test(p) && !ARTIFACT.test(p)) return { intent: "conversation", complexity: "light" };
  if (QUESTION_START.test(p) || (p.endsWith("?") && !/^(can|could|would|will) you\b/i.test(p))) {
    // "How do I add a login page?" is a question; "Can you add a login page?" is a request.
    return { intent: "question", complexity: "light" };
  }
  if (CHANGE_VERBS.test(p) && hasFiles) return { intent: "change", complexity: size() };
  if (BUILD_VERBS.test(p) || ARTIFACT.test(p)) return { intent: hasFiles && !/\bnew\b/i.test(p) ? "change" : "build", complexity: size() };
  // Anything else without a request (e.g. "I'm a baker") is conversation, not a build.
  return { intent: p.split(/\s+/).length <= 6 ? "conversation" : "question", complexity: "light" };
}

// ── Model choice ────────────────────────────────────────────────────────────
const AUTO_MODEL: Record<Mode, Record<Complexity, ModelId>> = {
  chat: { light: "claude-haiku-4-5", standard: "claude-haiku-4-5", heavy: "claude-sonnet-4-6" },
  agent: { light: "claude-haiku-4-5", standard: "claude-sonnet-4-6", heavy: "claude-sonnet-4-6" },
};

export interface RouteDecision {
  intent: Intent;
  mode: Mode;
  complexity: Complexity;
  model: ModelId;
  /** How the intent was decided. */
  reason: "classifier" | "heuristic";
}

export function decideRoute(input: {
  requestedModel?: string | null;
  classifierOutput?: string | null;
  prompt: string;
  fileCount: number;
}): RouteDecision {
  if (input.requestedModel && input.requestedModel !== "auto") {
    if (!isModelId(input.requestedModel) || !MODELS[input.requestedModel].selectable) {
      throw new Error(`Model not available: ${input.requestedModel}`);
    }
  }
  const classified = input.classifierOutput ? parseIntentOutput(input.classifierOutput) : null;
  const { intent, complexity } = classified ?? heuristicIntent(input.prompt, input.fileCount > 0);
  // A "change" to a project with no files is really a build.
  const finalIntent: Intent = intent === "change" && input.fileCount === 0 ? "build" : intent;
  const mode = INTENT_MODE[finalIntent];
  const model =
    input.requestedModel && input.requestedModel !== "auto" ? (input.requestedModel as ModelId) : AUTO_MODEL[mode][complexity];
  return { intent: finalIntent, mode, complexity, model, reason: classified ? "classifier" : "heuristic" };
}

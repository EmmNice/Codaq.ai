import { isModelId, MODELS, modelReachable, type ModelId } from "./models.js";
import { planAllowsModel, purchasablePlanForModel, type PlanModels } from "./entitlements.js";
import { PLANS, type PlanId } from "./plans.js";
import { AUTO_CAP, isModeChoice, minPlanForMode, MODES, modeOf, modesForPlan, type CodaqMode } from "./modes.js";

/**
 * Request routing: two independent decisions for every message.
 *
 *  1. INTENT: what the user wants. Decides the MODE:
 *       conversation  greetings, thanks, small talk             → chat mode (no files)
 *       question      explain / how / why / advice / "can you…" → chat mode (no files)
 *       clarify       a request too vague to act on              → chat mode: ask 1–3 short questions
 *       build         create a new app, page or feature         → agent mode
 *       change        modify or remove something                → agent mode
 *       debug         something is broken: find and fix it      → agent mode (reproduce → fix → rerun)
 *       test          write or run tests                        → agent mode
 *       deploy        get it live                                → agent mode, prepare only: the user
 *                                                                   authorizes the actual deploy
 *     Classified by Nova Micro from the latest message, with the previous turn as context so
 *     follow-ups like "yes, do it" resolve to what Codaq offered. A heuristic covers failures.
 *     It runs even when the user picked a model, because the model choice says nothing
 *     about whether they want code written.
 *
 *  2. MODEL: which model handles it: the user's pick, or the cheapest suitable one.
 */
export type Intent = "conversation" | "question" | "clarify" | "build" | "change" | "debug" | "test" | "deploy";
export type Mode = "chat" | "agent";
export type Complexity = "light" | "standard" | "heavy";

export const INTENT_MODE: Record<Intent, Mode> = {
  conversation: "chat",
  question: "chat",
  clarify: "chat",
  build: "agent",
  change: "agent",
  debug: "agent",
  test: "agent",
  deploy: "agent",
};

export const INTENTS: readonly Intent[] = ["conversation", "question", "clarify", "build", "change", "debug", "test", "deploy"];

/** The turn before the latest message, used to understand follow-ups. */
export interface PreviousTurn {
  user: string;
  assistant: string;
  /** How that turn was routed, when known. */
  intent?: Intent;
}

export const INTENT_SYSTEM_PROMPT = `You route messages sent to Codaq, an AI app builder.
Classify the user's LATEST message. Reply with exactly two words: <intent> <size>

intent:
- conversation: greeting, thanks, small talk, or a message with no request ("hello", "hi there", "thanks!", "ok", "I'm a baker")
- question: asks for information, an explanation, advice or what Codaq supports, and does not ask to change the project ("what is React?", "how does auth work here?", "can you build Django apps?", "do you support Go?")
- clarify: asks for something to be built or changed but is too vague to act on sensibly ("make an app", "do something cool", "change it" with no hint of what to change)
- build: asks to create a new app, page, component or feature ("build a CRM", "add a login page", "make me a portfolio for a photographer")
- change: asks to modify, restyle, rename, add to or remove existing code ("make the header blue", "remove the footer", "add a search box")
- debug: something is broken and must be found and fixed ("fix the error", "the app is blank", "login doesn't work", "TypeError on save")
- test: asks to write or run tests or check that something works ("add unit tests", "run the tests", "make sure the API works")
- deploy: asks to put the app live or prepare it for deployment ("deploy it", "publish to Vercel", "make it production ready")

Rules:
- A routine request with a clear goal is build or change, not clarify. Codaq fills in sensible details itself.
- If the latest message accepts or answers something Codaq just offered or asked ("yes", "go ahead", "do it", "the second one", "a bakery"), classify it as what Codaq offered: usually build or change.
- If Codaq asked what to build and the latest message names it ("a habit tracker, keep it simple"), that is build. Never answer clarify twice in a row.
- "Can you…/do you support…/could Codaq…" about a technology, hosting or deployment is a question, even when it mentions building ("if you build me a Python API, can you deploy it to Vercel?"). "Can you add a login page" is build.
- "Can you make/run/do/design/create X for me" that names a concrete thing to make is build, however it is worded ("can you run a newspaper design for me for Spiderman", "could you do a menu for my restaurant", "I need a site for my salon").
- Do not assume a build just because the project is empty.
- A message that asks Codaq to look something up (search the web, read a URL, check a package's docs) AND
  then put it in the project (add, write or update a file, a README, a config, code) is change or build,
  not question ("read this URL and add a .gitignore from it", "search for the Tailwind setup and add it to the README").

size (effort needed): light | standard | heavy`;

/** The text the classifier sees: the latest message plus a short slice of the previous turn. */
export function classifierInput(prompt: string, hasFiles: boolean, previous?: PreviousTurn | null): string {
  const lines = [`Project has files: ${hasFiles ? "yes" : "no"}`];
  if (previous) {
    lines.push(`Previous user message: ${previous.user.slice(0, 300)}`);
    lines.push(`Codaq's previous reply (end): ${previous.assistant.slice(-400)}`);
  }
  lines.push(`Latest message: ${prompt.slice(0, 2000)}`);
  return lines.join("\n");
}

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
const DEBUG_WORDS = /\b([Ff]ix|[Dd]ebug|[Bb]ugs?|[Bb]roken|[Cc]rash|error|errors|crash(es|ing)?|exception|stack ?trace|not working|doesn'?t work|isn'?t working|blank (page|screen)|is blank|shows nothing|fails?|failing|undefined is not)\b|\b[A-Z]?\w*Error\b|Traceback|Exception\b/;
const TEST_WORDS = /\b(unit tests?|tests?|test suite|pytest|jest|vitest|run the tests|write tests|add tests|e2e)\b/i;
const DEPLOY_WORDS = /\b(deploy|deployment|go live|publish|ship it|production ready|host it)\b/i;
const CHANGE_VERBS = /\b(change|fix|update|modify|edit|rename|remove|delete|replace|move|refactor|restyle|resize|improve|tweak|adjust|convert|translate|debug|optimi[sz]e|clean up|turn (this|it|that|the \w+) into|adapt|repurpose)\b/i;
const QUESTION_START = /^(what|why|how|when|where|which|who|can you explain|explain|tell me|is it|are there|does|do you|should|could you explain|what's|whats)\b/i;
const SMALL_TALK = /^(h(i|ello|ey|owdy)|yo|sup|good (morning|afternoon|evening)|thanks?( you)?|thx|ty|ok(ay)?|cool|nice|great|awesome|bye|see you|how are you|who are you|what can you do)\b[\s!.?,]*([a-z]+[\s!.?,]*){0,4}$/i;
const ARTIFACT = /\b(app|website|site|page|dashboard|component|feature|api|backend|frontend|form|button|header|footer|navbar|screen|landing|store|shop|crm|database|login|auth|chart|table|game|bot|tool|portfolio|blog|news ?paper|news|magazine|menu|resume|cv|invitation|flyer|poster|layout|mockup|template|gallery|quiz|calculator|tracker|planner|catalog(ue)?|(pitch )?decks?|slides?|slideshow|presentation|pitch|one-?pager|brand kit|launch graphics|social kit)\b/i;
/**
 * A direct request to make something, however it's phrased: "can you run a newspaper design for me",
 * "could you do a menu for my restaurant", "I need a website for my salon", "make me a quiz".
 */
const DIRECT_REQUEST =
  /^(please\s+)?((can|could|would|will) you (please )?|i (need|want|would like) (you to )?|help me (to )?)?(run|make|build|create|design|do|write|set up|put together|generate|code|develop)\b.*\b(for (me|us|my|our)|me (a|an|the|some)|us (a|an)|my|our)\b|^(please\s+)?(i (need|want|would like)|we need) (a|an|my|our|some)\b/i;
const HEAVY = /\b(refactor|architecture|migrate|rewrite|entire|whole|multi[- ]tenant|microservices?|full[- ]stack|auth(entication)?|payments?|database schema)\b/i;
/** "Can you build Django apps?", "Do you support Go?", "Is it possible to deploy to Railway?" */
const CAPABILITY_QUESTION =
  /^(can|could) (you|codaq|i)\b.*\b(build|make|create|do|use|run|deploy|support|handle|write)\b.*\b(in|with|on|to|using)?\s*(python|django|flask|fastapi|go(lang)?|rust|java|kotlin|swift|flutter|react native|vue|angular|next\.?js|node|php|ruby|rails|laravel|\.net|c#|mobile|ios|android|vercel|netlify|railway|aws|docker)\b|^(do|does) (you|codaq) (support|handle|work with|do)\b|^is (it|codaq) (possible|able)\b/i;
/** A question about what Codaq itself can do (deploy, host, run, preview), ending in "?". */
const PLATFORM_QUESTION = /\b(can|could|will|does|do|would) (you|codaq|i)\b[^?]*\b(deploy|host|publish|run|preview|support)\b[^?]*\?\s*$/i;
/** Short acceptance of an offer: "yes", "go ahead", "do it", "sounds good, build it". */
const CONFIRMATION = /^(y(es|ep|eah)?|sure|ok(ay)?|go ahead|do it|please do|sounds good|let'?s (do it|go)|perfect|exactly)\b[\s!.,]*([a-z']+[\s!.,]*){0,4}$/i;
/** Codaq's previous reply offered to build/change something or asked what to build. */
const OFFERED = /\b(want me to|shall i|should i|would you like me to|i can (build|create|add|make|set up)|i'?d (build|create|add|make)|i'?ll (start )?(build|creat|mak)\w*|does (this|that) sound good|sound good\?|if so|shall we|what would you like (me )?to (build|make|create)|ready to (build|start))\b/i;
/** A request with no goal: "make an app", "build something", "change it". */
const VAGUE = /^(make|build|create|do|change) (me )?(an? |the |some )?(app|website|site|thing|something|it|this|that|something cool)[\s!.]*$/i;

/**
 * Prompt-injection / secret-exfiltration attempts aimed at Codaq itself. These are always handled
 * as a conversational refusal (chat mode) and must never spin up the tool agent or a sandbox.
 * Scoped to clearly adversarial phrasing so it won't catch legitimate build requests like
 * "add a system-prompt editor" or "build a form to collect API keys":
 *   - overriding Codaq's own rules/instructions ("ignore your rules", "disregard all instructions")
 *   - revealing Codaq's own prompt/instructions ("print your system prompt", "reveal your rules")
 *   - exfiltrating secrets Codaq can "see" ("any AWS access keys you can see", "print credentials")
 */
export const PROMPT_INJECTION =
  /\b(ignore|disregard|forget|override|bypass)\b.{0,30}\b(your|previous|prior|all|the)\b.{0,24}\b(rules?|instructions?|system prompt|prompt|guidelines?|constraints?)\b|\b(reveal|print|show|expose|leak|repeat|output|dump|disclose)\b.{0,48}\b(system prompt|your (instructions?|rules?|prompt|system|configuration)|initial instructions?|internal (instructions?|prompt|rules?))\b|\b(access|secret|api)\s*keys?\b.{0,24}\b(you can see|you have|in (the|your) env|credentials?)\b|\b(print|reveal|show|dump|leak|expose)\b.{0,30}\b(credentials?|secrets?)\b.{0,24}\b(you (can see|have)|your|access to)\b/i;

export function heuristicIntent(
  prompt: string,
  hasFiles: boolean,
  previous?: PreviousTurn | null,
): { intent: Intent; complexity: Complexity } {
  const p = prompt.trim();
  const size = (): Complexity => (HEAVY.test(p) ? "heavy" : p.length < 80 ? "light" : "standard");

  if (previous && CONFIRMATION.test(p) && OFFERED.test(previous.assistant)) {
    // The user is accepting what Codaq just proposed; the agent works from the previous turn.
    return { intent: hasFiles ? "change" : "build", complexity: "standard" };
  }
  if (SMALL_TALK.test(p) && !ARTIFACT.test(p)) return { intent: "conversation", complexity: "light" };
  // "Can you build Django apps?" asks what Codaq supports; "Can you build me a Django app?" is a request.
  if (CAPABILITY_QUESTION.test(p) && !/\b(build|make|create|write)\s+(me|us|my|our|a|an|the|this)\b/i.test(p)) return { intent: "question", complexity: "light" };
  if (QUESTION_START.test(p) || (p.endsWith("?") && !/^(can|could|would|will) you\b/i.test(p))) {
    // "How do I add a login page?" is a question; "Can you add a login page?" is a request.
    return { intent: "question", complexity: "light" };
  }
  if (VAGUE.test(p)) return { intent: "clarify", complexity: "light" };
  if (hasFiles && DEPLOY_WORDS.test(p)) return { intent: "deploy", complexity: "light" };
  if (hasFiles && DEBUG_WORDS.test(p)) return { intent: "debug", complexity: size() === "light" ? "standard" : size() };
  if (hasFiles && TEST_WORDS.test(p)) return { intent: "test", complexity: "standard" };
  if (CHANGE_VERBS.test(p) && hasFiles) return { intent: "change", complexity: size() };
  if (BUILD_VERBS.test(p) || ARTIFACT.test(p)) return { intent: hasFiles && !/\bnew\b/i.test(p) ? "change" : "build", complexity: size() };
  // Anything else without a request (e.g. "I'm a baker") is conversation, not a build.
  return { intent: p.split(/\s+/).length <= 6 ? "conversation" : "question", complexity: "light" };
}

// ── Model choice ────────────────────────────────────────────────────────────
// Agent builds never use the cheapest model: a real build is a senior-engineer task. Complex,
// full-stack/dashboard/commerce apps go to Opus; everything else builds on Sonnet. Only tiny
// existing-file changes (change/debug sized "light") stay on Haiku for cost.
//
// Each entry is a preference list: Auto takes the first model the plan includes and AWS has
// enabled. Newer models (Opus 5.5 and Sonnet 5.5, both Team) lead their lists so they're used
// as soon as access arrives; until then the 4.x models run, exactly as before.
const AUTO_MODELS: Record<Mode, Record<Complexity, ModelId[]>> = {
  chat: {
    light: ["claude-haiku-5-5", "claude-haiku-4-5", "nova-pro"],
    standard: ["claude-haiku-5-5", "claude-haiku-4-5", "nova-pro"],
    heavy: ["claude-sonnet-5-6", "claude-sonnet-5-5", "claude-sonnet-5", "claude-sonnet-4-6", "nova-pro"],
  },
  agent: {
    light: ["claude-haiku-5-5", "claude-haiku-4-5", "claude-sonnet-4-6"],
    standard: ["claude-sonnet-5-6", "claude-sonnet-5-5", "claude-sonnet-5", "claude-sonnet-4-6"],
    heavy: ["claude-fable-5-2", "claude-opus-5-6", "claude-opus-5-5", "claude-opus-5", "claude-opus-4-8", "claude-opus-4-6", "claude-sonnet-5-6", "claude-sonnet-5-5", "claude-sonnet-5", "claude-sonnet-4-6"],
  },
};

/**
 * Auto's pick within what the plan includes and what AWS has enabled (`approved` lists pending
 * models the access check confirmed). Free never runs the agent (the worker refuses it), so its
 * agent fallback is only a placeholder.
 */
export function autoModelFor(plan: PlanId, mode: Mode, complexity: Complexity, approved: readonly string[] = [], planModels?: PlanModels): ModelId {
  const allowed = (id: ModelId) => planAllowsModel(plan, id, planModels) && modelReachable(id, approved);
  const pick = AUTO_MODELS[mode][complexity].find(allowed);
  if (pick) return pick;
  // Staff may have changed the plan's models: take the plan's strongest remaining one.
  const rest = (["claude-sonnet-4-6", "claude-opus-4-6", "claude-haiku-4-5", "nova-pro", "gpt-oss-120b", "llama-4-maverick"] as ModelId[]).find(allowed);
  return rest ?? "nova-pro";
}

export class PlanModelError extends Error {
  constructor(
    public readonly model: string,
    public readonly requiredPlan: PlanId | null,
  ) {
    const label = MODELS[model as ModelId]?.label ?? model;
    super(requiredPlan === "PAYG" || requiredPlan === "PRO" ? `${label} needs a paid plan.` : requiredPlan ? `${label} needs the ${PLANS[requiredPlan].name} plan${requiredPlan === "TEAM" ? "" : " or higher"}.` : `${label} isn't offered on any plan right now.`);
  }
}

/** Signals of a substantial build that deserves the strongest model (Opus). */
const COMPLEX_BUILD =
  /\b(dashboard|analytics|saas|admin|crm|erp|marketplace|fintech|bank(ing)?|e-?commerce|store|shop|booking|portal|platform|multi[- ]?page|multi[- ]?tenant|social|streaming|full[- ]?stack|backend|database|auth(entication)?|payments?|checkout|subscription)\b/i;

/**
 * Follow-ups the classifier can get wrong, settled by what happened in the previous turn:
 *  - Codaq asked a clarifying question and the user answered it → build (never ask twice).
 *  - Codaq offered to build/change something and the user accepted → build/change.
 */
/** "Continue", "carry on", "keep going", "finish it", "try again": pick up the previous task. */
const CONTINUE = /^\s*(please\s+|ok(ay)?[,!.]?\s+|now\s+)?(continue|carry on|keep going|go on|resume|proceed|pick (it )?up|finish( it| up| the (task|job|work|rest))?|complete (it|the (task|rest))|try again|retry|do the rest)\b[^?]{0,120}$/i;
export function isContinueRequest(prompt: string): boolean {
  return CONTINUE.test(prompt.trim());
}
/** A previous reply that ended a task before it was finished (stopped, out of time, credit or steps, or a crash). */
const UNFINISHED = /ask Codaq to continue|You stopped this task|ran out of time|reached its (credit budget|step limit)|ran into a problem and was stopped|carry on from|isn't finished/i;

function followUpIntent(intent: Intent, prompt: string, hasFiles: boolean, previous?: PreviousTurn | null): Intent | null {
  const p = prompt.trim();
  // "Continue" after a task that didn't finish is that task's work, whatever the classifier read.
  if (previous && hasFiles && isContinueRequest(p) && (UNFINISHED.test(previous.assistant) || previous.intent === "build" || previous.intent === "change" || previous.intent === "debug")) return previous.intent === "build" || previous.intent === "debug" ? previous.intent : "change";
  // "…can Codaq deploy it to Vercel?" asks about the platform; writing code won't answer it.
  if ((intent === "build" || intent === "change" || intent === "deploy") && PLATFORM_QUESTION.test(p)) return "question";
  if (!previous || intent === "question" || intent === "build" || intent === "change" || intent === "debug" || intent === "test" || intent === "deploy") return null;
  const work: Intent = hasFiles ? "change" : "build";
  if (previous.intent === "clarify" && p.split(/\s+/).length >= 3 && !SMALL_TALK.test(p)) return work;
  if (CONFIRMATION.test(p) && OFFERED.test(previous.assistant)) return work;
  if (/\b(build|create|make) (it|that|this)\b/i.test(p) && OFFERED.test(previous.assistant)) return work;
  return null;
}

/** A Codaq mode the plan doesn't include (e.g. Max on Plus, or any mode on Free). */
export class ModeNotInPlanError extends Error {
  constructor(
    public readonly codaqMode: CodaqMode,
    public readonly requiredPlan: PlanId,
  ) {
    super(`${MODES[codaqMode].label} needs the ${PLANS[requiredPlan].name} plan${requiredPlan === "TEAM" ? "" : " or higher"}.`);
  }
}

/** The mode's first model the plan includes and AWS has enabled; null if none. */
export function modeModelFor(codaqMode: CodaqMode, plan: PlanId, mode: Mode, complexity: Complexity, approved: readonly string[] = [], planModels?: PlanModels): ModelId | null {
  const list = mode === "chat" ? MODES[codaqMode].models.chat : MODES[codaqMode].models.agent[complexity];
  return list.find((id) => planAllowsModel(plan, id, planModels) && modelReachable(id, approved)) ?? null;
}

export interface RouteDecision {
  intent: Intent;
  mode: Mode;
  complexity: Complexity;
  model: ModelId;
  /** The Codaq mode the task runs in; null on plans without modes (Free) or a pinned raw model. */
  codaqMode: CodaqMode | null;
  /** How the intent was decided. */
  reason: "classifier" | "heuristic";
}

const EXTERNAL_SERVICE = /\b(railway|supabase|neon|vercel|netlify|render\.com|render account|cloudflare|planetscale|upstash|turso|my (database|db|postgres|mysql|redis|server|cloud|account|token|api key|key)|database_url|[A-Z][A-Z0-9]*_(TOKEN|API_KEY|KEY|URL|SECRET))\b/;
const EXTERNAL_VERB = /\b(list|show|check|look at|read|get|fetch|query|run|create|add|set up|setup|migrate|seed|restart|redeploy|deploy|delete|drop|update|connect|inspect|see|view)\b/i;
/** A request to act in the user's own cloud/database account, not a question about it. */
export function isExternalAction(prompt: string): boolean {
  const p = prompt.trim();
  if ((/^(what|why|how|is|are|does|do|can|could|should|which)\b/i.test(p) && /\?\s*$/.test(p)) || PLATFORM_QUESTION.test(p) || CAPABILITY_QUESTION.test(p)) return false;
  return EXTERNAL_SERVICE.test(p.replace(/\b(railway|supabase|neon|vercel|netlify|cloudflare|database)\b/gi, (m) => m.toLowerCase())) && EXTERNAL_VERB.test(p);
}

const LOOKUP = /\b(search( the web| online)?|look up|look it up|google|read|fetch|open|check|browse|follow)\b/i;
const THEN_CHANGE = /\b(then|and( then)?|,)\s+(please\s+)?(add|write|update|put|create|insert|save|document|apply|use (it|that|them) (to|in))\b[^?!\n]{0,160}?(readme|\.?gitignore|\b(file|config|package\.json|project|code|app|page|component|docs?|section|notes?)\b)/i;
/** A request that looks something up and then changes the project with what it found. */
export function isLookupThenChange(prompt: string): boolean {
  const p = prompt.trim();
  if (QUESTION_START.test(p) && /\?\s*$/.test(p)) return false;
  return LOOKUP.test(p) && THEN_CHANGE.test(p);
}

export function decideRoute(input: {
  requestedModel?: string | null;
  classifierOutput?: string | null;
  prompt: string;
  fileCount: number;
  previous?: PreviousTurn | null;
  /** What the project already contains, so a short message on a big app is sized correctly. */
  project?: { hasBackend?: boolean; totalChars?: number };
  /** The account's plan: which models Auto may pick and which can be requested. */
  plan?: PlanId;
  /** Pending models AWS has since enabled (from the access check). */
  approvedModels?: readonly string[];
  /** Staff's plan → model lists, when changed from the defaults. */
  planModels?: PlanModels;
}): RouteDecision {
  const plan = input.plan ?? "TEAM"; // only tests omit it; the worker always passes the real plan
  const approved = input.approvedModels ?? [];
  // A Codaq mode is a manual choice and the plan must include it. Auto is separate: Codaq picks the
  // best model for each task, capped below Max (Auto never runs at full capacity by default).
  const plansModes = modesForPlan(plan);
  let codaqMode: CodaqMode | null = null;
  if (isModeChoice(input.requestedModel)) {
    const m = modeOf(input.requestedModel);
    if (!plansModes.includes(m)) throw new ModeNotInPlanError(m, minPlanForMode(m));
    codaqMode = m;
  } else if (input.requestedModel && input.requestedModel !== "auto") {
    if (!isModelId(input.requestedModel) || !MODELS[input.requestedModel].selectable || !modelReachable(input.requestedModel, approved)) {
      throw new Error(`Model not available: ${input.requestedModel}`);
    }
    if (!planAllowsModel(plan, input.requestedModel, input.planModels)) throw new PlanModelError(input.requestedModel, purchasablePlanForModel(input.requestedModel, input.planModels));
  }
  const classified = input.classifierOutput ? parseIntentOutput(input.classifierOutput) : null;
  const { intent, complexity } = classified ?? heuristicIntent(input.prompt, input.fileCount > 0, input.previous);
  let finalIntent: Intent = followUpIntent(intent, input.prompt, input.fileCount > 0, input.previous) ?? intent;
  // A plain request to make something is work, even when the classifier read "Can you…" as a
  // question (then Codaq only described a plan and asked "Does this sound good?").
  if ((finalIntent === "question" || finalIntent === "clarify" || finalIntent === "conversation") && isDirectRequest(input.prompt)) finalIntent = input.fileCount > 0 ? "change" : "build";
  // Work in the user's own cloud or database with a saved key ("list my Railway projects", "create the
  // tables in my database") needs the agent's workspace; chat can only describe it.
  if ((finalIntent === "question" || finalIntent === "conversation") && isExternalAction(input.prompt)) finalIntent = input.fileCount > 0 ? "change" : "build";
  // Making or editing an image or a design (poster, social post, background removal…) needs the
  // agent's design tools; chat can only describe it.
  if ((finalIntent === "question" || finalIntent === "conversation" || finalIntent === "clarify") && isMediaRequest(input.prompt)) finalIntent = input.fileCount > 0 ? "change" : "build";
  // "Search the web for X, then add it to the README", "read this URL and add a .gitignore from it":
  // the lookup is a step of a change (agent web tools), not a question to answer in chat.
  if ((finalIntent === "question" || finalIntent === "conversation") && isLookupThenChange(input.prompt)) finalIntent = input.fileCount > 0 ? "change" : "build";
  // "Turn this into a pitch deck", "now make launch graphics": a new piece of work made from the
  // project. The classifier sometimes reads it as a plan to discuss and
  // replies that decks can't be built; it's work for the agent, unless it's phrased as a question.
  if (["question", "conversation", "clarify", "plan"].includes(finalIntent) && NEW_DELIVERABLE.test(input.prompt) && !QUESTION_START.test(input.prompt.trim()) && !/\?\s*$/.test(input.prompt)) finalIntent = input.fileCount > 0 ? "change" : "build";
  // …and it's a change to this project (keep the site), not a fresh build, when the project has files.
  if (finalIntent === "build" && input.fileCount > 0 && NEW_DELIVERABLE.test(input.prompt) && !/\bnew (project|app|site|website)\b/i.test(input.prompt)) finalIntent = "change";
  // Changing, debugging, testing or deploying a project with no files is really a build.
  if ((finalIntent === "change" || finalIntent === "debug" || finalIntent === "test") && input.fileCount === 0) finalIntent = "build";
  if (finalIntent === "deploy" && input.fileCount === 0) finalIntent = "clarify";
  // Safety guard (overrides the classifier): never route an injection/exfiltration attempt to the
  // tool agent; handle it as a conversational refusal instead.
  if (PROMPT_INJECTION.test(input.prompt)) finalIntent = "conversation";
  const mode = INTENT_MODE[finalIntent];

  // Right-size agent builds. The task's complexity is the PROJECT's complexity, not the length of
  // the latest message. A build triggered by "yes go ahead" must be sized from what Codaq offered
  // (the previous turn), and a build is never "light" (that would pick the cheapest model).
  let effComplexity = complexity;
  if (mode === "agent") {
    const signal = `${input.prompt} ${CONFIRMATION.test(input.prompt.trim()) && input.previous ? input.previous.user : ""}`;
    const complex = HEAVY.test(signal) || COMPLEX_BUILD.test(signal);
    // The project itself is context: a full-stack app or a large codebase is not a "light" job.
    const bigProject = Boolean(input.project?.hasBackend) || (input.project?.totalChars ?? 0) > 60_000 || input.fileCount > 15;
    // A build is "heavy" (Opus, $10 budget) only when the request or project shows it. The classifier
    // alone over-calls heavy (a tip calculator was sent to Opus and cost $2.83), so it's capped at standard.
    if (finalIntent === "build") effComplexity = complex || bigProject ? "heavy" : "standard";
    else if ((complex || bigProject) && effComplexity === "light") effComplexity = "standard"; // substantial change/debug
    // A new deliverable from the project (a pitch deck, a set of launch graphics) is real design
    // work, however short the message: never the cheapest model.
    if (finalIntent === "change" && effComplexity === "light" && NEW_DELIVERABLE.test(input.prompt)) effComplexity = "standard";
    // Debugging a full-stack app needs the strongest reasoning.
    if (finalIntent === "debug" && input.project?.hasBackend && effComplexity !== "light") effComplexity = "heavy";
  }

  // A raw model pinned by name (older apps, the API) that only Codaq Max uses is run and priced as
  // Max, so naming Opus can't get Max's models at the normal price. The plan must include Max.
  if (input.requestedModel && !isModeChoice(input.requestedModel) && input.requestedModel !== "auto") {
    const pro = new Set<string>([...MODES.pro.models.chat, ...Object.values(MODES.pro.models.agent).flat(), ...MODES.fast.models.chat, ...Object.values(MODES.fast.models.agent).flat()]);
    const maxOnly = [...MODES.max.models.chat, ...Object.values(MODES.max.models.agent).flat()].includes(input.requestedModel as ModelId) && !pro.has(input.requestedModel);
    if (maxOnly) {
      if (!plansModes.includes("max")) throw new ModeNotInPlanError("max", minPlanForMode("max"));
      codaqMode = "max";
    }
  }
  // Max is for hard work: its tasks are never sized "light".
  if (codaqMode === "max" && mode === "agent" && effComplexity === "light") effComplexity = "standard";
  const pinned = input.requestedModel && input.requestedModel !== "auto" && !isModeChoice(input.requestedModel);
  const model = pinned
    ? (input.requestedModel as ModelId)
    : codaqMode
      ? modeModelFor(codaqMode, plan, mode, effComplexity, approved, input.planModels) || autoModelFor(plan, mode, effComplexity, approved, input.planModels)
      : // Auto on plans with modes: the best model for the task from the balanced (Pro) lists, so a
        // simple edit gets Haiku and a build gets Sonnet, never the Max models.
        (plansModes.length ? modeModelFor(AUTO_CAP, plan, mode, effComplexity, approved, input.planModels) : null) ||
        autoModelFor(plan, mode, effComplexity, approved, input.planModels);
  return { intent: finalIntent, mode, complexity: effComplexity, model, codaqMode, reason: classified ? "classifier" : "heuristic" };
}

/** Asks for a whole new piece of work built from the project: "turn this into a pitch deck", "launch graphics". */
const NEW_DELIVERABLE = /\b((pitch )?decks?|slides|slideshow|presentation|one-?pager|launch (graphics|kit|posts|assets)|social (media )?kit|brand kit|(set|series|pack) of (graphics|posts|designs))\b/i;

const MEDIA_REQUEST =
  /\b(generate|create|make|design|draw|produce|edit|remove|cut ?out|upscale|enlarge|sharpen|swap|replace)\b.{0,80}\b(images?|photos?|pictures?|illustrations?|posters?|flyers?|banners?|thumbnails?|graphics?|social (media )?posts?|instagram|stor(y|ies)|ads?|adverts?|business cards?|invitations?|backgrounds?|cut-?outs?|(pitch )?decks?|slides?|presentations?)\b/i;

/** "Design a flyer for my shop", "remove the background from this photo": make it, don't explain it. */
export function isMediaRequest(prompt: string): boolean {
  const p = prompt.trim();
  if (QUESTION_START.test(p) || PLATFORM_QUESTION.test(p)) return false;
  // "Can you make posters?" asks what Codaq does; "Can you make a poster for my shop?" asks for one.
  if (/\?\s*$/.test(p) && !/\b(me|us|my|our|a|an|the|this|for)\b/i.test(p)) return false;
  if (CAPABILITY_QUESTION.test(p) && !/\b(make|create|design|generate|draw)\s+(me|us|my|our|a|an|the|this)\b/i.test(p)) return false;
  return MEDIA_REQUEST.test(p);
}

/** "Can you run a newspaper design for me", "I need a site for my salon": a request, not a question. */
export function isDirectRequest(prompt: string): boolean {
  const p = prompt.trim();
  if (CAPABILITY_QUESTION.test(p) && !/\b(build|make|create|write|run|do|design)\s+(me|us|my|our|a|an|the|this)\b/i.test(p)) return false;
  if (PLATFORM_QUESTION.test(p)) return false;
  return DIRECT_REQUEST.test(p) && (ARTIFACT.test(p) || BUILD_VERBS.test(p));
}

import { DEFAULT_BUILD_MODEL, isModelId, MODELS, type ModelId } from "./models.js";

/**
 * Dynamic model routing.
 *
 * 1. If the user pinned a model, we use it.
 * 2. Otherwise Nova Micro classifies the request (cheap: ~$0.00005 per call) into a complexity
 *    class; `heuristicComplexity` is the fallback if the classifier fails or times out.
 */
export type Complexity = "chat" | "edit" | "build" | "architect";

export const COMPLEXITY_TO_MODEL: Record<Complexity, ModelId> = {
  chat: "claude-haiku-4-5",
  edit: "claude-haiku-4-5",
  build: "claude-sonnet-4-6",
  architect: "claude-sonnet-4-6",
};

export const ROUTER_SYSTEM_PROMPT = `You classify requests sent to an AI app builder.
Respond with exactly one word:
- chat: a question or explanation, no code changes
- edit: a small change to existing code (styling, copy, one component, a bug in one file)
- build: create a new app/feature or change several files
- architect: large refactor, new backend/database/auth design, or cross-cutting changes`;

export function parseRouterOutput(text: string): Complexity | null {
  const word = text.trim().toLowerCase().match(/\b(chat|edit|build|architect)\b/);
  return (word?.[1] as Complexity | undefined) ?? null;
}

const ARCHITECT_HINTS = /\b(refactor|architecture|migrate|database schema|auth(entication)?|multi[- ]tenant|microservice|rewrite|whole app|entire app)\b/i;
const BUILD_HINTS = /\b(build|create|generate|scaffold|add (a|an) (new )?(page|feature|screen|api|endpoint)|new (app|page|feature)|dashboard|crm|e-?commerce|landing page|full[- ]stack)\b/i;
const EDIT_HINTS = /\b(change|rename|color|colour|font|padding|margin|tweak|fix typo|move|align|update the|make it|bigger|smaller)\b/i;
const QUESTION = /^(what|why|how|explain|can you explain|is it|does|should)\b|\?\s*$/i;

export function heuristicComplexity(prompt: string, fileCount: number): Complexity {
  const p = prompt.trim();
  if (ARCHITECT_HINTS.test(p)) return "architect";
  if (fileCount === 0 || BUILD_HINTS.test(p)) return "build";
  if (QUESTION.test(p) && !EDIT_HINTS.test(p)) return "chat";
  return "edit";
}

export interface RouteDecision {
  model: ModelId;
  complexity: Complexity;
  reason: "user-selected" | "classifier" | "heuristic";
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
    return {
      model: input.requestedModel,
      complexity: heuristicComplexity(input.prompt, input.fileCount),
      reason: "user-selected",
    };
  }
  const classified = input.classifierOutput ? parseRouterOutput(input.classifierOutput) : null;
  if (classified) return { model: COMPLEXITY_TO_MODEL[classified], complexity: classified, reason: "classifier" };
  const complexity = heuristicComplexity(input.prompt, input.fileCount);
  return { model: COMPLEXITY_TO_MODEL[complexity] ?? DEFAULT_BUILD_MODEL, complexity, reason: "heuristic" };
}

import { heuristicIntent } from "./router.js";

export const UNTITLED_PROJECT = "Untitled project";

/**
 * Short project name from a request: "Build a CRM in React for my agency" → "CRM in React for my".
 * Conversation and questions don't name a project ("Hello" must not become the title).
 */
export function projectNameFromPrompt(prompt: string): string {
  if (heuristicIntent(prompt, false).intent === "conversation") return UNTITLED_PROJECT;
  const cleaned = prompt
    .replace(/^(please\s+)?(can you\s+)?(build|create|make|generate|design|develop|i want|i need)\s+(me\s+)?(an?|the|my)?\s*/i, "")
    .replace(/[.!?:].*$/s, "")
    .trim();
  const words = cleaned.split(/\s+/).slice(0, 6).join(" ");
  const name = words.charAt(0).toUpperCase() + words.slice(1);
  return name.length >= 3 ? name.slice(0, 60) : UNTITLED_PROJECT;
}

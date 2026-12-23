/**
 * What the SDK agent is told on top of its own working habits: only what is Codaq's. The wording
 * is taken from the current agent prompt, so the house rules can't drift apart.
 */
import { CONFIDENTIAL_SUPPLIERS } from "../confidential.js";
import { TOOL_AGENT_SYSTEM_PROMPT } from "../tool-prompt.js";

/** Sections of the current prompt that are Codaq's rules rather than general engineering advice. */
export const HOUSE_SECTIONS = ["Tested building blocks", "Deployment", "Security rules", "Project conventions", "Permission for sensitive steps", "Building only what was asked", "Honesty"];

export function section(prompt: string, title: string): string {
  const start = prompt.indexOf(`## ${title}`);
  if (start < 0) throw new Error(`Prompt section missing: ${title}`);
  const end = prompt.indexOf("\n## ", start + 3);
  return prompt.slice(start, end < 0 ? undefined : end).trim();
}

export function codaqInstructions(): string {
  return [
    CONFIDENTIAL_SUPPLIERS,
    "You are building inside Codaq. The project is in the current directory. Run commands, servers and checks only with the codaq tools; there is no local shell. Nothing is deployed until the user presses Deploy.",
    ...HOUSE_SECTIONS.map((t) => section(TOOL_AGENT_SYSTEM_PROMPT, t)),
  ].join("\n\n");
}

/** Loaded as a skill, so it is read only when there is a screen to design. */
export function designSkill(): string {
  const body = ["Design intelligence", "Design quality bar"].map((t) => section(TOOL_AGENT_SYSTEM_PROMPT, t)).join("\n\n");
  return `---\nname: codaq-design\ndescription: Codaq's design standard. Use before creating or restyling any screen.\n---\n\n${body}\n`;
}

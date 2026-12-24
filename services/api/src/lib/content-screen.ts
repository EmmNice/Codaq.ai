/**
 * Screens text a customer sends while a task runs (live messages, plan edits, "Modify" notes,
 * image prompts), with the same two checks as the first prompt: Codaq's acceptable-use rules and
 * the Bedrock Guardrail. Without this, a harmless first request followed by a harmful follow-up
 * would get past both.
 */
import { promptInjection, screenPrompt } from "@codaq/core";
import { screenInput } from "./guardrail.js";
import { securityPolicy, signal } from "./security.js";

export type ScreenResult = { allowed: true; text: string } | { allowed: false; reason: string };

export interface ScreenContext {
  sub: string;
  projectId: string;
  /** Where the text came from, for the security event ("steer", "image_prompt", ...). */
  source: string;
}

export async function screenTaskText(text: string, ctx: ScreenContext, deps: { guardrail?: typeof screenInput } = {}): Promise<ScreenResult> {
  if (!text.trim()) return { allowed: true, text };
  const aup = screenPrompt(text);
  if (aup.verdict === "block") {
    const policy = await securityPolicy();
    const enforce = policy.mode === "enforce" || aup.categories.includes("csam");
    await signal({
      kind: "acceptable_use",
      sub: ctx.sub,
      note: `${enforce ? "" : "monitor, would block: "}${ctx.source}: ${aup.categories.join(",")}`,
      details: { projectId: ctx.projectId, source: ctx.source, categories: aup.categories, enforced: enforce, text: text.slice(0, 300) },
      action: "ai_task",
      ...(enforce ? {} : { recordOnly: true }),
    });
    if (enforce) return { allowed: false, reason: `acceptable use: ${aup.categories.join(",")}` };
  } else if (aup.verdict === "review") {
    void signal({ kind: "acceptable_use_review", sub: ctx.sub, note: `${ctx.source}: ${aup.categories.join(",")}`, details: { projectId: ctx.projectId, source: ctx.source }, action: "ai_task" });
  }
  if (promptInjection(text)) void signal({ kind: "prompt_injection", sub: ctx.sub, details: { projectId: ctx.projectId, source: ctx.source }, action: "ai_task" });

  const g = await (deps.guardrail ?? screenInput)(text);
  if (g.action === "block") {
    await signal({
      kind: g.reasons.some((r) => /PROMPT_ATTACK/i.test(r)) ? "prompt_injection" : "acceptable_use_review",
      sub: ctx.sub,
      note: `guardrail ${ctx.source}: ${g.reasons.join(",")}`.slice(0, 200),
      details: { projectId: ctx.projectId, source: ctx.source },
      action: "ai_task",
    });
    return { allowed: false, reason: `guardrail: ${g.reasons.join(",")}` };
  }
  return { allowed: true, text: g.text };
}

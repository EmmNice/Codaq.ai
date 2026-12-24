/**
 * Ask first (capability askBusinessDetails): before the agent builds a business's website, the
 * user is asked for its real name, address and phone (plus email and hours) with a countdown.
 *
 *   answered      → their values; anything left empty becomes a placeholder
 *   Keep building → placeholders for everything not in their request
 *   no answer     → same, when the countdown ends (the build never stalls)
 *   typing        → the countdown is held once, for up to DETAILS_HOLD_SECONDS
 *   autonomous    → no question; placeholders
 *
 * Nothing is invented: values the user didn't give are the fixed, visibly generic placeholders in
 * @codaq/core (PLACEHOLDER_BUSINESS), written to one file the app imports (BUSINESS_FILE).
 */
import {
  BUSINESS_FIELDS,
  DETAILS_COUNTDOWN_SECONDS,
  DETAILS_HOLD_SECONDS,
  detailsFromPrompt,
  missingKeyDetails,
  withPlaceholders,
  type BusinessDetails,
  type BusinessFile,
} from "@codaq/core";
import type { DetailsAnswer } from "../lib/interaction.js";

export type DetailsOutcome = "provided" | "skipped" | "timeout" | "autonomous" | "complete";

export interface AskDeps {
  autonomous: boolean;
  /** Sends a message to the editor; false when nobody received it. */
  send: (msg: Record<string, unknown>) => Promise<boolean>;
  stream: (line: string) => unknown;
  getAnswer: (requestId: string) => Promise<DetailsAnswer | null>;
  isHeld: (requestId: string) => Promise<boolean>;
  stopRequested: () => Promise<boolean>;
  newId: () => string;
  /** Latest time the wait may end (the task's hard deadline minus its finishing reserve). */
  latest: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  pollMs?: number;
}

export async function askBusinessDetails(prompt: string, deps: AskDeps): Promise<{ outcome: DetailsOutcome; business: BusinessFile }> {
  const now = deps.now ?? Date.now;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const known = detailsFromPrompt(prompt);
  if (!missingKeyDetails(known).length) return { outcome: "complete", business: withPlaceholders(known) };
  if (deps.autonomous) return { outcome: "autonomous", business: withPlaceholders(known) };

  const requestId = deps.newId();
  const expiresAt = now() + DETAILS_COUNTDOWN_SECONDS * 1000;
  const delivered = await deps.send({
    type: "details_request",
    requestId,
    fields: BUSINESS_FIELDS.map((f) => ({ key: f.key, label: f.label, hint: f.hint, value: known[f.key] ?? "" })),
    seconds: DETAILS_COUNTDOWN_SECONDS,
    expiresAt: new Date(expiresAt).toISOString(),
  });
  await deps.stream(`? Your business details, please (name, address, phone). Building continues with placeholders in ${DETAILS_COUNTDOWN_SECONDS} seconds.\n`);
  // Nobody watching: don't wait at all. Otherwise the countdown plus a little network slack.
  let until = delivered ? Math.min(expiresAt + 2_000, deps.latest) : now();
  let held = false;
  let answer: DetailsAnswer | null = null;
  while (now() < until) {
    answer = await deps.getAnswer(requestId).catch(() => null);
    if (answer || (await deps.stopRequested())) break;
    if (!held && (await deps.isHeld(requestId).catch(() => false))) {
      held = true;
      until = Math.min(now() + DETAILS_HOLD_SECONDS * 1000, deps.latest);
    }
    await sleep(deps.pollMs ?? 1_000);
  }
  const outcome: DetailsOutcome = answer ? (answer.skip ? "skipped" : "provided") : "timeout";
  const given: Partial<BusinessDetails> = answer && !answer.skip ? { ...known, ...answer.values } : known;
  await deps.send({ type: "details_resolved", requestId, outcome });
  return { outcome, business: withPlaceholders(given) };
}

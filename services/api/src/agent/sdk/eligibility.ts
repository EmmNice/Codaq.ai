/**
 * Who gets the SDK "big build" mode. Decided on the server; everyone else keeps the current loop.
 */
import type { PlanId } from "@codaq/core";

export interface BuildRequest {
  plan: PlanId;
  /** The Codaq mode picked for this request, if any. */
  codaqMode: string | null;
  modelId: string;
  intent: string;
  complexity: string;
  byok: boolean;
  /** Stage capability "sdkBigBuild". */
  enabled: boolean;
}

export const usesSdkBuild = (r: BuildRequest): boolean =>
  r.enabled && !r.byok && r.plan === "TEAM" && r.codaqMode === "max" && r.modelId.startsWith("claude-") && r.intent === "build" && r.complexity === "heavy";

export interface Usage {
  inputTokens: number;
  outputTokens: number;
}

/**
 * Decides which token counts to bill.
 *
 *  - The request failed before any output → AWS doesn't bill it, so neither do we (0/0).
 *  - Bedrock reported plausible usage → bill exactly that.
 *  - Usage is missing (stream cut off) or implausible (zero tokens for real output, e.g. an
 *    SDK parsing change) → bill our conservative estimate. Never bill zero for work done.
 */
export function resolveBilledUsage(input: {
  reported: Usage | null;
  producedOutput: boolean;
  failedBeforeOutput: boolean;
  estimate: Usage;
}): Usage {
  if (input.failedBeforeOutput) return { inputTokens: 0, outputTokens: 0 };
  const r = input.reported;
  const plausible = r && r.inputTokens > 0 && (!input.producedOutput || r.outputTokens > 0);
  if (plausible) return r;
  return {
    inputTokens: Math.max(r?.inputTokens ?? 0, input.estimate.inputTokens),
    outputTokens: Math.max(r?.outputTokens ?? 0, input.estimate.outputTokens),
  };
}

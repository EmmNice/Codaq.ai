/**
 * Money is never stored or computed as floating point.
 *
 * - Balances, deductions and ledger entries are integer **micro-dollars** (1 USD = 1_000_000 µ$).
 * - Model rates are integer **nano-dollars per token** (1 USD = 1_000_000_000 n$).
 *   Handy identity: "$X per 1M tokens" === "X * 1000 n$ per token".
 *
 * Raw token cost is computed exactly in nano-dollars, the multiplier is applied as an exact
 * rational, and only the final user charge is rounded (up, to the nearest micro-dollar).
 */

export type MicroUsd = number;
export type NanoUsd = number;

export const MICRO_PER_USD = 1_000_000;
export const NANO_PER_MICRO = 1_000;

export function usd(amount: number): MicroUsd {
  if (!Number.isFinite(amount)) throw new RangeError(`Invalid USD amount: ${amount}`);
  return Math.round(amount * MICRO_PER_USD);
}

export function toUsd(micro: MicroUsd): number {
  return micro / MICRO_PER_USD;
}

/** "$3.30 per 1M tokens" -> 3300 n$ per token. */
export function ratePerMillion(usdPerMillionTokens: number): NanoUsd {
  const nano = Math.round(usdPerMillionTokens * 1000);
  if (!Number.isSafeInteger(nano) || nano < 0) {
    throw new RangeError(`Invalid per-million rate: ${usdPerMillionTokens}`);
  }
  return nano;
}

/** Nano -> micro, rounding up so fractional costs are never lost. */
export function nanoToMicroCeil(nano: NanoUsd): MicroUsd {
  return Math.ceil(nano / NANO_PER_MICRO);
}

export function formatUsd(micro: MicroUsd, opts: { precision?: number } = {}): string {
  const precision = opts.precision ?? 2;
  const value = toUsd(micro);
  // Floor for display so a user is never shown more balance than they have.
  const factor = 10 ** precision;
  const floored = Math.floor(value * factor) / factor;
  return `$${floored.toLocaleString("en-US", {
    minimumFractionDigits: precision,
    maximumFractionDigits: precision,
  })}`;
}

export function assertSafeMicro(value: number, label = "amount"): asserts value is MicroUsd {
  if (!Number.isSafeInteger(value)) throw new RangeError(`${label} must be an integer micro-USD value`);
}

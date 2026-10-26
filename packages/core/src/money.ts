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

/**
 * "$1,234.56" (en-US grouping). Floors for display so a user is never shown more balance than
 * they have. Integer math on micro-USD: flooring `usd * 100` in floating point showed $4.85 as
 * $4.84, and it doesn't use Intl, so the output is identical in every JS engine (Hermes builds
 * without Intl printed "$20" for $20.00).
 */
export function formatUsd(micro: MicroUsd, opts: { precision?: number } = {}): string {
  const precision = Math.min(6, Math.max(0, Math.trunc(opts.precision ?? 2)));
  const step = 10 ** (6 - precision);
  const units = Math.floor(Math.round(micro) / step); // in 10^-precision dollars
  const negative = units < 0;
  const digits = String(Math.abs(units)).padStart(precision + 1, "0");
  const whole = digits.slice(0, digits.length - precision).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const fraction = precision ? `.${digits.slice(digits.length - precision)}` : "";
  return `$${negative ? "-" : ""}${whole}${fraction}`;
}

export function assertSafeMicro(value: number, label = "amount"): asserts value is MicroUsd {
  if (!Number.isSafeInteger(value)) throw new RangeError(`${label} must be an integer micro-USD value`);
}

/**
 * Codaq credits, the unit builders see for AI use in the chat. 1 credit = $0.01 (10,000 micro-USD),
 * so a $20 plan is 2,000 credits. Payments, receipts and invoices stay in real currency.
 */
export const MICRO_PER_CREDIT = 10_000;

/** micro-USD → credits, e.g. 23_100 → "2.31", 6_420_000 → "642". Never shows "0" for a charge. */
export function formatCredits(micro: MicroUsd): string {
  const credits = Math.max(0, micro) / MICRO_PER_CREDIT;
  if (credits === 0) return "0";
  if (credits < 0.01) return "<0.01";
  if (credits < 100) return (Math.round(credits * 100) / 100).toLocaleString("en-US", { maximumFractionDigits: 2 });
  return Math.round(credits).toLocaleString("en-US");
}

/** Milliseconds → "16s", "2m 05s", "1h 03m". */
export function formatElapsed(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${String(s % 60).padStart(2, "0")}s`;
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, "0")}m`;
}

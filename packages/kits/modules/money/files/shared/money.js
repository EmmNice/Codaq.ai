// Money in integer minor units (kobo, pesewas, cents). Never use floats for money.
// Codaq module: money. Shared by the browser app and the server.

/** Currencies this app supports. `minor` = minor units per major unit. */
export const CURRENCIES = {
  NGN: { code: "NGN", name: "Nigerian naira", symbol: "₦", minor: 100, locale: "en-NG" },
  GHS: { code: "GHS", name: "Ghanaian cedi", symbol: "GH₵", minor: 100, locale: "en-GH" },
  KES: { code: "KES", name: "Kenyan shilling", symbol: "KSh", minor: 100, locale: "en-KE" },
  ZAR: { code: "ZAR", name: "South African rand", symbol: "R", minor: 100, locale: "en-ZA" },
  USD: { code: "USD", name: "US dollar", symbol: "$", minor: 100, locale: "en-US" },
};

export const DEFAULT_CURRENCY = "NGN";

export function isCurrency(code) {
  return typeof code === "string" && Object.prototype.hasOwnProperty.call(CURRENCIES, code);
}

function currency(code) {
  if (!isCurrency(code)) throw new Error(`Unsupported currency: ${code}`);
  return CURRENCIES[code];
}

/** Throws unless `minor` is a safe integer (amounts are always whole minor units). */
export function assertMinor(minor) {
  if (!Number.isSafeInteger(minor)) throw new Error(`Amount must be a whole number of minor units, got ${minor}`);
  return minor;
}

/**
 * Parses what a person types ("₦1,500.50", "1500", "1 500,50" for ZAR) into minor units, without
 * floating point. Returns null when the text isn't a valid amount.
 */
export function parseAmount(text, code = DEFAULT_CURRENCY) {
  const c = currency(code);
  if (typeof text === "number") return Number.isFinite(text) ? Math.round(text * c.minor) : null;
  if (typeof text !== "string") return null;
  let s = text.trim().replace(/[₦$R]|GH₵|KSh|Ksh|NGN|GHS|KES|ZAR|USD/gi, "").replace(/\s/g, "");
  if (!s) return null;
  const negative = s.startsWith("-");
  if (negative) s = s.slice(1);
  // "1.500,50" or "1500,50": comma is the decimal separator when it is followed by 1-2 digits at the end.
  if (/,\d{1,2}$/.test(s) && !/\.\d{1,2}$/.test(s)) s = s.replace(/\./g, "").replace(",", ".");
  else s = s.replace(/,/g, "");
  const m = /^(\d+)(?:\.(\d{0,2}))?$/.exec(s);
  if (!m) return null;
  const whole = BigInt(m[1]);
  const frac = BigInt((m[2] ?? "").padEnd(2, "0") || "0");
  const minor = whole * BigInt(c.minor) + frac;
  if (minor > BigInt(Number.MAX_SAFE_INTEGER)) return null;
  return Number(negative ? -minor : minor);
}

/** Major units as an exact decimal string ("1500.50"), e.g. for providers that take major units. */
export function toMajorString(minor, code = DEFAULT_CURRENCY) {
  const c = currency(code);
  assertMinor(minor);
  const sign = minor < 0 ? "-" : "";
  const abs = Math.abs(minor);
  return `${sign}${Math.floor(abs / c.minor)}.${String(abs % c.minor).padStart(2, "0")}`;
}

/** Major-unit decimal from a provider (e.g. Flutterwave's 1500.5) back to minor units, safely. */
export function fromMajor(value, code = DEFAULT_CURRENCY) {
  const parsed = parseAmount(String(value), code);
  if (parsed === null) throw new Error(`Not an amount: ${value}`);
  return parsed;
}

/** Formats minor units for people: formatMoney(150050, "NGN") → "₦1,500.50". */
export function formatMoney(minor, code = DEFAULT_CURRENCY, opts = {}) {
  const c = currency(code);
  assertMinor(minor);
  const whole = minor % c.minor === 0;
  const fmt = new Intl.NumberFormat(opts.locale ?? c.locale, {
    style: "currency",
    currency: c.code,
    currencyDisplay: "narrowSymbol",
    minimumFractionDigits: opts.compact && whole ? 0 : 2,
    maximumFractionDigits: 2,
  });
  // Intl takes a Number; minor/100 is exact for 2-decimal display of safe integers.
  return fmt.format(minor / c.minor);
}

export function add(...amounts) {
  return assertMinor(amounts.reduce((s, a) => s + assertMinor(a), 0));
}

export function subtract(a, b) {
  return assertMinor(assertMinor(a) - assertMinor(b));
}

/** Unit price × quantity (quantity must be a whole number). */
export function multiply(minor, quantity) {
  if (!Number.isSafeInteger(quantity)) throw new Error("Quantity must be a whole number");
  return assertMinor(assertMinor(minor) * quantity);
}

/** A percentage of an amount (e.g. VAT 7.5%), rounded half up to the nearest minor unit. */
export function percent(minor, rate) {
  assertMinor(minor);
  // Work in basis points to avoid float error: 7.5% → 750 bp.
  const bp = Math.round(rate * 100);
  return Math.round((minor * bp) / 10_000);
}

/**
 * Splits an amount into `parts` shares that add up exactly (remainder goes to the first shares):
 * allocate(1000, 3) → [334, 333, 333]. Optional `weights` split by ratio instead.
 */
export function allocate(minor, parts, weights) {
  assertMinor(minor);
  const w = weights ?? Array.from({ length: parts }, () => 1);
  if (!w.length || w.some((x) => !Number.isSafeInteger(x) || x < 0)) throw new Error("Weights must be whole numbers");
  const total = w.reduce((s, x) => s + x, 0);
  if (total === 0) throw new Error("Weights must not all be zero");
  const shares = w.map((x) => Math.floor((minor * x) / total));
  let rest = minor - shares.reduce((s, x) => s + x, 0);
  for (let i = 0; rest > 0; i = (i + 1) % shares.length) {
    if (w[i] > 0) {
      shares[i] += 1;
      rest -= 1;
    }
  }
  return shares;
}

/** Sum of { unitMinor, quantity } lines. */
export function lineTotal(lines) {
  return lines.reduce((s, l) => add(s, multiply(l.unitMinor, l.quantity)), 0);
}

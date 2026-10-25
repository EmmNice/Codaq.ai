// Order rules shared by the server (which enforces them) and the demo backend.
import { add, lineTotal, multiply } from "./money.js";

export const MAX_LINES = 30;
export const MAX_QUANTITY = 50;

export class OrderError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

/**
 * Prices an order from the store's own product data (never from the browser).
 * items: [{ productId, quantity }]; products: Map id → { id, name, priceMinor, stock, active }.
 */
export function priceOrder(items, products, zoneId, zones) {
  if (!Array.isArray(items) || items.length === 0) throw new OrderError("EMPTY_CART", "Your cart is empty.");
  if (items.length > MAX_LINES) throw new OrderError("TOO_MANY_ITEMS", "That's a lot of items: please split the order.");
  const merged = new Map();
  for (const it of items) {
    const q = Number(it?.quantity);
    if (typeof it?.productId !== "string" || !Number.isInteger(q) || q < 1 || q > MAX_QUANTITY) throw new OrderError("INVALID_ITEM", "One of the items isn't valid.");
    merged.set(it.productId, (merged.get(it.productId) ?? 0) + q);
  }
  const lines = [];
  for (const [productId, quantity] of merged) {
    const p = products.get(productId);
    if (!p || !p.active) throw new OrderError("UNAVAILABLE", "An item in your cart is no longer available.");
    if (p.stock < quantity) throw new OrderError("OUT_OF_STOCK", p.stock === 0 ? `${p.name} is sold out.` : `Only ${p.stock} of ${p.name} left.`);
    lines.push({ productId, name: p.name, unitMinor: p.priceMinor, quantity, totalMinor: multiply(p.priceMinor, quantity) });
  }
  const zone = zones.find((z) => z.id === zoneId);
  if (!zone) throw new OrderError("INVALID_ZONE", "Choose a delivery area.");
  const subtotalMinor = lineTotal(lines);
  return { lines, subtotalMinor, deliveryMinor: zone.feeMinor, totalMinor: add(subtotalMinor, zone.feeMinor), zone };
}

/** Allowed status changes. */
export const FLOW = {
  awaiting_payment: ["paid", "cancelled"],
  pending: ["preparing", "cancelled"],
  paid: ["preparing", "cancelled"],
  preparing: ["out_for_delivery", "cancelled"],
  out_for_delivery: ["delivered"],
  delivered: [],
  cancelled: [],
};

export const STATUS_LABEL = {
  awaiting_payment: "Awaiting payment",
  pending: "Received (pay on delivery)",
  paid: "Paid",
  preparing: "Being prepared",
  out_for_delivery: "Out for delivery",
  delivered: "Delivered",
  cancelled: "Cancelled",
};

export function canMove(from, to) {
  return (FLOW[from] ?? []).includes(to);
}

const ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
/** Short order code customers can read out over the phone: "LP-7KX3Q2". */
export function orderCode(prefix, random = (n) => Array.from(crypto.getRandomValues(new Uint8Array(n)))) {
  return `${prefix}-${random(6).map((b) => ALPHABET[b % ALPHABET.length]).join("")}`;
}

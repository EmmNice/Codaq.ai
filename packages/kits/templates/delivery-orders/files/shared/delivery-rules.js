// Ordering rules shared by the server (which enforces them) and the demo backend.
import { add, lineTotal, multiply } from "./money.js";

export class DeliveryError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

export const FLOW = {
  awaiting_payment: ["received", "cancelled"],
  received: ["accepted", "cancelled"],
  accepted: ["preparing", "cancelled"],
  preparing: ["ready"],
  ready: ["out_for_delivery", "collected"],
  out_for_delivery: ["delivered"],
  collected: [],
  delivered: [],
  cancelled: [],
};

export const STATUS_LABEL = {
  awaiting_payment: "Awaiting payment",
  received: "Received",
  accepted: "Accepted",
  preparing: "Cooking",
  ready: "Ready",
  out_for_delivery: "On the way",
  collected: "Collected",
  delivered: "Delivered",
  cancelled: "Cancelled",
};

export const canMove = (from, to) => (FLOW[from] ?? []).includes(to);

const pad = (n) => String(n).padStart(2, "0");
/** Open now? Uses the kitchen's fixed UTC offset. */
export function isOpen(hours, tz, now = Date.now()) {
  const sign = tz.startsWith("-") ? -1 : 1;
  const [h, m] = tz.slice(1).split(":").map(Number);
  const local = new Date(now + sign * (h * 60 + m) * 60_000);
  const today = hours[local.getUTCDay()];
  if (!today) return false;
  const hhmm = `${pad(local.getUTCHours())}:${pad(local.getUTCMinutes())}`;
  return hhmm >= today[0] && hhmm < today[1];
}

/** Prices an order from the kitchen's own menu (never from the browser). */
export function priceOrder({ items, menu, availability, zoneId, zones, minOrderMinor }) {
  if (!Array.isArray(items) || !items.length) throw new DeliveryError("EMPTY", "Add something to your order.");
  if (items.length > 40) throw new DeliveryError("TOO_MANY_ITEMS", "That's a lot of items: please call us for big orders.");
  const merged = new Map();
  for (const it of items) {
    const q = Number(it?.quantity);
    if (typeof it?.itemId !== "string" || !Number.isInteger(q) || q < 1 || q > 30) throw new DeliveryError("INVALID_ITEM", "One of the items isn't valid.");
    merged.set(it.itemId, (merged.get(it.itemId) ?? 0) + q);
  }
  const lines = [...merged].map(([itemId, quantity]) => {
    const m = menu.find((x) => x.id === itemId);
    if (!m || availability[itemId] === false) throw new DeliveryError("SOLD_OUT", `${m?.name ?? "An item"} is sold out right now.`);
    return { itemId, name: m.name, unitMinor: m.priceMinor, quantity, totalMinor: multiply(m.priceMinor, quantity) };
  });
  const subtotalMinor = lineTotal(lines);
  if (subtotalMinor < minOrderMinor) throw new DeliveryError("BELOW_MINIMUM", "Your order is below the minimum.");
  const zone = zones.find((z) => z.id === zoneId);
  if (!zone) throw new DeliveryError("INVALID_ZONE", "Choose your area.");
  return { lines, subtotalMinor, deliveryMinor: zone.feeMinor, totalMinor: add(subtotalMinor, zone.feeMinor), zone };
}

const ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
export const orderCode = () => `IB-${Array.from(crypto.getRandomValues(new Uint8Array(5)), (b) => ALPHABET[b % ALPHABET.length]).join("")}`;
/** 4-digit code the customer gives the rider on delivery. */
export const deliveryCode = () => String(crypto.getRandomValues(new Uint32Array(1))[0] % 10_000).padStart(4, "0");

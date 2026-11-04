// Sale rules shared by the server (which enforces them) and the demo backend.
import { lineTotal, multiply, subtract } from "./money.js";

export class SaleError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

export const METHODS = ["cash", "transfer", "pos_terminal"];

/**
 * Prices a sale from the shop's product data. `allowShort` (offline sales already handed over)
 * lets stock go below zero instead of refusing; those lines are reported as short.
 */
export function priceSale({ lines, products, paymentMethod, cashReceivedMinor, allowShort = false }) {
  if (!Array.isArray(lines) || !lines.length) throw new SaleError("EMPTY", "Add at least one item.");
  if (lines.length > 100) throw new SaleError("TOO_MANY_ITEMS", "Too many lines in one sale.");
  if (!METHODS.includes(paymentMethod)) throw new SaleError("INVALID_METHOD", "Choose how the customer paid.");
  const merged = new Map();
  for (const l of lines) {
    const q = Number(l?.quantity);
    if (typeof l?.productId !== "string" || !Number.isInteger(q) || q < 1 || q > 1000) throw new SaleError("INVALID_ITEM", "One of the items isn't valid.");
    merged.set(l.productId, (merged.get(l.productId) ?? 0) + q);
  }
  const priced = [];
  const short = [];
  for (const [productId, quantity] of merged) {
    const p = products.get(productId);
    if (!p || !p.active) throw new SaleError("UNKNOWN_PRODUCT", "An item isn't in the product list any more.");
    if (p.stock < quantity) {
      if (!allowShort) throw new SaleError("OUT_OF_STOCK", `Only ${Math.max(0, p.stock)} ${p.name} in stock.`);
      short.push(productId);
    }
    priced.push({ productId, name: p.name, unitMinor: p.priceMinor, costMinor: p.costMinor, quantity, totalMinor: multiply(p.priceMinor, quantity) });
  }
  const totalMinor = lineTotal(priced);
  let changeMinor = 0;
  if (paymentMethod === "cash") {
    if (!Number.isSafeInteger(cashReceivedMinor) || cashReceivedMinor < totalMinor) throw new SaleError("NOT_ENOUGH_CASH", "The cash received is less than the total.");
    changeMinor = subtract(cashReceivedMinor, totalMinor);
  }
  return { lines: priced, totalMinor, changeMinor, short };
}

export const MOVEMENT_REASONS = { restock: "Restock", damaged: "Damaged / expired", count: "Stock count correction", returned: "Customer return" };

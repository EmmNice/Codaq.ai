// Store business logic: products, orders and stock. Prices and totals always come from the database.
import { randomUUID } from "node:crypto";
import { DELIVERY_ZONES } from "../../src/config.js";
import { PRODUCTS } from "../../src/data/catalog.js";
import { formatMoney } from "../../shared/money.js";
import { OrderError, canMove, orderCode, priceOrder } from "../../shared/store-rules.js";
import { cleanText, normalizeEmail, normalizePhone } from "../../shared/validation.js";
import { HttpError } from "../lib/http.js";
import { nowIso, query, toInt, tx } from "../lib/sql.js";
import { notifyQuietly } from "../notify/index.js";

const CURRENCY = "NGN";

const toProduct = (r) => ({ id: r.id, name: r.name, category: r.category, priceMinor: toInt(r.price_minor), stock: Number(r.stock), unit: r.unit, active: r.active });
const toOrder = (r, items = []) => ({
  id: r.id,
  code: r.code,
  status: r.status,
  customer: { name: r.customer_name, phone: r.customer_phone, email: r.customer_email, address: r.address },
  zone: r.zone,
  paymentMethod: r.payment_method,
  subtotalMinor: toInt(r.subtotal_minor),
  deliveryMinor: toInt(r.delivery_minor),
  totalMinor: toInt(r.total_minor),
  currency: r.currency,
  createdAt: new Date(r.created_at).toISOString(),
  paidAt: r.paid_at ? new Date(r.paid_at).toISOString() : null,
  items: items.map((i) => ({ productId: i.product_id, name: i.name, unitMinor: toInt(i.unit_minor), quantity: Number(i.quantity) })),
});

/** First start: copy src/data/catalog.js into the database. */
export async function seedProducts() {
  const [{ n }] = await query("SELECT count(*)::int AS n FROM products");
  if (Number(n) > 0) return;
  for (const p of PRODUCTS) {
    await query("INSERT INTO products (id, name, category, price_minor, stock, unit, active, updated_at) VALUES ($1,$2,$3,$4,$5,$6,true,$7) ON CONFLICT (id) DO NOTHING", [
      p.id, p.name, p.category, p.priceMinor, p.stock, p.unit ?? null, nowIso(),
    ]);
  }
}

export async function listProducts({ includeInactive = false } = {}) {
  const rows = await query(includeInactive ? "SELECT * FROM products ORDER BY category, name" : "SELECT * FROM products WHERE active = true ORDER BY category, name");
  return rows.map(toProduct);
}

async function withItems(q, row) {
  if (!row) return null;
  return toOrder(row, await q("SELECT * FROM order_items WHERE order_id = $1 ORDER BY name", [row.id]));
}

export async function getOrder(id) {
  return withItems(query, (await query("SELECT * FROM orders WHERE id = $1", [id]))[0]);
}

/** Creates an order and reserves its stock in one transaction (no overselling). */
export async function createOrder(body, user) {
  const name = cleanText(body?.customer?.name, 80);
  const phone = normalizePhone(body?.customer?.phone);
  const email = body?.customer?.email ? normalizeEmail(body.customer.email) : null;
  const address = cleanText(body?.customer?.address, 300);
  const paymentMethod = body?.paymentMethod === "pay_on_delivery" ? "pay_on_delivery" : "online";
  const problems = {};
  if (!name) problems.name = "Enter your name.";
  if (!phone) problems.phone = "Enter a valid phone number.";
  if (body?.customer?.email && !email) problems.email = "Enter a valid email or leave it empty.";
  if (body?.zone !== "pickup" && !address) problems.address = "Enter a delivery address.";
  if (Object.keys(problems).length) throw new HttpError(400, "VALIDATION_FAILED", "Some details need attention.", problems);

  return tx(async (q) => {
    const ids = [...new Set((body.items ?? []).map((i) => String(i?.productId ?? "")))].slice(0, 30);
    const products = new Map((await q("SELECT * FROM products WHERE id = ANY($1)", [ids])).map((r) => [r.id, toProduct(r)]));
    let priced;
    try {
      priced = priceOrder(body.items, products, body.zone, DELIVERY_ZONES);
    } catch (e) {
      if (e instanceof OrderError) throw new HttpError(409, e.code, e.message);
      throw e;
    }
    for (const line of priced.lines) {
      const ok = await q("UPDATE products SET stock = stock - $2, updated_at = $3 WHERE id = $1 AND stock >= $2 RETURNING id", [line.productId, line.quantity, nowIso()]);
      if (!ok.length) throw new HttpError(409, "OUT_OF_STOCK", `${line.name} just sold out. Please update your cart.`);
    }
    const id = randomUUID();
    const code = orderCode("LP");
    const now = nowIso();
    await q(
      `INSERT INTO orders (id, code, user_id, customer_name, customer_phone, customer_email, address, zone, payment_method, status, subtotal_minor, delivery_minor, total_minor, currency, created_at, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$15)`,
      [id, code, user?.id ?? null, name, phone, email, address || null, priced.zone.id, paymentMethod, paymentMethod === "online" ? "awaiting_payment" : "pending", priced.subtotalMinor, priced.deliveryMinor, priced.totalMinor, CURRENCY, now],
    );
    for (const l of priced.lines) {
      await q("INSERT INTO order_items (id, order_id, product_id, name, unit_minor, quantity) VALUES ($1,$2,$3,$4,$5,$6)", [randomUUID(), id, l.productId, l.name, l.unitMinor, l.quantity]);
    }
    return withItems(q, (await q("SELECT * FROM orders WHERE id = $1", [id]))[0]);
  }).then((order) => {
    if (order.paymentMethod === "pay_on_delivery") void notifyQuietly({ to: order.customer.phone, template: "order_received", data: { orderCode: order.code, total: formatMoney(order.totalMinor, order.currency) }, channel: "whatsapp" });
    return order;
  });
}

/** The amount to charge for an order: from the database, and only while it awaits payment. */
export async function chargeForOrder(orderId) {
  const order = await getOrder(orderId);
  if (!order || order.status !== "awaiting_payment") throw new HttpError(409, "NOT_PAYABLE", "This order can't be paid (it may be paid already or cancelled).");
  return { amountMinor: order.totalMinor, currency: order.currency, description: `Order ${order.code}`, phone: order.customer.phone, email: order.customer.email, name: order.customer.name };
}

/** Called once per verified payment. */
export async function markOrderPaid(payment) {
  if (payment.purpose !== "order") return;
  const rows = await query("UPDATE orders SET status = 'paid', paid_at = $2, updated_at = $2 WHERE id = $1 AND status = 'awaiting_payment' RETURNING *", [payment.purposeId, nowIso()]);
  if (!rows.length) return;
  const order = toOrder(rows[0]);
  await notifyQuietly({ to: order.customer.phone, template: "order_received", data: { orderCode: order.code, total: formatMoney(order.totalMinor, order.currency) }, channel: "whatsapp" });
}

export async function trackOrder(code, phone) {
  const p = normalizePhone(phone);
  if (!p || typeof code !== "string") return null;
  return withItems(query, (await query("SELECT * FROM orders WHERE code = $1 AND customer_phone = $2", [code.trim().toUpperCase(), p]))[0]);
}

export async function listOrders({ status, limit = 100 } = {}) {
  const rows = status
    ? await query("SELECT * FROM orders WHERE status = $1 ORDER BY created_at DESC LIMIT $2", [status, Math.min(200, limit)])
    : await query("SELECT * FROM orders ORDER BY created_at DESC LIMIT $1", [Math.min(200, limit)]);
  return rows.map((r) => toOrder(r));
}

const MESSAGE = { preparing: "order_preparing", out_for_delivery: "order_out_for_delivery", delivered: "order_delivered", cancelled: "order_cancelled" };

/** Moves an order along (admin). Cancelling puts the stock back. */
export async function moveOrder(id, to) {
  const order = await tx(async (q) => {
    const current = (await q("SELECT * FROM orders WHERE id = $1", [id]))[0];
    if (!current) throw new HttpError(404, "NOT_FOUND", "Order not found.");
    if (!canMove(current.status, to)) throw new HttpError(409, "INVALID_STATUS", `An order that is ${current.status.replace(/_/g, " ")} can't become ${to.replace(/_/g, " ")}.`);
    const moved = await q("UPDATE orders SET status = $2, updated_at = $3 WHERE id = $1 AND status = $4 RETURNING *", [id, to, nowIso(), current.status]);
    if (!moved.length) throw new HttpError(409, "CHANGED", "The order changed meanwhile. Refresh and try again.");
    if (to === "cancelled") {
      for (const it of await q("SELECT product_id, quantity FROM order_items WHERE order_id = $1", [id])) {
        await q("UPDATE products SET stock = stock + $2, updated_at = $3 WHERE id = $1", [it.product_id, Number(it.quantity), nowIso()]);
      }
    }
    return toOrder(moved[0]);
  });
  if (MESSAGE[to]) void notifyQuietly({ to: order.customer.phone, template: MESSAGE[to], data: { orderCode: order.code, reason: to === "cancelled" ? "Contact us if you have questions." : "", trackUrl: `${process.env.PUBLIC_APP_URL ?? ""}/#/track` }, channel: "whatsapp" });
  return order;
}

/** Cancels online orders nobody paid for within `minutes`, returning their stock. */
export async function expireUnpaidOrders(minutes = 60) {
  const cutoff = new Date(Date.now() - minutes * 60_000).toISOString();
  const rows = await query("SELECT id FROM orders WHERE status = 'awaiting_payment' AND created_at < $1 LIMIT 50", [cutoff]);
  for (const { id } of rows) await moveOrder(id, "cancelled").catch(() => {});
  return rows.length;
}

export async function updateProduct(id, patch) {
  const priceMinor = patch.priceMinor === undefined ? undefined : Number(patch.priceMinor);
  const stock = patch.stock === undefined ? undefined : Number(patch.stock);
  if (priceMinor !== undefined && (!Number.isSafeInteger(priceMinor) || priceMinor <= 0)) throw new HttpError(400, "VALIDATION_FAILED", "Price must be a whole number of kobo above zero.");
  if (stock !== undefined && (!Number.isInteger(stock) || stock < 0 || stock > 1_000_000)) throw new HttpError(400, "VALIDATION_FAILED", "Stock must be 0 or more.");
  const rows = await query(
    "UPDATE products SET price_minor = COALESCE($2, price_minor), stock = COALESCE($3, stock), active = COALESCE($4, active), updated_at = $5 WHERE id = $1 RETURNING *",
    [id, priceMinor ?? null, stock ?? null, typeof patch.active === "boolean" ? patch.active : null, nowIso()],
  );
  if (!rows.length) throw new HttpError(404, "NOT_FOUND", "Product not found.");
  return toProduct(rows[0]);
}

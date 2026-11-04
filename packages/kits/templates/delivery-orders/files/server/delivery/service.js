// Ordering and delivery logic. The kitchen moves orders along; riders see only their own deliveries
// and can mark one delivered only with the customer's 4-digit code.
import { createHmac, randomUUID } from "node:crypto";
import { CURRENCY, DELIVERY_ZONES, MIN_ORDER_MINOR, OPENING_HOURS, TZ_OFFSET } from "../../src/config.js";
import { MENU } from "../../src/data/menu.js";
import { canMove, DeliveryError, deliveryCode, isOpen, orderCode, priceOrder } from "../../shared/delivery-rules.js";
import { formatMoney } from "../../shared/money.js";
import { cleanText, normalizePhone } from "../../shared/validation.js";
import { safeEqual } from "../lib/crypto.js";
import { HttpError } from "../lib/http.js";
import { hit } from "../lib/rate-limit.js";
import { nowIso, query, toInt, tx } from "../lib/sql.js";
import { notifyQuietly } from "../notify/index.js";

const secret = () => process.env.OTP_SECRET || "development-only-delivery-code-secret";
const hashCode = (orderId, code) => createHmac("sha256", secret()).update(`${orderId}:${code}`).digest("hex");

const toOrder = (r, items = []) => ({
  id: r.id,
  code: r.code,
  status: r.status,
  customer: { name: r.customer_name, phone: r.customer_phone, address: r.address, landmark: r.landmark },
  zone: r.zone,
  note: r.note,
  paymentMethod: r.payment_method,
  subtotalMinor: toInt(r.subtotal_minor),
  deliveryMinor: toInt(r.delivery_minor),
  totalMinor: toInt(r.total_minor),
  currency: r.currency,
  riderId: r.rider_id,
  createdAt: new Date(r.created_at).toISOString(),
  items: items.map((i) => ({ itemId: i.item_id, name: i.name, unitMinor: toInt(i.unit_minor), quantity: Number(i.quantity) })),
});

async function withItems(row) {
  return row ? toOrder(row, await query("SELECT * FROM order_items WHERE order_id = $1", [row.id])) : null;
}

export async function availability() {
  const rows = await query("SELECT item_id, available FROM menu_availability");
  return Object.fromEntries(rows.map((r) => [r.item_id, r.available]));
}

export async function menu() {
  const a = await availability();
  return { items: MENU.map((m) => ({ ...m, available: a[m.id] !== false })), open: isOpen(OPENING_HOURS, TZ_OFFSET), zones: DELIVERY_ZONES, minOrderMinor: MIN_ORDER_MINOR };
}

export async function setAvailability(itemId, available) {
  if (!MENU.some((m) => m.id === itemId)) throw new HttpError(404, "NOT_FOUND", "Menu item not found.");
  await query("INSERT INTO menu_availability (item_id, available, updated_at) VALUES ($1,$2,$3) ON CONFLICT (item_id) DO UPDATE SET available = EXCLUDED.available, updated_at = EXCLUDED.updated_at", [itemId, Boolean(available), nowIso()]);
  return menu();
}

const MESSAGES = { received: "order_received", preparing: "order_preparing", out_for_delivery: "order_out_for_delivery", delivered: "order_delivered", cancelled: "order_cancelled" };

async function tell(order, status, extra = {}) {
  const template = MESSAGES[status];
  if (!template) return;
  await notifyQuietly({
    to: order.customer.phone,
    template,
    data: { orderCode: order.code, total: formatMoney(order.totalMinor, order.currency), riderPart: "", trackUrl: `${process.env.PUBLIC_APP_URL ?? ""}/#/track`, reason: "Call us if you have questions.", ...extra },
    channel: "whatsapp",
  });
}

export async function placeOrder(body, { now = Date.now() } = {}) {
  if (!isOpen(OPENING_HOURS, TZ_OFFSET, now)) throw new HttpError(409, "CLOSED", "We're closed right now. Please order during opening hours.");
  const name = cleanText(body?.customer?.name, 80);
  const phone = normalizePhone(body?.customer?.phone);
  const address = cleanText(body?.customer?.address, 300);
  const landmark = cleanText(body?.customer?.landmark, 120);
  const problems = {};
  if (!name) problems.name = "Enter your name.";
  if (!phone) problems.phone = "Enter a valid phone number.";
  if (body?.zone !== "pickup" && !address) problems.address = "Enter the delivery address.";
  if (Object.keys(problems).length) throw new HttpError(400, "VALIDATION_FAILED", "Some details need attention.", problems);
  let priced;
  try {
    priced = priceOrder({ items: body.items, menu: MENU, availability: await availability(), zoneId: body.zone, zones: DELIVERY_ZONES, minOrderMinor: MIN_ORDER_MINOR });
  } catch (e) {
    if (e instanceof DeliveryError) throw new HttpError(409, e.code, e.message);
    throw e;
  }
  const online = body.paymentMethod !== "pay_on_delivery";
  const id = randomUUID();
  const code = deliveryCode();
  const row = await tx(async (q) => {
    const r = await q(
      `INSERT INTO orders (id, code, customer_name, customer_phone, address, landmark, zone, note, payment_method, status, subtotal_minor, delivery_minor, total_minor, currency, delivery_code_hash, created_at, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$16) RETURNING *`,
      [id, orderCode(), name, phone, address || null, landmark || null, priced.zone.id, cleanText(body.note, 200) || null, online ? "online" : "pay_on_delivery", online ? "awaiting_payment" : "received", priced.subtotalMinor, priced.deliveryMinor, priced.totalMinor, CURRENCY, hashCode(id, code), nowIso()],
    );
    for (const l of priced.lines) await q("INSERT INTO order_items (id, order_id, item_id, name, unit_minor, quantity) VALUES ($1,$2,$3,$4,$5,$6)", [randomUUID(), id, l.itemId, l.name, l.unitMinor, l.quantity]);
    await q("INSERT INTO order_events (id, order_id, status, actor, created_at) VALUES ($1,$2,$3,'customer',$4)", [randomUUID(), id, r[0].status, nowIso()]);
    return r[0];
  });
  const order = await withItems(row);
  // The delivery code goes only to the customer's phone; it's stored as a hash.
  await notifyQuietly({ to: phone, template: "delivery_code", data: { orderCode: order.code, code } });
  if (!online) await tell(order, "received");
  return { order, deliveryCodeSent: true };
}

export async function chargeForOrder(orderId) {
  const r = (await query("SELECT * FROM orders WHERE id = $1", [orderId]))[0];
  if (!r || r.status !== "awaiting_payment") throw new HttpError(409, "NOT_PAYABLE", "This order can't be paid now.");
  const o = toOrder(r);
  return { amountMinor: o.totalMinor, currency: o.currency, description: `Order ${o.code}`, phone: o.customer.phone, name: o.customer.name };
}

export async function onOrderPaid(payment) {
  if (payment.purpose !== "order") return;
  const rows = await query("UPDATE orders SET status = 'received', updated_at = $2 WHERE id = $1 AND status = 'awaiting_payment' RETURNING *", [payment.purposeId, nowIso()]);
  if (rows.length) {
    await query("INSERT INTO order_events (id, order_id, status, actor, created_at) VALUES ($1,$2,'received','payment',$3)", [randomUUID(), payment.purposeId, nowIso()]);
    await tell(toOrder(rows[0]), "received");
  }
}

export async function track(code, phone) {
  const p = normalizePhone(phone);
  if (!p || typeof code !== "string") return null;
  const row = (await query("SELECT * FROM orders WHERE code = $1 AND customer_phone = $2", [code.trim().toUpperCase(), p]))[0];
  if (!row) return null;
  const order = await withItems(row);
  const events = await query("SELECT status, created_at FROM order_events WHERE order_id = $1 ORDER BY created_at", [row.id]);
  return { ...order, riderId: undefined, timeline: events.map((e) => ({ status: e.status, at: new Date(e.created_at).toISOString() })) };
}

/** Kitchen board: today's open orders, oldest first. */
export async function board() {
  const rows = await query("SELECT * FROM orders WHERE status NOT IN ('delivered','collected','cancelled','awaiting_payment') ORDER BY created_at LIMIT 100");
  return Promise.all(rows.map(withItems));
}

async function move(id, to, actor, { riderId } = {}) {
  const order = await tx(async (q) => {
    const cur = (await q("SELECT * FROM orders WHERE id = $1", [id]))[0];
    if (!cur) throw new HttpError(404, "NOT_FOUND", "Order not found.");
    if (!canMove(cur.status, to)) throw new HttpError(409, "INVALID_STATUS", `A ${cur.status.replace(/_/g, " ")} order can't become ${to.replace(/_/g, " ")}.`);
    if (to === "collected" && cur.zone !== "pickup") throw new HttpError(409, "INVALID_STATUS", "Only pick-up orders are collected.");
    if (to === "out_for_delivery" && cur.zone === "pickup") throw new HttpError(409, "INVALID_STATUS", "Pick-up orders aren't delivered.");
    const rows = await q("UPDATE orders SET status = $2, rider_id = COALESCE($3, rider_id), updated_at = $4 WHERE id = $1 AND status = $5 RETURNING *", [id, to, riderId ?? null, nowIso(), cur.status]);
    if (!rows.length) throw new HttpError(409, "CHANGED", "The order changed meanwhile. Refresh.");
    await q("INSERT INTO order_events (id, order_id, status, actor, created_at) VALUES ($1,$2,$3,$4,$5)", [randomUUID(), id, to, actor, nowIso()]);
    return toOrder(rows[0]);
  });
  await tell(order, to);
  return order;
}

/** Kitchen moves (accept, cook, ready, hand to a rider, collected, cancel). */
export async function kitchenMove(id, body, user) {
  const to = String(body?.status ?? "");
  if (!["accepted", "preparing", "ready", "out_for_delivery", "collected", "cancelled"].includes(to)) throw new HttpError(400, "INVALID_STATUS", "Unknown status.");
  let riderId;
  if (to === "out_for_delivery") {
    const rider = (await query("SELECT id FROM users WHERE id = $1 AND role = 'rider'", [String(body?.riderId ?? "")]))[0];
    if (!rider) throw new HttpError(400, "VALIDATION_FAILED", "Choose a rider.");
    riderId = rider.id;
  }
  return move(id, to, user.id, { riderId });
}

export async function riders() {
  return (await query("SELECT id, name, phone FROM users WHERE role = 'rider' ORDER BY name")).map((r) => ({ id: r.id, name: r.name, phone: r.phone }));
}

export async function myDeliveries(user) {
  const rows = await query("SELECT * FROM orders WHERE rider_id = $1 AND status = 'out_for_delivery' ORDER BY updated_at", [user.id]);
  return Promise.all(rows.map(withItems));
}

/** The rider marks delivered with the code the customer reads out. 5 wrong tries per hour per order. */
export async function confirmDelivery(id, code, user) {
  const row = (await query("SELECT * FROM orders WHERE id = $1", [id]))[0];
  if (!row || row.rider_id !== user.id) throw new HttpError(404, "NOT_FOUND", "Delivery not found.");
  if (row.status !== "out_for_delivery") throw new HttpError(409, "INVALID_STATUS", "This order isn't out for delivery.");
  await hit(`deliver:${id}`, { limit: 5, windowSec: 3600 });
  if (typeof code !== "string" || !/^\d{4}$/.test(code) || !safeEqual(hashCode(id, code), row.delivery_code_hash)) throw new HttpError(400, "WRONG_CODE", "That code doesn't match. Ask the customer for the 4-digit code we texted them.");
  return move(id, "delivered", user.id);
}

/** Cancels online orders nobody paid for within `minutes`. */
export async function expireUnpaid(minutes = 30) {
  const cutoff = new Date(Date.now() - minutes * 60_000).toISOString();
  const rows = await query("SELECT id FROM orders WHERE status = 'awaiting_payment' AND created_at < $1 LIMIT 50", [cutoff]);
  for (const { id } of rows) await move(id, "cancelled", "system").catch(() => {});
  return rows.length;
}

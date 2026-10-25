// Demo backend for previews: ordering, kitchen board and rider deliveries on sample data.
// Ordering is open at any hour in the demo (the server enforces OPENING_HOURS).
import { CURRENCY, DELIVERY_ZONES, MIN_ORDER_MINOR } from "../config.js";
import { MENU } from "../data/menu.js";
import { canMove, DeliveryError, deliveryCode, orderCode, priceOrder } from "../../shared/delivery-rules.js";
import { normalizePhone } from "../../shared/validation.js";
import { registerAuthDemo } from "../lib/auth-demo.js";
import { demoError, demoRoute, demoTable } from "../lib/demo.js";
import { registerPaymentDemo } from "../lib/payments-demo.js";

export function registerDemo() {
  const auth = registerAuthDemo({ seedUsers: [{ id: "u-owner", phone: "+2348000000000", name: "Iya Basira", role: "admin" }, { id: "u-rider", phone: "+2348022222222", name: "Sule (rider)", role: "rider" }] });
  const orders = demoTable("orders", []);
  const soldOut = demoTable("soldout", []);
  const who = (token, roles) => {
    const u = auth.userFor(token);
    if (!u) throw demoError(401, "SIGN_IN_REQUIRED", "Please sign in.");
    if (!roles.includes(u.role)) throw demoError(403, "FORBIDDEN", "You don't have access to this.");
    return u;
  };
  const availability = () => Object.fromEntries(soldOut.all().map((s) => [s.id, false]));
  const event = (o, status) => ({ status, timeline: [...o.timeline, { status, at: new Date().toISOString() }] });

  demoRoute("GET", "/api/menu", () => ({ items: MENU.map((m) => ({ ...m, available: availability()[m.id] !== false })), open: true, zones: DELIVERY_ZONES, minOrderMinor: MIN_ORDER_MINOR }));
  demoRoute("POST", "/api/orders", ({ body }) => {
    const phone = normalizePhone(body?.customer?.phone);
    if (!body?.customer?.name || !phone) throw demoError(400, "VALIDATION_FAILED", "Some details need attention.");
    let priced;
    try {
      priced = priceOrder({ items: body.items, menu: MENU, availability: availability(), zoneId: body.zone, zones: DELIVERY_ZONES, minOrderMinor: MIN_ORDER_MINOR });
    } catch (e) {
      if (e instanceof DeliveryError) throw demoError(409, e.code, e.message);
      throw e;
    }
    const online = body.paymentMethod !== "pay_on_delivery";
    const code = deliveryCode();
    const status = online ? "awaiting_payment" : "received";
    const order = orders.insert({ id: crypto.randomUUID(), code: orderCode(), status, customer: { name: body.customer.name, phone, address: body.customer.address || null, landmark: body.customer.landmark || null }, zone: priced.zone.id, note: body.note || null, paymentMethod: online ? "online" : "pay_on_delivery", subtotalMinor: priced.subtotalMinor, deliveryMinor: priced.deliveryMinor, totalMinor: priced.totalMinor, currency: CURRENCY, items: priced.lines, riderId: null, deliveryCode: code, timeline: [{ status, at: new Date().toISOString() }] });
    // There's no SMS in the demo, so the code is shown on screen.
    return { order: { ...order, deliveryCode: undefined }, deliveryCodeSent: true, demoDeliveryCode: code };
  });
  demoRoute("GET", "/api/orders/track", ({ query }) => {
    const o = orders.find((x) => x.code === String(query.code ?? "").trim().toUpperCase() && x.customer.phone === normalizePhone(query.phone))[0];
    if (!o) throw demoError(404, "NOT_FOUND", "We couldn't find an order with that code and phone number.");
    return { order: { ...o, deliveryCode: undefined, riderId: undefined } };
  });
  demoRoute("GET", "/api/kitchen/orders", ({ token }) => {
    who(token, ["kitchen", "admin"]);
    return { orders: orders.find((o) => !["delivered", "collected", "cancelled", "awaiting_payment"].includes(o.status)).reverse().map((o) => ({ ...o, deliveryCode: undefined })), riders: [{ id: "u-rider", name: "Sule (rider)", phone: "+2348022222222" }] };
  });
  demoRoute("PATCH", "/api/kitchen/orders/:id", ({ token, params, body }) => {
    who(token, ["kitchen", "admin"]);
    const o = orders.get(params.id);
    if (!o || !canMove(o.status, body.status)) throw demoError(409, "INVALID_STATUS", "That status change isn't allowed.");
    return { order: orders.update(o.id, { ...event(o, body.status), ...(body.riderId ? { riderId: body.riderId } : {}) }) };
  });
  demoRoute("PUT", "/api/kitchen/menu/:itemId", ({ token, params, body }) => {
    who(token, ["kitchen", "admin"]);
    if (body.available) soldOut.remove(params.itemId);
    else if (!soldOut.get(params.itemId)) soldOut.insert({ id: params.itemId });
    return {};
  });
  demoRoute("GET", "/api/rider/deliveries", ({ token }) => {
    const u = who(token, ["rider"]);
    return { orders: orders.find((o) => o.riderId === u.id && o.status === "out_for_delivery").map((o) => ({ ...o, deliveryCode: undefined })) };
  });
  demoRoute("POST", "/api/rider/deliveries/:id/delivered", ({ token, params, body }) => {
    const u = who(token, ["rider"]);
    const o = orders.get(params.id);
    if (!o || o.riderId !== u.id || o.status !== "out_for_delivery") throw demoError(404, "NOT_FOUND", "Delivery not found.");
    if (body.code !== o.deliveryCode) throw demoError(400, "WRONG_CODE", "That code doesn't match. Ask the customer for the 4-digit code we texted them.");
    return { order: orders.update(o.id, event(o, "delivered")) };
  });
  registerPaymentDemo({
    resolveCharge: ({ purposeId }) => {
      const o = orders.get(purposeId);
      if (!o || o.status !== "awaiting_payment") throw demoError(409, "NOT_PAYABLE", "This order can't be paid now.");
      return { amountMinor: o.totalMinor, currency: o.currency, description: `Order ${o.code}` };
    },
    onPaid: (p) => {
      const o = orders.get(p.purposeId);
      if (o) orders.update(o.id, event(o, "received"));
    },
  });
}

// Demo backend for previews: the store's endpoints on sample data in the browser, using the same
// order rules as the server (shared/store-rules.js). Registered only when API_URL is empty.
import { DELIVERY_ZONES } from "../config.js";
import { PRODUCTS } from "../data/catalog.js";
import { canMove, OrderError, orderCode, priceOrder } from "../../shared/store-rules.js";
import { normalizePhone } from "../../shared/validation.js";
import { registerAuthDemo } from "../lib/auth-demo.js";
import { demoError, demoRoute, demoTable } from "../lib/demo.js";
import { registerPaymentDemo } from "../lib/payments-demo.js";

export function registerDemo() {
  const products = demoTable("products", PRODUCTS.map((p) => ({ ...p, active: true })));
  const orders = demoTable("orders", []);
  const auth = registerAuthDemo({ adminPhones: ["+2348000000000"] });
  const admin = (token) => {
    const u = auth.userFor(token);
    if (!u) throw demoError(401, "SIGN_IN_REQUIRED", "Please sign in.");
    if (u.role !== "admin") throw demoError(403, "FORBIDDEN", "You don't have access to this.");
    return u;
  };

  demoRoute("GET", "/api/products", () => ({ products: products.find((p) => p.active) }));

  demoRoute("POST", "/api/orders", ({ body }) => {
    const phone = normalizePhone(body?.customer?.phone);
    if (!body?.customer?.name || !phone) throw demoError(400, "VALIDATION_FAILED", "Some details need attention.", { ...(!body?.customer?.name ? { name: "Enter your name." } : {}), ...(!phone ? { phone: "Enter a valid phone number." } : {}) });
    let priced;
    try {
      priced = priceOrder(body.items, new Map(products.all().map((p) => [p.id, p])), body.zone, DELIVERY_ZONES);
    } catch (e) {
      if (e instanceof OrderError) throw demoError(409, e.code, e.message);
      throw e;
    }
    for (const l of priced.lines) products.update(l.productId, (p) => ({ stock: p.stock - l.quantity }));
    const online = body.paymentMethod !== "pay_on_delivery";
    const order = orders.insert({
      id: crypto.randomUUID(),
      code: orderCode("LP"),
      status: online ? "awaiting_payment" : "pending",
      customer: { name: body.customer.name, phone, email: body.customer.email || null, address: body.customer.address || null },
      zone: priced.zone.id,
      paymentMethod: online ? "online" : "pay_on_delivery",
      subtotalMinor: priced.subtotalMinor,
      deliveryMinor: priced.deliveryMinor,
      totalMinor: priced.totalMinor,
      currency: "NGN",
      createdAt: new Date().toISOString(),
      items: priced.lines.map(({ productId, name, unitMinor, quantity }) => ({ productId, name, unitMinor, quantity })),
    });
    return { order };
  });

  demoRoute("GET", "/api/orders/track", ({ query }) => {
    const order = orders.find((o) => o.code === String(query.code ?? "").trim().toUpperCase() && o.customer.phone === normalizePhone(query.phone))[0];
    if (!order) throw demoError(404, "NOT_FOUND", "We couldn't find an order with that code and phone number.");
    return { order };
  });

  demoRoute("GET", "/api/admin/orders", ({ token, query }) => {
    admin(token);
    return { orders: orders.find((o) => !query.status || o.status === query.status) };
  });
  demoRoute("PATCH", "/api/admin/orders/:id", ({ token, params, body }) => {
    admin(token);
    const o = orders.get(params.id);
    if (!o) throw demoError(404, "NOT_FOUND", "Order not found.");
    if (!canMove(o.status, body.status)) throw demoError(409, "INVALID_STATUS", "That status change isn't allowed.");
    if (body.status === "cancelled") for (const it of o.items) products.update(it.productId, (p) => ({ stock: p.stock + it.quantity }));
    return { order: orders.update(o.id, { status: body.status }) };
  });
  demoRoute("GET", "/api/admin/products", ({ token }) => {
    admin(token);
    return { products: products.all() };
  });
  demoRoute("PATCH", "/api/admin/products/:id", ({ token, params, body }) => {
    admin(token);
    const patch = {};
    if (body.priceMinor !== undefined) patch.priceMinor = Number(body.priceMinor);
    if (body.stock !== undefined) patch.stock = Number(body.stock);
    if (typeof body.active === "boolean") patch.active = body.active;
    return { product: products.update(params.id, patch) };
  });

  registerPaymentDemo({
    resolveCharge: ({ purpose, purposeId }) => {
      const o = purpose === "order" ? orders.get(purposeId) : null;
      if (!o || o.status !== "awaiting_payment") throw demoError(409, "NOT_PAYABLE", "This order can't be paid.");
      return { amountMinor: o.totalMinor, currency: o.currency, description: `Order ${o.code}` };
    },
    onPaid: (p) => orders.update(p.purposeId, { status: "paid", paidAt: new Date().toISOString() }),
  });
}

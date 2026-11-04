// Demo backend for previews: the POS endpoints on sample data, with the same sale rules as the server.
import { LOW_STOCK_DEFAULT } from "../config.js";
import { PRODUCTS } from "../data/products.js";
import { MOVEMENT_REASONS, priceSale, SaleError } from "../../shared/pos-rules.js";
import { registerAuthDemo } from "../lib/auth-demo.js";
import { demoError, demoRoute, demoTable } from "../lib/demo.js";

export function registerDemo() {
  const products = demoTable("products", PRODUCTS.map((p) => ({ reorderLevel: LOW_STOCK_DEFAULT, ...p, active: true })));
  const sales = demoTable("sales", []);
  const auth = registerAuthDemo({ adminPhones: ["+2348000000000"], staff: { "+2348011111111": "cashier" }, staffRoles: ["cashier"] });
  const who = (token, roles = ["cashier", "admin"]) => {
    const u = auth.userFor(token);
    if (!u) throw demoError(401, "SIGN_IN_REQUIRED", "Please sign in.");
    if (!roles.includes(u.role)) throw demoError(403, "FORBIDDEN", "You don't have access to this.");
    return u;
  };

  demoRoute("GET", "/api/pos/products", ({ token }) => {
    const u = who(token);
    return { products: products.find((p) => p.active).map((p) => (u.role === "admin" ? p : { ...p, costMinor: undefined })) };
  });
  demoRoute("POST", "/api/pos/sales", ({ token, body }) => {
    const u = who(token);
    const existing = sales.get(body.id);
    if (existing) return { sale: existing, replayed: true };
    let priced;
    try {
      priced = priceSale({ lines: body.lines, products: new Map(products.all().map((p) => [p.id, p])), paymentMethod: body.paymentMethod, cashReceivedMinor: body.cashReceivedMinor, allowShort: body.offline === true });
    } catch (e) {
      if (e instanceof SaleError) throw demoError(409, e.code, e.message);
      throw e;
    }
    for (const l of priced.lines) products.update(l.productId, (p) => ({ stock: p.stock - l.quantity }));
    const sale = sales.insert({ id: body.id, number: `S-${body.id.slice(0, 6).toUpperCase()}`, cashierId: u.id, paymentMethod: body.paymentMethod, totalMinor: priced.totalMinor, costMinor: priced.lines.reduce((s, l) => s + l.costMinor * l.quantity, 0), changeMinor: priced.changeMinor, offline: Boolean(body.offline), soldAt: body.soldAt ?? new Date().toISOString(), items: priced.lines });
    return { sale, replayed: false };
  });
  demoRoute("GET", "/api/pos/report", ({ token, query }) => {
    const u = who(token);
    const from = new Date(`${query.date}T00:00:00+01:00`).getTime();
    const day = sales.find((s) => new Date(s.soldAt).getTime() >= from && new Date(s.soldAt).getTime() < from + 86_400_000);
    const byMethod = {};
    for (const s of day) byMethod[s.paymentMethod] = (byMethod[s.paymentMethod] ?? 0) + s.totalMinor;
    const total = day.reduce((s, x) => s + x.totalMinor, 0);
    return {
      report: {
        date: query.date,
        salesCount: day.length,
        totalMinor: total,
        byMethod,
        ...(u.role === "admin" ? { grossProfitMinor: total - day.reduce((s, x) => s + x.costMinor, 0) } : {}),
        offlineSales: day.filter((s) => s.offline).length,
        shortStockSales: 0,
        topProducts: [],
        lowStock: products.find((p) => p.active && p.stock <= p.reorderLevel).map(({ id, name, stock, reorderLevel }) => ({ id, name, stock, reorderLevel })),
      },
    };
  });
  demoRoute("GET", "/api/admin/products", ({ token }) => (who(token, ["admin"]), { products: products.all() }));
  demoRoute("PUT", "/api/admin/products", ({ token, body }) => {
    who(token, ["admin"]);
    if (!body.name || !Number.isSafeInteger(body.priceMinor) || body.priceMinor <= 0) throw demoError(400, "VALIDATION_FAILED", "Enter a name and a price above zero.");
    if (products.find((p) => p.sku === body.sku && p.id !== body.id).length) throw demoError(409, "SKU_TAKEN", "Another product has that SKU.");
    const p = body.id && products.get(body.id) ? products.update(body.id, body) : products.insert({ id: crypto.randomUUID(), stock: 0, reorderLevel: LOW_STOCK_DEFAULT, costMinor: 0, active: true, ...body });
    return { product: p };
  });
  demoRoute("POST", "/api/admin/products/:id/stock", ({ token, params, body }) => {
    who(token, ["admin"]);
    const p = products.get(params.id);
    const d = Number(body.delta);
    if (!p || !Number.isInteger(d) || d === 0 || p.stock + d < 0 || !MOVEMENT_REASONS[body.reason]) throw demoError(409, "INVALID_STOCK", "That would leave negative stock.");
    return { product: products.update(p.id, { stock: p.stock + d }) };
  });
}

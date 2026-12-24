// POS logic: products, sales (online and synced offline), stock movements, daily report.
import { randomUUID } from "node:crypto";
import { APP_NAME, LOW_STOCK_DEFAULT } from "../../src/config.js";
import { PRODUCTS } from "../../src/data/products.js";
import { formatMoney } from "../../shared/money.js";
import { MOVEMENT_REASONS, priceSale, SaleError } from "../../shared/pos-rules.js";
import { cleanText, normalizePhone } from "../../shared/validation.js";
import { HttpError } from "../lib/http.js";
import { nowIso, query, toInt, tx } from "../lib/sql.js";
import { notifyQuietly } from "../notify/index.js";

const toProduct = (r) => ({ id: r.id, sku: r.sku, name: r.name, priceMinor: toInt(r.price_minor), costMinor: toInt(r.cost_minor), stock: Number(r.stock), reorderLevel: Number(r.reorder_level), active: r.active });
const toSale = (r, items = []) => ({
  id: r.id,
  number: r.number,
  cashierId: r.cashier_id,
  paymentMethod: r.payment_method,
  totalMinor: toInt(r.total_minor),
  changeMinor: toInt(r.change_minor),
  cashReceivedMinor: r.cash_received_minor === null ? null : toInt(r.cash_received_minor),
  offline: r.offline,
  shortStock: r.short_stock,
  soldAt: new Date(r.sold_at).toISOString(),
  items: items.map((i) => ({ productId: i.product_id, name: i.name, unitMinor: toInt(i.unit_minor), quantity: Number(i.quantity) })),
});

export async function seedProducts() {
  const [{ n }] = await query("SELECT count(*)::int AS n FROM products");
  if (Number(n) > 0) return;
  for (const p of PRODUCTS) {
    await query("INSERT INTO products (id, sku, name, price_minor, cost_minor, stock, reorder_level, active, updated_at) VALUES ($1,$2,$3,$4,$5,$6,$7,true,$8) ON CONFLICT (id) DO NOTHING", [
      p.id, p.sku, p.name, p.priceMinor, p.costMinor, p.stock, p.reorderLevel ?? LOW_STOCK_DEFAULT, nowIso(),
    ]);
  }
}

export async function listProducts({ includeInactive = false, includeCost = false } = {}) {
  const rows = await query(includeInactive ? "SELECT * FROM products ORDER BY name" : "SELECT * FROM products WHERE active = true ORDER BY name");
  // Cashiers don't see cost prices (margins are the owner's business).
  return rows.map(toProduct).map((p) => (includeCost ? p : { ...p, costMinor: undefined }));
}

const SALE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Records a sale. `body.id` is the till's UUID: sending the same sale again returns the stored one.
 * Offline sales (already handed over) are accepted even if stock runs short, and flagged.
 */
export async function recordSale(body, cashier) {
  if (typeof body?.id !== "string" || !SALE_ID.test(body.id)) throw new HttpError(400, "INVALID_SALE", "Each sale needs an id from the till.");
  const offline = body.offline === true;
  const soldAt = offline && body.soldAt && !Number.isNaN(Date.parse(body.soldAt)) && Date.parse(body.soldAt) <= Date.now() + 60_000 && Date.parse(body.soldAt) > Date.now() - 30 * 86_400_000 ? new Date(body.soldAt).toISOString() : nowIso();
  const phone = body.customerPhone ? normalizePhone(body.customerPhone) : null;
  const existing = (await query("SELECT * FROM sales WHERE id = $1", [body.id]))[0];
  if (existing) return { sale: await saleWithItems(existing), replayed: true };

  let result;
  try {
    result = await tx(async (q) => {
      const ids = [...new Set((body.lines ?? []).map((l) => String(l?.productId ?? "")))].slice(0, 100);
      const products = new Map((await q("SELECT * FROM products WHERE id = ANY($1)", [ids])).map((r) => [r.id, toProduct(r)]));
      const priced = priceSale({ lines: body.lines, products, paymentMethod: body.paymentMethod, cashReceivedMinor: body.cashReceivedMinor === undefined ? undefined : Number(body.cashReceivedMinor), allowShort: offline });
      for (const l of priced.lines) {
        const ok = await q(offline ? "UPDATE products SET stock = stock - $2, updated_at = $3 WHERE id = $1 RETURNING id" : "UPDATE products SET stock = stock - $2, updated_at = $3 WHERE id = $1 AND stock >= $2 RETURNING id", [l.productId, l.quantity, nowIso()]);
        if (!ok.length) throw new SaleError("OUT_OF_STOCK", `${l.name} just ran out.`);
        await q("INSERT INTO stock_movements (id, product_id, delta, reason, ref, created_by, created_at) VALUES ($1,$2,$3,'sale',$4,$5,$6)", [randomUUID(), l.productId, -l.quantity, body.id, cashier.id, nowIso()]);
      }
      const number = `S${soldAt.slice(2, 10).replace(/-/g, "")}-${body.id.slice(0, 6).toUpperCase()}`;
      const cost = priced.lines.reduce((s, l) => s + l.costMinor * l.quantity, 0);
      const inserted = await q(
        `INSERT INTO sales (id, number, cashier_id, payment_method, total_minor, cost_minor, cash_received_minor, change_minor, customer_phone, offline, short_stock, sold_at, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) ON CONFLICT (id) DO NOTHING RETURNING *`,
        [body.id, number, cashier.id, body.paymentMethod, priced.totalMinor, cost, body.paymentMethod === "cash" ? Number(body.cashReceivedMinor) : null, priced.changeMinor, phone, offline, priced.short.length > 0, soldAt, nowIso()],
      );
      // Another request stored this sale first: undo this one's stock changes.
      if (!inserted.length) throw new SaleError("DUPLICATE", "duplicate");
      for (const l of priced.lines) {
        await q("INSERT INTO sale_items (id, sale_id, product_id, name, unit_minor, cost_minor, quantity) VALUES ($1,$2,$3,$4,$5,$6,$7)", [randomUUID(), body.id, l.productId, l.name, l.unitMinor, l.costMinor, l.quantity]);
      }
      return inserted[0];
    });
  } catch (e) {
    if (e instanceof SaleError && e.code === "DUPLICATE") return { sale: await saleWithItems((await query("SELECT * FROM sales WHERE id = $1", [body.id]))[0]), replayed: true };
    if (e instanceof SaleError) throw new HttpError(409, e.code, e.message);
    throw e;
  }
  const sale = await saleWithItems(result);
  if (phone) void notifyQuietly({ to: phone, template: "payment_received", data: { amount: formatMoney(sale.totalMinor), purpose: `your purchase at ${APP_NAME}`, reference: sale.number } });
  return { sale, replayed: false };
}

async function saleWithItems(row) {
  return toSale(row, await query("SELECT * FROM sale_items WHERE sale_id = $1 ORDER BY name", [row.id]));
}

/** Owner: restock, write off or correct stock (always recorded as a movement). */
export async function adjustStock(productId, { delta, reason, note }, user) {
  const d = Number(delta);
  if (!Number.isInteger(d) || d === 0 || Math.abs(d) > 100_000) throw new HttpError(400, "VALIDATION_FAILED", "Enter a whole number, e.g. 24 or -2.", { delta: "Enter a whole number." });
  if (!MOVEMENT_REASONS[reason]) throw new HttpError(400, "VALIDATION_FAILED", "Choose a reason.", { reason: "Choose a reason." });
  return tx(async (q) => {
    const rows = await q("UPDATE products SET stock = stock + $2, updated_at = $3 WHERE id = $1 AND stock + $2 >= 0 RETURNING *", [productId, d, nowIso()]);
    if (!rows.length) throw new HttpError(409, "INVALID_STOCK", "That would leave negative stock (or the product doesn't exist).");
    await q("INSERT INTO stock_movements (id, product_id, delta, reason, ref, created_by, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7)", [randomUUID(), productId, d, reason, cleanText(note, 120) || null, user.id, nowIso()]);
    return toProduct(rows[0]);
  });
}

export async function upsertProduct(body) {
  const name = cleanText(body?.name, 120);
  const sku = cleanText(body?.sku, 40);
  const price = Number(body?.priceMinor);
  const cost = Number(body?.costMinor ?? 0);
  const reorder = Number(body?.reorderLevel ?? LOW_STOCK_DEFAULT);
  const problems = {};
  if (!name) problems.name = "Enter a name.";
  if (!/^[A-Za-z0-9-]{3,40}$/.test(sku)) problems.sku = "Use 3-40 letters, digits or dashes.";
  if (!Number.isSafeInteger(price) || price <= 0) problems.priceMinor = "Price must be above zero.";
  if (!Number.isSafeInteger(cost) || cost < 0) problems.costMinor = "Cost can't be negative.";
  if (!Number.isInteger(reorder) || reorder < 0) problems.reorderLevel = "Reorder level must be 0 or more.";
  if (Object.keys(problems).length) throw new HttpError(400, "VALIDATION_FAILED", "Some fields need attention.", problems);
  const id = typeof body.id === "string" && /^[\w-]{1,60}$/.test(body.id) ? body.id : randomUUID();
  try {
    const rows = await query(
      `INSERT INTO products (id, sku, name, price_minor, cost_minor, stock, reorder_level, active, updated_at) VALUES ($1,$2,$3,$4,$5,0,$6,$7,$8)
       ON CONFLICT (id) DO UPDATE SET sku = EXCLUDED.sku, name = EXCLUDED.name, price_minor = EXCLUDED.price_minor, cost_minor = EXCLUDED.cost_minor, reorder_level = EXCLUDED.reorder_level, active = EXCLUDED.active, updated_at = EXCLUDED.updated_at
       RETURNING *`,
      [id, sku, name, price, cost, reorder, body.active !== false, nowIso()],
    );
    return toProduct(rows[0]);
  } catch (e) {
    if (e?.code === "23505") throw new HttpError(409, "SKU_TAKEN", "Another product has that SKU.", { sku: "Another product has that SKU." });
    throw e;
  }
}

/** One day's figures, in the shop's time zone (+01:00). Profit only for the owner. */
export async function dailyReport(date, { includeProfit }) {
  if (typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new HttpError(400, "INVALID_DATE", "Choose a date.");
  const from = new Date(`${date}T00:00:00+01:00`).toISOString();
  const to = new Date(new Date(from).getTime() + 86_400_000).toISOString();
  const sales = await query("SELECT * FROM sales WHERE sold_at >= $1 AND sold_at < $2 ORDER BY sold_at", [from, to]);
  const byMethod = {};
  let total = 0;
  let cost = 0;
  for (const s of sales) {
    byMethod[s.payment_method] = (byMethod[s.payment_method] ?? 0) + toInt(s.total_minor);
    total += toInt(s.total_minor);
    cost += toInt(s.cost_minor);
  }
  const top = await query(
    `SELECT i.name, sum(i.quantity)::int AS quantity, sum(i.unit_minor * i.quantity) AS total_minor
     FROM sale_items i JOIN sales s ON s.id = i.sale_id WHERE s.sold_at >= $1 AND s.sold_at < $2
     GROUP BY i.name ORDER BY sum(i.quantity) DESC LIMIT 5`,
    [from, to],
  );
  const low = (await query("SELECT * FROM products WHERE active = true AND stock <= reorder_level ORDER BY stock")).map(toProduct);
  return {
    date,
    salesCount: sales.length,
    totalMinor: total,
    byMethod,
    ...(includeProfit ? { grossProfitMinor: total - cost } : {}),
    offlineSales: sales.filter((s) => s.offline).length,
    shortStockSales: sales.filter((s) => s.short_stock).length,
    topProducts: top.map((t) => ({ name: t.name, quantity: Number(t.quantity), totalMinor: toInt(t.total_minor) })),
    lowStock: low.map(({ id, name, stock, reorderLevel }) => ({ id, name, stock, reorderLevel })),
  };
}

export async function movements(productId) {
  const rows = await query("SELECT * FROM stock_movements WHERE product_id = $1 ORDER BY created_at DESC LIMIT 50", [productId]);
  return rows.map((r) => ({ delta: Number(r.delta), reason: r.reason, ref: r.ref, at: new Date(r.created_at).toISOString() }));
}

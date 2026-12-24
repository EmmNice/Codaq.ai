import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ASSEMBLED, baseUrl, call } from "./helpers";

const T = `${ASSEMBLED}pos-inventory/server/`;
Object.assign(process.env, { NOTIFY_PROVIDER: "console", EMAIL_PROVIDER: "console", ADMIN_PHONES: "+2348000000000", OTP_SECRET: "x".repeat(40) });
const { start } = await import(`${T}index.js`);
const { PROVIDERS } = await import(`${T}notify/providers.js`);
let server: Server;
let base: string;
let owner: string;
let cashier: string;
let n = 0;
const ip = () => ({ "x-forwarded-for": `10.3.0.${++n}` });
async function signIn(phone: string) {
  const h = ip();
  const r = await call(base, "/api/auth/code", { body: { phone }, headers: h });
  const code = /(\d{6})/.exec(PROVIDERS.console.outbox.at(-1).text)![1];
  return (await call(base, "/api/auth/verify", { body: { challengeId: r.body.challengeId, code }, headers: h })).body.token as string;
}
const stock = async (id: string) => (await call(base, "/api/admin/products", { token: owner })).body.products.find((p: { id: string }) => p.id === id).stock;
const sale = (body: Record<string, unknown>, token = cashier) => call(base, "/api/pos/sales", { body: { id: randomUUID(), ...body }, token });
const today = () => new Date(Date.now() + 3600_000).toISOString().slice(0, 10);

beforeAll(async () => {
  server = await start({ port: 0 });
  base = baseUrl(server);
  owner = await signIn("08000000000");
  await call(base, "/api/admin/staff", { method: "PUT", body: { phone: "08011111111", role: "cashier", name: "Bisi" }, token: owner });
  cashier = await signIn("08011111111");
});
afterAll(() => server?.close());

describe("POS server", () => {
  it("needs a cashier or the owner; cashiers don't see cost prices", async () => {
    expect((await call(base, "/api/pos/products")).status).toBe(401);
    const stranger = await signIn("08099990000");
    expect((await call(base, "/api/pos/products", { token: stranger })).status).toBe(403);
    const asCashier = (await call(base, "/api/pos/products", { token: cashier })).body.products;
    expect(asCashier[0].costMinor).toBeUndefined();
    expect((await call(base, "/api/pos/products", { token: owner })).body.products[0].costMinor).toBeTypeOf("number");
    expect((await call(base, "/api/admin/products", { token: cashier })).status).toBe(403);
  });
  it("prices a cash sale from the database, gives change, reduces stock and records movements", async () => {
    const before = await stock("p-peak");
    const r = await sale({ lines: [{ productId: "p-peak", quantity: 2, priceMinor: 1 }, { productId: "p-indomie", quantity: 4 }], paymentMethod: "cash", cashReceivedMinor: 300_000 });
    expect(r.body.sale).toMatchObject({ totalMinor: 270_000, changeMinor: 30_000, paymentMethod: "cash" });
    expect(await stock("p-peak")).toBe(before - 2);
    const mv = await call(base, "/api/admin/products/p-peak/movements", { token: owner });
    expect(mv.body.movements[0]).toMatchObject({ delta: -2, reason: "sale" });
  });
  it("refuses not enough cash, unknown methods and selling more than the stock", async () => {
    expect((await sale({ lines: [{ productId: "p-milo", quantity: 1 }], paymentMethod: "cash", cashReceivedMinor: 100 })).body.error).toBe("NOT_ENOUGH_CASH");
    expect((await sale({ lines: [{ productId: "p-milo", quantity: 1 }], paymentMethod: "bitcoin" })).body.error).toBe("INVALID_METHOD");
    expect((await sale({ lines: [{ productId: "p-tomato", quantity: 50 }], paymentMethod: "transfer" })).body.error).toBe("OUT_OF_STOCK");
    expect((await sale({ id: "not-a-uuid", lines: [{ productId: "p-milo", quantity: 1 }], paymentMethod: "transfer" })).status).toBe(400);
  });
  it("a sale sent twice (offline sync retry) is stored and counted once", async () => {
    const id = randomUUID();
    const before = await stock("p-soap");
    const body = { id, lines: [{ productId: "p-soap", quantity: 3 }], paymentMethod: "transfer", offline: true, soldAt: new Date(Date.now() - 600_000).toISOString() };
    const results = await Promise.all([call(base, "/api/pos/sales", { body, token: cashier }), call(base, "/api/pos/sales", { body, token: cashier }), call(base, "/api/pos/sales", { body, token: cashier })]);
    expect(results.every((r) => r.status === 200)).toBe(true);
    expect(results.filter((r) => r.body.replayed === false)).toHaveLength(1);
    expect(await stock("p-soap")).toBe(before - 3);
  });
  it("offline sales are accepted past zero stock and flagged for a recount", async () => {
    const left = await stock("p-tomato");
    const r = await sale({ lines: [{ productId: "p-tomato", quantity: left + 2 }], paymentMethod: "cash", cashReceivedMinor: 10_000_000, offline: true });
    expect(r.body.sale.shortStock).toBe(true);
    const report = (await call(base, `/api/pos/report?date=${today()}`, { token: owner })).body.report;
    expect(report.shortStockSales).toBeGreaterThanOrEqual(1);
    expect(report.lowStock.map((p: { id: string }) => p.id)).toContain("p-tomato");
  });
  it("owner restocks and corrects stock (never below zero); cashiers can't", async () => {
    const before = await stock("p-eggs");
    expect((await call(base, "/api/admin/products/p-eggs/stock", { body: { delta: 12, reason: "restock" }, token: owner })).body.product.stock).toBe(before + 12);
    expect((await call(base, "/api/admin/products/p-eggs/stock", { body: { delta: -1000, reason: "count" }, token: owner })).status).toBe(409);
    expect((await call(base, "/api/admin/products/p-eggs/stock", { body: { delta: 5, reason: "gift" }, token: owner })).status).toBe(400);
    expect((await call(base, "/api/admin/products/p-eggs/stock", { body: { delta: 5, reason: "restock" }, token: cashier })).status).toBe(403);
  });
  it("owner adds products; duplicate SKUs are refused", async () => {
    const p = await call(base, "/api/admin/products", { method: "PUT", body: { name: "Groundnut oil, 75cl", sku: "6154000099", priceMinor: 220_000, costMinor: 180_000 }, token: owner });
    expect(p.body.product).toMatchObject({ stock: 0, priceMinor: 220_000 });
    expect((await call(base, "/api/admin/products", { method: "PUT", body: { name: "Copy", sku: "6154000099", priceMinor: 1 }, token: owner })).status).toBe(409);
  });
  it("the daily report adds up and shows profit only to the owner", async () => {
    const o = (await call(base, `/api/pos/report?date=${today()}`, { token: owner })).body.report;
    const c = (await call(base, `/api/pos/report?date=${today()}`, { token: cashier })).body.report;
    expect(o.totalMinor).toBe(Object.values(o.byMethod as Record<string, number>).reduce((a, b) => a + b, 0));
    expect(o.grossProfitMinor).toBeTypeOf("number");
    expect(c.grossProfitMinor).toBeUndefined();
    expect(o.salesCount).toBeGreaterThanOrEqual(3);
  });
});

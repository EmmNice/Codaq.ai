// Online store server, end to end on an embedded database, with the test checkout.
import type { Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ASSEMBLED, baseUrl, call } from "./helpers";

const T = `${ASSEMBLED}online-store/server/`;
Object.assign(process.env, { NOTIFY_PROVIDER: "console", EMAIL_PROVIDER: "console", ADMIN_PHONES: "+2348000000000", OTP_SECRET: "x".repeat(40), PUBLIC_APP_URL: "https://shop.example" });
delete process.env.PAYSTACK_SECRET_KEY;
delete process.env.FLUTTERWAVE_SECRET_KEY;

const { start } = await import(`${T}index.js`);
const { PROVIDERS } = await import(`${T}notify/providers.js`);
let server: Server;
let base: string;
let n = 0;
const ip = () => ({ "x-forwarded-for": `10.1.0.${++n}` });

async function signIn(phone: string) {
  const h = ip();
  const r = await call(base, "/api/auth/code", { body: { phone }, headers: h });
  const code = /(\d{6})/.exec(PROVIDERS.console.outbox.at(-1).text)![1];
  return (await call(base, "/api/auth/verify", { body: { challengeId: r.body.challengeId, code }, headers: h })).body.token as string;
}
const order = (items: unknown, extra: Record<string, unknown> = {}) =>
  call(base, "/api/orders", { body: { items, customer: { name: "Ada Obi", phone: "0803 123 4567", address: "12 Herbert Macaulay Way, Yaba" }, zone: "mainland", ...extra }, headers: ip() });
const stockOf = async (id: string) => (await call(base, "/api/products")).body.products.find((p: { id: string }) => p.id === id)?.stock;

async function payWithTestCheckout(orderId: string) {
  const c = await call(base, "/api/payments/checkout", { body: { purpose: "order", purposeId: orderId }, headers: ip() });
  expect(c.status).toBe(200);
  expect(c.body.testCheckout).toBe(true);
  await fetch(`${base}/api/payments/test-checkout/${c.body.reference}`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: "outcome=success", redirect: "manual" });
  return (await call(base, `/api/payments/${c.body.reference}`)).body;
}

beforeAll(async () => {
  server = await start({ port: 0 });
  base = baseUrl(server);
});
afterAll(() => server?.close());

describe("online store server", () => {
  it("seeds the catalogue and prices orders from the database, not the request", async () => {
    expect((await call(base, "/api/products")).body.products).toHaveLength(12);
    const r = await order([{ productId: "rice-5kg", quantity: 2, priceMinor: 1 }], { totalMinor: 1, deliveryMinor: 0 });
    expect(r.status).toBe(200);
    expect(r.body.order).toMatchObject({ subtotalMinor: 1_900_000, deliveryMinor: 150_000, totalMinor: 2_050_000, status: "awaiting_payment" });
    expect(r.body.order.code).toMatch(/^LP-[A-Z2-9]{6}$/);
  });
  it("validates customers and items", async () => {
    const bad = await call(base, "/api/orders", { body: { items: [{ productId: "rice-5kg", quantity: 1 }], customer: { name: "", phone: "123" }, zone: "mainland" }, headers: ip() });
    expect(bad.status).toBe(400);
    expect(Object.keys(bad.body.details)).toEqual(expect.arrayContaining(["name", "phone", "address"]));
    expect((await order([{ productId: "chin-chin-500g", quantity: 1 }])).body.error).toBe("OUT_OF_STOCK");
    expect((await order([{ productId: "rice-5kg", quantity: 0 }])).body.error).toBe("INVALID_ITEM");
    expect((await order([{ productId: "nope", quantity: 1 }])).body.error).toBe("UNAVAILABLE");
    expect((await order([{ productId: "rice-5kg", quantity: 1 }], { zone: "mars" })).body.error).toBe("INVALID_ZONE");
  });
  it("pays through checkout, marks the order paid once and texts the customer", async () => {
    const before = await stockOf("beans-2kg");
    const { order: o } = (await order([{ productId: "beans-2kg", quantity: 3 }])).body;
    expect(await stockOf("beans-2kg")).toBe(before - 3);
    const sent = PROVIDERS.console.outbox.length;
    const p = await payWithTestCheckout(o.id);
    expect(p).toMatchObject({ status: "success", amountMinor: o.totalMinor });
    const tracked = await call(base, `/api/orders/track?code=${o.code}&phone=08031234567`, { headers: ip() });
    expect(tracked.body.order.status).toBe("paid");
    expect(PROVIDERS.console.outbox.slice(sent).some((m: { text: string }) => m.text.includes(o.code))).toBe(true);
    // A second checkout for a paid order is refused.
    expect((await call(base, "/api/payments/checkout", { body: { purpose: "order", purposeId: o.id }, headers: ip() })).body.error).toBe("NOT_PAYABLE");
  });
  it("tracking needs the code and the matching phone number", async () => {
    const { order: o } = (await order([{ productId: "garri-2kg", quantity: 1 }])).body;
    expect((await call(base, `/api/orders/track?code=${o.code}&phone=08099999999`, { headers: ip() })).status).toBe(404);
    expect((await call(base, `/api/orders/track?code=${o.code}&phone=%2B2348031234567`, { headers: ip() })).status).toBe(200);
  });
  it("never oversells the last units, even with simultaneous orders", async () => {
    const left = await stockOf("malt-6");
    const results = await Promise.all([order([{ productId: "malt-6", quantity: left }]), order([{ productId: "malt-6", quantity: left }])]);
    expect(results.filter((r) => r.status === 200)).toHaveLength(1);
    expect(await stockOf("malt-6")).toBe(0);
  });
  it("owner dashboard: admin only, valid status changes, cancelling returns stock", async () => {
    expect((await call(base, "/api/admin/orders")).status).toBe(401);
    const customer = await signIn("08021234567");
    expect((await call(base, "/api/admin/orders", { token: customer })).status).toBe(403);
    const owner = await signIn("08000000000");
    const list = await call(base, "/api/admin/orders", { token: owner });
    expect(list.body.orders.length).toBeGreaterThan(0);

    const { order: pod } = (await order([{ productId: "zobo-50cl", quantity: 4 }], { paymentMethod: "pay_on_delivery" })).body;
    expect(pod.status).toBe("pending");
    const move = (status: string) => call(base, `/api/admin/orders/${pod.id}`, { method: "PATCH", body: { status }, token: owner });
    expect((await move("delivered")).status).toBe(409);
    expect((await move("preparing")).body.order.status).toBe("preparing");
    expect((await move("out_for_delivery")).body.order.status).toBe("out_for_delivery");
    expect((await move("delivered")).body.order.status).toBe("delivered");

    const before = await stockOf("water-75cl-12");
    const { order: c } = (await order([{ productId: "water-75cl-12", quantity: 5 }])).body;
    await call(base, `/api/admin/orders/${c.id}`, { method: "PATCH", body: { status: "cancelled" }, token: owner });
    expect(await stockOf("water-75cl-12")).toBe(before);

    const upd = await call(base, "/api/admin/products/zobo-50cl", { method: "PATCH", body: { priceMinor: 80_000, stock: 100 }, token: owner });
    expect(upd.body.product).toMatchObject({ priceMinor: 80_000, stock: 100 });
    expect((await call(base, "/api/admin/products/zobo-50cl", { method: "PATCH", body: { priceMinor: -5 }, token: owner })).status).toBe(400);
    expect((await call(base, "/api/admin/products/zobo-50cl", { method: "PATCH", body: { priceMinor: 1 }, token: customer })).status).toBe(403);
  });
});

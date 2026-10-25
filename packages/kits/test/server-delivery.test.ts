import type { Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ASSEMBLED, baseUrl, call } from "./helpers";

const T = `${ASSEMBLED}delivery-orders/`;
Object.assign(process.env, { NOTIFY_PROVIDER: "console", EMAIL_PROVIDER: "console", ADMIN_PHONES: "+2348000000000", OTP_SECRET: "x".repeat(40), PUBLIC_APP_URL: "https://food.example" });
delete process.env.PAYSTACK_SECRET_KEY;
const { start } = await import(`${T}server/index.js`);
const { PROVIDERS } = await import(`${T}server/notify/providers.js`);
const svc = await import(`${T}server/delivery/service.js`);
const rules = await import(`${T}shared/delivery-rules.js`);
const sql = await import(`${T}server/lib/sql.js`);
let server: Server;
let base: string;
let n = 0;
const ip = () => ({ "x-forwarded-for": `10.6.0.${++n}` });
async function signIn(phone: string) {
  const h = ip();
  const r = await call(base, "/api/auth/code", { body: { phone }, headers: h });
  const code = /(\d{6})/.exec(PROVIDERS.console.outbox.at(-1).text)![1];
  const v = (await call(base, "/api/auth/verify", { body: { challengeId: r.body.challengeId, code }, headers: h })).body;
  return { token: v.token as string, id: v.user.id as string };
}
const customer = { name: "Femi", phone: "0803 123 4567", address: "3 Opebi Road", landmark: "Near the church" };
const lastCodeFor = (orderCode: string) => /is (\d{4})\./.exec(PROVIDERS.console.outbox.filter((m: { text: string }) => m.text.includes(`order ${orderCode}`) && /delivery code/.test(m.text)).at(-1).text)![1]!;
let owner: { token: string; id: string };
let rider: { token: string; id: string };
let rider2: { token: string; id: string };
const at = (hhmm: string, day = 3) => {
  // A Wednesday in Lagos at hh:mm.
  const d = new Date("2026-11-04T00:00:00+01:00");
  const [h, m] = hhmm.split(":").map(Number);
  return d.getTime() + day * 0 + (h! * 60 + m!) * 60_000;
};

beforeAll(async () => {
  server = await start({ port: 0 });
  base = baseUrl(server);
  owner = await signIn("08000000000");
  for (const [phone, name] of [["08022222222", "Sule"], ["08033333333", "Musa"]]) await call(base, "/api/admin/staff", { method: "PUT", body: { phone, role: "rider", name }, token: owner.token });
  rider = await signIn("08022222222");
  rider2 = await signIn("08033333333");
});
afterAll(() => server?.close());

describe("delivery rules", () => {
  it("opening hours use the kitchen's time zone", () => {
    const hours = { 3: ["09:00", "21:00"] } as Record<number, [string, string] | null>;
    expect(rules.isOpen(hours, "+01:00", at("08:59"))).toBe(false);
    expect(rules.isOpen(hours, "+01:00", at("09:00"))).toBe(true);
    expect(rules.isOpen(hours, "+01:00", at("21:00"))).toBe(false);
  });
});

describe("delivery server", () => {
  it("refuses orders when closed", async () => {
    await expect(svc.placeOrder({ items: [{ itemId: "jollof-chicken", quantity: 1 }], customer, zone: "ikeja" }, { now: at("03:00") })).rejects.toMatchObject({ code: "CLOSED" });
  });
  it("prices from the menu, enforces the minimum and sold-out items", async () => {
    const r = await svc.placeOrder({ items: [{ itemId: "jollof-chicken", quantity: 2, priceMinor: 1 }], customer, zone: "maryland", paymentMethod: "pay_on_delivery" }, { now: at("12:00") });
    expect(r.order).toMatchObject({ subtotalMinor: 700_000, deliveryMinor: 180_000, totalMinor: 880_000, status: "received" });
    expect(r.devDeliveryCode).toBeUndefined();
    await expect(svc.placeOrder({ items: [{ itemId: "zobo", quantity: 1 }], customer, zone: "ikeja" }, { now: at("12:00") })).rejects.toMatchObject({ code: "BELOW_MINIMUM" });
    await call(base, "/api/kitchen/menu/ofada", { method: "PUT", body: { available: false }, token: owner.token });
    await expect(svc.placeOrder({ items: [{ itemId: "ofada", quantity: 1 }], customer, zone: "ikeja" }, { now: at("12:00") })).rejects.toMatchObject({ code: "SOLD_OUT" });
    expect((await call(base, "/api/kitchen/menu/ofada", { method: "PUT", body: { available: true }, token: rider.token })).status).toBe(403);
  });
  it("online orders are received only after payment", async () => {
    const r = await svc.placeOrder({ items: [{ itemId: "fried-rice-turkey", quantity: 1 }], customer, zone: "ikeja" }, { now: at("12:00") });
    expect(r.order.status).toBe("awaiting_payment");
    expect((await call(base, "/api/kitchen/orders", { token: owner.token })).body.orders.some((o: { id: string }) => o.id === r.order.id)).toBe(false);
    const c = await call(base, "/api/payments/checkout", { body: { purpose: "order", purposeId: r.order.id }, headers: ip() });
    await fetch(`${base}/api/payments/test-checkout/${c.body.reference}`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: "outcome=success", redirect: "manual" });
    await call(base, `/api/payments/${c.body.reference}`);
    const t = await call(base, `/api/orders/track?code=${r.order.code}&phone=08031234567`, { headers: ip() });
    expect(t.body.order.status).toBe("received");
    expect(t.body.order.timeline.map((x: { status: string }) => x.status)).toEqual(["awaiting_payment", "received"]);
  });
  it("kitchen moves orders in order; only the assigned rider can deliver, and only with the customer's code", async () => {
    const r = await svc.placeOrder({ items: [{ itemId: "amala-ewedu", quantity: 2 }], customer, zone: "ikeja", paymentMethod: "pay_on_delivery" }, { now: at("12:00") });
    const code = lastCodeFor(r.order.code);
    const move = (status: string, extra: Record<string, unknown> = {}, token = owner.token) => call(base, `/api/kitchen/orders/${r.order.id}`, { method: "PATCH", body: { status, ...extra }, token });
    expect((await move("ready")).status).toBe(409);
    expect((await move("accepted", {}, rider.token)).status).toBe(403);
    for (const s of ["accepted", "preparing", "ready"]) expect((await move(s)).body.order.status).toBe(s);
    expect((await move("collected")).status).toBe(409); // not a pick-up order
    expect((await move("out_for_delivery", { riderId: owner.id })).status).toBe(400); // not a rider
    expect((await move("out_for_delivery", { riderId: rider.id })).body.order.status).toBe("out_for_delivery");
    expect((await call(base, "/api/rider/deliveries", { token: rider2.token })).body.orders).toEqual([]);
    expect((await call(base, `/api/rider/deliveries/${r.order.id}/delivered`, { body: { code }, token: rider2.token })).status).toBe(404);
    const wrong = code === "0000" ? "1111" : "0000";
    expect((await call(base, `/api/rider/deliveries/${r.order.id}/delivered`, { body: { code: wrong }, token: rider.token })).body.error).toBe("WRONG_CODE");
    expect((await call(base, `/api/rider/deliveries/${r.order.id}/delivered`, { body: { code }, token: rider.token })).body.order.status).toBe("delivered");
    const stored = (await sql.query("SELECT delivery_code_hash FROM orders WHERE id = $1", [r.order.id]))[0].delivery_code_hash;
    expect(stored).not.toContain(code);
  });
  it("limits wrong delivery codes to 5 an hour", async () => {
    const r = await svc.placeOrder({ items: [{ itemId: "eba-okra", quantity: 2 }], customer, zone: "ikeja", paymentMethod: "pay_on_delivery" }, { now: at("12:00") });
    const code = lastCodeFor(r.order.code);
    for (const s of ["accepted", "preparing", "ready"]) await call(base, `/api/kitchen/orders/${r.order.id}`, { method: "PATCH", body: { status: s }, token: owner.token });
    await call(base, `/api/kitchen/orders/${r.order.id}`, { method: "PATCH", body: { status: "out_for_delivery", riderId: rider.id }, token: owner.token });
    const wrong = code === "0000" ? "1111" : "0000";
    for (let i = 0; i < 5; i++) await call(base, `/api/rider/deliveries/${r.order.id}/delivered`, { body: { code: wrong }, token: rider.token });
    expect((await call(base, `/api/rider/deliveries/${r.order.id}/delivered`, { body: { code }, token: rider.token })).body.error).toBe("RATE_LIMITED");
  });
  it("tracking needs code and phone; unpaid online orders expire", async () => {
    const r = await svc.placeOrder({ items: [{ itemId: "pounded-egusi", quantity: 1 }], customer, zone: "pickup" }, { now: at("12:00") });
    expect((await call(base, `/api/orders/track?code=${r.order.code}&phone=08099999999`, { headers: ip() })).status).toBe(404);
    await sql.query("UPDATE orders SET created_at = $2 WHERE id = $1", [r.order.id, new Date(Date.now() - 3600_000).toISOString()]);
    expect(await svc.expireUnpaid(30)).toBeGreaterThanOrEqual(1);
    expect((await call(base, `/api/orders/track?code=${r.order.code}&phone=08031234567`, { headers: ip() })).body.order.status).toBe("cancelled");
  });
});

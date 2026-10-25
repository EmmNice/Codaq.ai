import { createHmac } from "node:crypto";
import type { Server } from "node:http";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { ASSEMBLED, baseUrl, call, fakeFetch, memoryBackend } from "./helpers";

const M = `${ASSEMBLED}_modules/server/`;
const PSK = "sk_test_0123456789abcdef0123456789abcdef";
const FWK = "FLWSECK_TEST-0123456789abcdef0123456789abcdef-X";

process.env.PAYSTACK_SECRET_KEY = PSK;
process.env.FLUTTERWAVE_SECRET_KEY = FWK;
process.env.FLUTTERWAVE_WEBHOOK_HASH = "flw-hash-for-tests";
process.env.PUBLIC_APP_URL = "https://shop.example";

const sql = await import(`${M}lib/sql.js`);
const { createApp, HttpError } = await import(`${M}lib/http.js`);
const { migrate } = await import(`${M}db/migrate.js`);
const routes = await import(`${M}payments/routes.js`);
const service = await import(`${M}payments/service.js`);
const config = await import(`${M}payments/config.js`);

// What the app sells: the server's own prices.
const ORDERS: Record<string, { amountMinor: number; currency: string }> = { ord_1: { amountMinor: 2_050_000, currency: "NGN" }, ord_usd: { amountMinor: 1_999, currency: "USD" }, ord_2: { amountMinor: 50_000, currency: "NGN" } };
const paid: string[] = [];
let fulfilFails = 0;

let server: Server;
let base: string;
let admin = false;

beforeAll(async () => {
  sql.useBackend(await memoryBackend());
  await migrate({ log: () => {} });
  const app = createApp({ log: () => {} });
  routes.registerPaymentRoutes(app, {
    resolveCharge: async (_req: unknown, { purposeId }: { purposeId: string }) => {
      const o = ORDERS[purposeId];
      if (!o) throw new HttpError(404, "NOT_FOUND", "No such order");
      return { ...o, email: "ada@example.com", description: `Order ${purposeId}` };
    },
    requireAdmin: async () => {
      if (!admin) throw new HttpError(403, "FORBIDDEN", "no");
    },
  });
  service.onPaid(async (p: { reference: string }) => {
    if (fulfilFails > 0) {
      fulfilFails--;
      throw new Error("warehouse down");
    }
    paid.push(p.reference);
  });
  server = await app.listen(0, "127.0.0.1");
  base = baseUrl(server);
});
afterAll(() => server?.close());
beforeEach(() => {
  paid.length = 0;
  admin = false;
  process.env.PAYMENTS_MODE = "test";
  process.env.PAYMENTS_PROVIDER = "paystack";
});

/** Fake Paystack: remembers initialized transactions; verify answers with `outcome`. */
function fakePaystack(outcome: (ref: string, amount: number) => { status: string; amount?: number; currency?: string }) {
  const amounts = new Map<string, { amount: number; currency: string }>();
  return fakeFetch((url, init) => {
    if (url.hostname !== "api.paystack.co") return undefined;
    if (url.pathname === "/transaction/initialize") {
      amounts.set(init.json.reference, { amount: init.json.amount, currency: init.json.currency });
      return { body: { status: true, data: { authorization_url: `https://checkout.paystack.com/${init.json.reference}`, reference: init.json.reference } } };
    }
    const m = /^\/transaction\/verify\/(.+)$/.exec(url.pathname);
    if (m) {
      const ref = decodeURIComponent(m[1]!);
      const a = amounts.get(ref)!;
      const o = outcome(ref, a.amount);
      return { body: { status: true, data: { id: 9001, reference: ref, status: o.status, amount: o.amount ?? a.amount, currency: o.currency ?? a.currency, channel: "card", paid_at: new Date().toISOString() } } };
    }
    if (url.pathname === "/refund") return { body: { status: true, data: { id: 77, status: "pending" } } };
    return { status: 404, body: { status: false, message: "not found" } };
  });
}

let fake: ReturnType<typeof fakeFetch> | null = null;
afterEach(() => {
  fake?.restore();
  fake = null;
});

const checkout = (purposeId = "ord_1", extra: Record<string, unknown> = {}) => call(base, "/api/payments/checkout", { body: { purpose: "order", purposeId, ...extra } });
const signPaystack = (body: string) => createHmac("sha512", PSK).update(body).digest("hex");

describe("checkout", () => {
  it("charges the server's amount, ignoring any amount the browser sends", async () => {
    fake = fakePaystack(() => ({ status: "success" }));
    const r = await checkout("ord_1", { amountMinor: 100, amount: 1 });
    expect(r.status).toBe(200);
    expect(r.body.authorizationUrl).toMatch(/^https:\/\/checkout\.paystack\.com\//);
    expect(r.body.reference).toMatch(/^pay_[0-9a-f]{24}$/);
    const init = fake.calls.find((c) => c.url.pathname === "/transaction/initialize")!;
    expect(init.json.amount).toBe(2_050_000);
    expect(init.json.currency).toBe("NGN");
    expect(init.headers.authorization).toBe(`Bearer ${PSK}`);
    expect(JSON.stringify(r.body)).not.toContain(PSK);
  });
  it("refuses unknown purchases and providers", async () => {
    fake = fakePaystack(() => ({ status: "success" }));
    expect((await checkout("ord_nope")).status).toBe(404);
    expect((await call(base, "/api/payments/checkout", { body: { purpose: "order", purposeId: "ord_1", provider: "evilpay" } })).status).toBe(400);
    expect((await call(base, "/api/payments/checkout", { body: { purpose: "DROP TABLE", purposeId: "x" } })).status).toBe(400);
  });
});

describe("verification", () => {
  it("marks a payment successful only after the provider confirms it, and fulfils once", async () => {
    fake = fakePaystack(() => ({ status: "success" }));
    const { body } = await checkout();
    const first = await call(base, `/api/payments/${body.reference}`);
    expect(first.body).toMatchObject({ status: "success", amountMinor: 2_050_000, currency: "NGN" });
    await call(base, `/api/payments/${body.reference}`);
    await call(base, `/api/payments/${body.reference}`);
    expect(paid.filter((r) => r === body.reference)).toHaveLength(1);
  });
  it("does not fulfil when the provider reports a different amount or currency", async () => {
    fake = fakePaystack((_ref, amount) => ({ status: "success", amount: amount - 1 }));
    const { body } = await checkout();
    const r = await call(base, `/api/payments/${body.reference}`);
    expect(r.body.status).toBe("amount_mismatch");
    expect(paid).not.toContain(body.reference);
    fake.restore();
    fake = fakePaystack(() => ({ status: "success", currency: "USD" }));
    const second = await checkout();
    expect((await call(base, `/api/payments/${second.body.reference}`)).body.status).toBe("amount_mismatch");
  });
  it("leaves unpaid and abandoned payments unfulfilled", async () => {
    fake = fakePaystack(() => ({ status: "abandoned" }));
    const { body } = await checkout();
    expect((await call(base, `/api/payments/${body.reference}`)).body.status).toBe("abandoned");
    expect(paid).toHaveLength(0);
  });
  it("retries fulfilment if it failed the first time", async () => {
    fake = fakePaystack(() => ({ status: "success" }));
    fulfilFails = 1;
    const { body } = await checkout();
    await call(base, `/api/payments/${body.reference}`);
    expect(paid).not.toContain(body.reference);
    await call(base, `/api/payments/${body.reference}`);
    expect(paid).toContain(body.reference);
  });
  it("rejects malformed references without a lookup", async () => {
    expect((await call(base, "/api/payments/' OR 1=1 --")).status).toBe(404);
  });
});

describe("webhooks", () => {
  const event = (reference: string, id = 555, amount = 1) => JSON.stringify({ event: "charge.success", data: { id, reference, amount, currency: "NGN", status: "success" } });

  it("refuses a missing or wrong signature", async () => {
    fake = fakePaystack(() => ({ status: "success" }));
    const { body } = await checkout();
    const raw = event(body.reference);
    expect((await call(base, "/api/payments/webhooks/paystack", { raw })).status).toBe(401);
    expect((await call(base, "/api/payments/webhooks/paystack", { raw, headers: { "x-paystack-signature": "deadbeef" } })).status).toBe(401);
    expect((await call(base, "/api/payments/webhooks/paystack", { raw, headers: { "x-paystack-signature": signPaystack(raw + " ") } })).status).toBe(401);
    expect(paid).toHaveLength(0);
  });
  it("processes a signed event once, confirming the amount with the provider's API (not the webhook body)", async () => {
    fake = fakePaystack(() => ({ status: "success" }));
    const { body } = await checkout();
    const raw = event(body.reference, 556, 1); // the webhook claims ₦0.01: ignored
    const headers = { "x-paystack-signature": signPaystack(raw) };
    const r1 = await call(base, "/api/payments/webhooks/paystack", { raw, headers });
    const r2 = await call(base, "/api/payments/webhooks/paystack", { raw, headers });
    expect(r1.status).toBe(200);
    expect(r2.body).toEqual({ duplicate: true });
    expect(paid.filter((x) => x === body.reference)).toHaveLength(1);
    expect(fake.calls.some((c) => c.url.pathname.startsWith("/transaction/verify/"))).toBe(true);
    expect((await service.getPayment(body.reference)).amountMinor).toBe(2_050_000);
  });
  it("concurrent deliveries of the same event fulfil once", async () => {
    fake = fakePaystack(() => ({ status: "success" }));
    const { body } = await checkout();
    const raw = event(body.reference, 557);
    const headers = { "x-paystack-signature": signPaystack(raw) };
    await Promise.all(Array.from({ length: 5 }, () => call(base, "/api/payments/webhooks/paystack", { raw, headers })));
    expect(paid.filter((x) => x === body.reference)).toHaveLength(1);
  });
  it("Flutterwave: verif-hash or HMAC-SHA256 signature, major-unit amounts converted exactly", async () => {
    process.env.PAYMENTS_PROVIDER = "flutterwave";
    let initBody: any;
    fake = fakeFetch((url, init) => {
      if (url.hostname !== "api.flutterwave.com") return undefined;
      if (url.pathname === "/v3/payments") {
        initBody = init.json;
        return { body: { status: "success", data: { link: "https://checkout.flutterwave.com/pay/x" } } };
      }
      if (url.pathname === "/v3/transactions/verify_by_reference") return { body: { status: "success", data: { id: 42, tx_ref: url.searchParams.get("tx_ref"), status: "successful", amount: 19.99, currency: "USD" } } };
      return undefined;
    });
    const { body } = await checkout("ord_usd");
    expect(initBody.amount).toBe("19.99");
    expect(initBody.tx_ref).toBe(body.reference);
    const raw = JSON.stringify({ event: "charge.completed", data: { id: 42, tx_ref: body.reference, status: "successful" } });
    expect((await call(base, "/api/payments/webhooks/flutterwave", { raw, headers: { "verif-hash": "wrong" } })).status).toBe(401);
    const hmac = createHmac("sha256", "flw-hash-for-tests").update(raw).digest("base64");
    expect((await call(base, "/api/payments/webhooks/flutterwave", { raw, headers: { "flutterwave-signature": hmac } })).status).toBe(200);
    expect((await service.getPayment(body.reference)).status).toBe("success");
    const raw2 = JSON.stringify({ event: "charge.completed", data: { id: 43, tx_ref: body.reference } });
    expect((await call(base, "/api/payments/webhooks/flutterwave", { raw: raw2, headers: { "verif-hash": "flw-hash-for-tests" } })).status).toBe(200);
    expect(paid.filter((x) => x === body.reference)).toHaveLength(1);
  });
});

describe("refunds", () => {
  async function paidPayment(purposeId = "ord_2") {
    fake = fakePaystack(() => ({ status: "success" }));
    const { body } = await checkout(purposeId);
    await call(base, `/api/payments/${body.reference}`);
    return body.reference as string;
  }
  const refund = (ref: string, key: string, amountMinor?: number) => call(base, `/api/admin/payments/${ref}/refunds`, { body: amountMinor === undefined ? {} : { amountMinor }, headers: { "idempotency-key": key } });

  it("are admin-only and need an idempotency key", async () => {
    const ref = await paidPayment();
    expect((await refund(ref, "key-00000001")).status).toBe(403);
    admin = true;
    expect((await call(base, `/api/admin/payments/${ref}/refunds`, { body: {} })).status).toBe(400);
  });
  it("partial then full, never more than was paid, and replays are safe", async () => {
    const ref = await paidPayment();
    admin = true;
    const a = await refund(ref, "key-partial-1", 20_000);
    expect(a.body).toMatchObject({ amountMinor: 20_000 });
    expect((await refund(ref, "key-partial-1", 20_000)).body.replayed).toBe(true);
    expect((await refund(ref, "key-too-much", 40_000)).status).toBe(409);
    const b = await refund(ref, "key-rest-0001");
    expect(b.body.amountMinor).toBe(30_000);
    const p = await service.getPayment(ref);
    expect(p).toMatchObject({ status: "refunded", refundedMinor: 50_000 });
    expect(fake!.calls.filter((c) => c.url.pathname === "/refund")).toHaveLength(2);
  });
  it("concurrent refunds can't exceed the payment", async () => {
    const ref = await paidPayment();
    admin = true;
    const results = await Promise.all(Array.from({ length: 4 }, (_, i) => refund(ref, `key-race-000${i}`, 30_000)));
    expect(results.filter((r) => r.status === 200)).toHaveLength(1);
    expect((await service.getPayment(ref)).refundedMinor).toBe(30_000);
  });
  it("a refused refund gives the amount back", async () => {
    const ref = await paidPayment();
    fake!.restore();
    fake = fakeFetch((url) => (url.hostname === "api.paystack.co" ? { status: 400, body: { status: false, message: "Transaction has been fully reversed" } } : undefined));
    admin = true;
    expect((await refund(ref, "key-refused-1", 10_000)).status).toBe(502);
    expect((await service.getPayment(ref)).refundedMinor).toBe(0);
  });
});

describe("test and live modes", () => {
  afterEach(() => {
    process.env.PAYSTACK_SECRET_KEY = PSK;
    delete process.env.PAYSTACK_BASE_URL;
    process.env.PAYMENTS_MODE = "test";
  });
  it("test mode is the default and refuses live keys", () => {
    delete process.env.PAYMENTS_MODE;
    expect(config.paymentsMode()).toBe("test");
    process.env.PAYSTACK_SECRET_KEY = "sk_live_abc";
    expect(() => config.secretKey("paystack")).toThrow(/live key/);
  });
  it("live mode refuses test keys, missing keys, base-URL overrides, the test checkout and http return URLs", () => {
    process.env.PAYMENTS_MODE = "live";
    expect(() => config.secretKey("paystack")).toThrow(/not a live key/);
    delete process.env.PAYSTACK_SECRET_KEY;
    expect(() => config.secretKey("paystack")).toThrow(/not set/);
    process.env.PAYSTACK_BASE_URL = "http://evil.example";
    expect(() => config.baseUrl("paystack")).toThrow(/live mode/);
    process.env.PUBLIC_APP_URL = "http://shop.example";
    expect(() => config.callbackUrl()).toThrow(/https/);
    process.env.PUBLIC_APP_URL = "https://shop.example";
  });
  it("with no key in test mode, a labelled test checkout runs the full flow", async () => {
    delete process.env.PAYSTACK_SECRET_KEY;
    const { body } = await checkout("ord_2");
    expect(body.testCheckout).toBe(true);
    const page = await fetch(body.authorizationUrl.replace(/^http:\/\/localhost:\d+/, base));
    expect(await page.text()).toContain("Test mode: no real money moves.");
    const done = await fetch(`${base}/api/payments/test-checkout/${body.reference}`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: "outcome=success", redirect: "manual" });
    expect(done.status).toBe(303);
    expect(done.headers.get("location")).toContain(`reference=${body.reference}`);
    expect((await call(base, `/api/payments/${body.reference}`)).body.status).toBe("success");
  });
  it("webhooks are never accepted for the test checkout", async () => {
    delete process.env.PAYSTACK_SECRET_KEY;
    const raw = JSON.stringify({ event: "charge.success", data: { id: 1, reference: "pay_x" } });
    expect((await call(base, "/api/payments/webhooks/paystack", { raw, headers: { "x-paystack-signature": "x" } })).status).toBe(401);
  });
});

describe("reconciliation", () => {
  it("re-checks old pending payments", async () => {
    fake = fakePaystack(() => ({ status: "success" }));
    const { body } = await checkout("ord_2");
    await sql.query("UPDATE payments SET created_at = $2 WHERE reference = $1", [body.reference, new Date(Date.now() - 3600_000).toISOString()]);
    expect(await service.reconcilePending()).toBeGreaterThanOrEqual(1);
    expect((await service.getPayment(body.reference)).status).toBe("success");
  });
});

describe("admin list", () => {
  it("filters by status and purpose, admin only", async () => {
    fake = fakePaystack(() => ({ status: "success" }));
    const { body } = await checkout("ord_2");
    await call(base, `/api/payments/${body.reference}`);
    expect((await call(base, "/api/admin/payments")).status).toBe(403);
    admin = true;
    const all = await call(base, "/api/admin/payments?status=success&purpose=order&limit=500");
    expect(all.body.payments.length).toBeGreaterThan(0);
    expect(all.body.payments.every((p: { status: string }) => p.status === "success")).toBe(true);
    expect((await call(base, "/api/admin/payments?status=nope")).body.payments).toEqual([]);
  });
});

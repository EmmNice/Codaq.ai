import { createHmac } from "node:crypto";
import type { Server } from "node:http";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { ASSEMBLED, baseUrl, call, fakeFetch, memoryBackend } from "./helpers";

const M = `${ASSEMBLED}_modules/server/`;
const BSK = "sk_sandbox_0123456789abcdef0123456789abcdef";
const WHSEC = "whsec_test_0123456789abcdef";

process.env.BACHS_SECRET_KEY = BSK;
process.env.BACHS_WEBHOOK_SECRET = WHSEC;
process.env.PUBLIC_APP_URL = "https://shop.example";

const sql = await import(`${M}lib/sql.js`);
const { createApp, HttpError } = await import(`${M}lib/http.js`);
const { migrate } = await import(`${M}db/migrate.js`);
const routes = await import(`${M}payments/routes.js`);
const service = await import(`${M}payments/service.js`);
const config = await import(`${M}payments/config.js`);
const bachsProvider = await import(`${M}payments/providers/bachs.js`);

// What the app sells: the server's own prices.
const ORDERS: Record<string, { amountMinor: number; currency: string }> = {
  ord_1: { amountMinor: 2_050_000, currency: "NGN" },
  ord_usd: { amountMinor: 1_999, currency: "USD" },
  ord_2: { amountMinor: 50_000, currency: "NGN" },
  ord_big: { amountMinor: 75_000, currency: "USD" },
  ord_zar: { amountMinor: 10_000, currency: "ZAR" },
  ord_phone: { amountMinor: 50_000, currency: "NGN" },
};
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
      return purposeId === "ord_phone" ? { ...o, phone: "08031234567", description: "Order by phone" } : { ...o, email: "ada@example.com", name: "Ada", description: `Order ${purposeId}` };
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
});

// Bachs ids are unique across the account, so the fake's are unique across the whole file.
let n = 0;
type Outcome = { checkout?: string; charge?: string; amount?: string; currency?: string; reference?: string };
/** Fake Bachs sandbox API: remembers checkout sessions; reading one answers with `outcome`. */
function fakeBachs(outcome: (ref: string) => Outcome, opts: { refund?: (body: any) => { status?: number; body: unknown } } = {}) {
  const sessions = new Map<string, { reference: string; amount: string; currency: string }>();
  return fakeFetch((url, init) => {
    if (url.hostname !== "sandbox-api.bachs.io") return undefined;
    if (url.pathname === "/v1/checkout-sessions" && init.method === "POST") {
      const b = init.json;
      if (b.pricing.currency === "USD" && Number(b.pricing.amount) > 500) return { status: 400, body: { detail: `USD_CARD cannot accept ${b.pricing.amount} USD. The limit for USD_CARD is 500 USD.`, error_code: "BAD_REQUEST" } };
      const id = `chk_${++n}`;
      sessions.set(id, { reference: b.reference, amount: b.pricing.amount, currency: b.pricing.currency });
      return { status: 201, body: { checkout_id: id, checkout_url: `https://sandbox-checkout.bachs.io/c/${id}`, status: "open", amount: b.pricing.amount, currency: b.pricing.currency, reference: b.reference } };
    }
    const m = /^\/v1\/checkout-sessions\/(chk_\d+)$/.exec(url.pathname);
    if (m) {
      const s = sessions.get(m[1]!)!;
      const o = outcome(s.reference);
      const charge = o.charge ? { payment_id: `ch_${m[1]}`, status: o.charge, amount: o.amount ?? s.amount, currency: o.currency ?? s.currency, payment_method: "NGN_CARD", completed_at: new Date().toISOString() } : null;
      return { body: { checkout_id: m[1], status: o.checkout ?? (charge ? "completed" : "open"), amount: o.amount ?? s.amount, currency: o.currency ?? s.currency, reference: o.reference ?? s.reference, charge } };
    }
    if (url.pathname === "/v1/refunds" && init.method === "POST") return opts.refund ? opts.refund(init.json) : { status: 201, body: { refund_id: `rfnd_${++n}`, charge_id: init.json.charge_id, status: "processing" } };
    return { status: 404, body: { detail: "not found", error_code: "NOT_FOUND" } };
  });
}

let fake: ReturnType<typeof fakeFetch> | null = null;
afterEach(() => {
  fake?.restore();
  fake = null;
});

const checkout = (purposeId = "ord_1", extra: Record<string, unknown> = {}) => call(base, "/api/payments/checkout", { body: { purpose: "order", purposeId, ...extra } });
const sign = (body: string, t = Math.floor(Date.now() / 1000), secret = WHSEC) => `t=${t},v1=${createHmac("sha256", secret).update(`${t}.${body}`).digest("hex")}`;
const succeeded = () => ({ charge: "succeeded" });

describe("checkout", () => {
  it("charges the server's amount (as Bachs's decimal string), ignoring any amount the browser sends", async () => {
    fake = fakeBachs(succeeded);
    const r = await checkout("ord_1", { amountMinor: 100, amount: 1 });
    expect(r.status).toBe(200);
    expect(r.body.authorizationUrl).toMatch(/^https:\/\/sandbox-checkout\.bachs\.io\/c\//);
    expect(r.body.reference).toMatch(/^pay_[0-9a-f]{24}$/);
    const init = fake.calls.find((c) => c.url.pathname === "/v1/checkout-sessions")!;
    expect(init.json.pricing).toEqual({ currency: "NGN", amount: "20500.00" });
    expect(init.json.reference).toBe(r.body.reference);
    expect(init.json.customer).toEqual({ email: "ada@example.com", name: "Ada" });
    expect(init.json.success_url).toBe(`https://shop.example/#/payment/return?reference=${r.body.reference}`);
    expect(init.headers.authorization).toBe(`Bearer ${BSK}`);
    expect(init.headers["idempotency-key"]).toBe(`checkout-${r.body.reference}`);
    expect(JSON.stringify(r.body)).not.toContain(BSK);
  });
  it("a customer without an email: Bachs's page asks for one (no made-up address is sent)", async () => {
    fake = fakeBachs(succeeded);
    expect((await checkout("ord_phone")).status).toBe(200);
    expect(fake.calls.find((c) => c.url.pathname === "/v1/checkout-sessions")!.json.customer).toBeUndefined();
  });
  it("refuses unknown purchases, providers and currencies Bachs can't take", async () => {
    fake = fakeBachs(succeeded);
    expect((await checkout("ord_nope")).status).toBe(404);
    expect((await call(base, "/api/payments/checkout", { body: { purpose: "order", purposeId: "ord_1", provider: "evilpay" } })).status).toBe(400);
    expect((await call(base, "/api/payments/checkout", { body: { purpose: "DROP TABLE", purposeId: "x" } })).status).toBe(400);
    const zar = await checkout("ord_zar");
    expect(zar.status).toBe(400);
    expect(JSON.stringify(zar.body)).toContain("INVALID_CURRENCY");
  });
  it("an amount above Bachs's per-payment limit gets a clear message", async () => {
    fake = fakeBachs(succeeded);
    const r = await checkout("ord_big");
    expect(r.status).toBe(400);
    expect(JSON.stringify(r.body)).toContain("AMOUNT_TOO_LARGE");
  });
});

describe("verification", () => {
  it("marks a payment successful only after Bachs confirms it, and fulfils once", async () => {
    fake = fakeBachs(succeeded);
    const { body } = await checkout();
    const first = await call(base, `/api/payments/${body.reference}`);
    expect(first.body).toMatchObject({ status: "success", amountMinor: 2_050_000, currency: "NGN" });
    await call(base, `/api/payments/${body.reference}`);
    await call(base, `/api/payments/${body.reference}`);
    expect(paid.filter((r) => r === body.reference)).toHaveLength(1);
    expect((await service.getPayment(body.reference)).providerTransactionId).toMatch(/^ch_chk_\d+$/);
  });
  it("still open, or the charge still processing: stays pending", async () => {
    fake = fakeBachs(() => ({}));
    const a = await checkout();
    expect((await call(base, `/api/payments/${a.body.reference}`)).body.status).toBe("pending");
    fake.restore();
    fake = fakeBachs(() => ({ charge: "processing" }));
    const b = await checkout();
    expect((await call(base, `/api/payments/${b.body.reference}`)).body.status).toBe("pending");
    expect(paid).toHaveLength(0);
  });
  it("does not fulfil when Bachs reports a different amount, currency or reference", async () => {
    for (const o of [{ charge: "succeeded", amount: "20499.99" }, { charge: "succeeded", currency: "USD" }, { charge: "succeeded", reference: "pay_someone_else" }]) {
      fake?.restore();
      fake = fakeBachs(() => o);
      const { body } = await checkout();
      expect((await call(base, `/api/payments/${body.reference}`)).body.status).toBe("amount_mismatch");
      expect(paid).not.toContain(body.reference);
    }
  });
  it("expired checkouts and failed charges are not fulfilled", async () => {
    fake = fakeBachs(() => ({ checkout: "expired" }));
    const a = await checkout();
    expect((await call(base, `/api/payments/${a.body.reference}`)).body.status).toBe("abandoned");
    fake.restore();
    fake = fakeBachs(() => ({ charge: "failed", checkout: "open" }));
    const b = await checkout();
    expect((await call(base, `/api/payments/${b.body.reference}`)).body.status).toBe("pending");
    expect(paid).toHaveLength(0);
  });
  it("retries fulfilment if it failed the first time", async () => {
    fake = fakeBachs(succeeded);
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
  const event = (data: Record<string, unknown>, id = `evt_${Math.random().toString(36).slice(2)}`, type = "collection.succeeded") => JSON.stringify({ id, type, created_at: new Date().toISOString(), organization_id: "acct_x", data });
  const hook = (raw: string, headers: Record<string, string> = {}) => call(base, "/api/payments/webhooks/bachs", { raw, headers });

  it("refuses a missing, wrong, tampered, stale or wrong-secret signature", async () => {
    fake = fakeBachs(succeeded);
    const { body } = await checkout();
    const raw = event({ reference: body.reference, checkout_id: "chk_1", amount: "0.01" });
    expect((await hook(raw)).status).toBe(401);
    expect((await hook(raw, { "x-bachs-signature-v2": "t=1,v1=deadbeef" })).status).toBe(401);
    expect((await hook(raw, { "x-bachs-signature-v2": sign(raw + " ") })).status).toBe(401);
    expect((await hook(raw, { "x-bachs-signature-v2": sign(raw, Math.floor(Date.now() / 1000) - 600) })).status).toBe(401);
    expect((await hook(raw, { "x-bachs-signature-v2": sign(raw, undefined, "whsec_other") })).status).toBe(401);
    expect(paid).toHaveLength(0);
  });
  it("processes a signed event once, confirming with Bachs's API (not the webhook body)", async () => {
    fake = fakeBachs(succeeded);
    const { body } = await checkout();
    const raw = event({ reference: body.reference, amount: "0.01" }, "evt_once"); // the webhook claims ₦0.01: ignored
    const headers = { "x-bachs-signature-v2": sign(raw) };
    const r1 = await hook(raw, headers);
    const r2 = await hook(raw, headers);
    expect(r1.status).toBe(200);
    expect(r2.body).toEqual({ duplicate: true });
    expect(paid.filter((x) => x === body.reference)).toHaveLength(1);
    expect(fake.calls.some((c) => c.url.pathname.startsWith("/v1/checkout-sessions/chk_"))).toBe(true);
    expect((await service.getPayment(body.reference)).amountMinor).toBe(2_050_000);
  });
  it("checkout.completed (checkout id only) finds the payment too", async () => {
    fake = fakeBachs(succeeded);
    const { body } = await checkout("ord_2");
    const checkoutId = (await service.getPayment(body.reference)).providerCheckoutId;
    const raw = event({ checkout_id: checkoutId }, "evt_chk", "checkout.completed");
    expect((await hook(raw, { "x-bachs-signature-v2": sign(raw) })).status).toBe(200);
    expect((await service.getPayment(body.reference)).status).toBe("success");
  });
  it("concurrent deliveries of the same event fulfil once", async () => {
    fake = fakeBachs(succeeded);
    const { body } = await checkout();
    const raw = event({ reference: body.reference }, "evt_race");
    const headers = { "x-bachs-signature-v2": sign(raw) };
    await Promise.all(Array.from({ length: 5 }, () => hook(raw, headers)));
    expect(paid.filter((x) => x === body.reference)).toHaveLength(1);
  });
  it("matches the real signing rules (rotated secrets: any v1 may match)", () => {
    const raw = '{"id":"evt_1"}';
    const t = Math.floor(Date.now() / 1000);
    const good = createHmac("sha256", WHSEC).update(`${t}.${raw}`).digest("hex");
    expect(bachsProvider.verifyBachsSignature(raw, { "x-bachs-signature-v2": `t=${t},v1=${"0".repeat(64)},v1=${good}` }, WHSEC)).toBe(true);
    expect(bachsProvider.verifyBachsSignature(raw, { "x-bachs-signature-v2": `t=${t},t=${t},v1=${good}` }, WHSEC)).toBe(false);
    expect(bachsProvider.verifyBachsSignature(raw, { "x-bachs-signature-v2": `t=${t},v1=${good}` }, "")).toBe(false);
  });
});

describe("refunds", () => {
  async function paidPayment(purposeId = "ord_2") {
    fake = fakeBachs(succeeded);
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
  it("a full refund lets Bachs refund what it settled; replays are safe; only one refund per payment", async () => {
    const ref = await paidPayment();
    admin = true;
    const a = await refund(ref, "key-full-0001");
    expect(a.body).toMatchObject({ amountMinor: 50_000, status: "pending" });
    const sent = fake!.calls.filter((c) => c.url.pathname === "/v1/refunds");
    expect(sent).toHaveLength(1);
    expect(sent[0]!.json.amount).toBeUndefined();
    expect(sent[0]!.json.charge_id).toMatch(/^ch_/);
    expect(sent[0]!.headers["idempotency-key"]).toBe("refund-key-full-0001");
    expect((await refund(ref, "key-full-0001")).body.replayed).toBe(true);
    expect((await refund(ref, "key-another-1", 1_000)).status).toBe(409);
    expect(await service.getPayment(ref)).toMatchObject({ status: "refunded", refundedMinor: 50_000 });
  });
  it("a partial refund sends the amount as a decimal; it can't exceed the payment", async () => {
    const ref = await paidPayment();
    admin = true;
    expect((await refund(ref, "key-too-much", 60_000)).status).toBe(409);
    const r = await refund(ref, "key-partial-1", 20_000);
    expect(r.body.amountMinor).toBe(20_000);
    expect(fake!.calls.find((c) => c.url.pathname === "/v1/refunds")!.json.amount).toBe("200.00");
    expect((await service.getPayment(ref)).status).toBe("partially_refunded");
  });
  it("concurrent refunds: only one goes through", async () => {
    const ref = await paidPayment();
    admin = true;
    const results = await Promise.all(Array.from({ length: 4 }, (_, i) => refund(ref, `key-race-000${i}`, 10_000)));
    expect(results.filter((r) => r.status === 200)).toHaveLength(1);
    expect((await service.getPayment(ref)).refundedMinor).toBe(10_000);
  });
  it("a refused refund gives the amount back", async () => {
    const ref = await paidPayment();
    fake!.restore();
    fake = fakeBachs(succeeded, { refund: () => ({ status: 400, body: { detail: "Charge is not refundable", error_code: "NOT_REFUNDABLE" } }) });
    admin = true;
    expect((await refund(ref, "key-refused-1", 10_000)).status).toBe(502);
    expect((await service.getPayment(ref)).refundedMinor).toBe(0);
  });
  it("refund.paid marks it processed; refund.failed gives the amount back so it can be retried", async () => {
    const ref = await paidPayment();
    admin = true;
    await refund(ref, "key-webhook-1", 10_000);
    const rid = (await sql.query("SELECT provider_refund_id FROM refunds WHERE idempotency_key = $1", ["key-webhook-1"]))[0].provider_refund_id;
    const failed = JSON.stringify({ id: "evt_rf_fail", type: "refund.failed", data: { refund_id: rid, charge_id: "ch_x", status: "failed" } });
    expect((await call(base, "/api/payments/webhooks/bachs", { raw: failed, headers: { "x-bachs-signature-v2": sign(failed) } })).status).toBe(200);
    expect(await service.getPayment(ref)).toMatchObject({ status: "success", refundedMinor: 0 });
    expect((await refund(ref, "key-webhook-2", 10_000)).status).toBe(200);
    const rid2 = (await sql.query("SELECT provider_refund_id FROM refunds WHERE idempotency_key = $1", ["key-webhook-2"]))[0].provider_refund_id;
    const ok = JSON.stringify({ id: "evt_rf_ok", type: "refund.paid", data: { refund_id: rid2, charge_id: "ch_x", status: "success", refunded_amount: "100.00" } });
    expect((await call(base, "/api/payments/webhooks/bachs", { raw: ok, headers: { "x-bachs-signature-v2": sign(ok) } })).status).toBe(200);
    expect((await sql.query("SELECT status FROM refunds WHERE provider_refund_id = $1", [rid2]))[0].status).toBe("processed");
  });
});

describe("test and live modes", () => {
  afterEach(() => {
    process.env.BACHS_SECRET_KEY = BSK;
    delete process.env.BACHS_BASE_URL;
    process.env.PAYMENTS_MODE = "test";
  });
  it("test mode is the default and refuses live keys", () => {
    delete process.env.PAYMENTS_MODE;
    expect(config.paymentsMode()).toBe("test");
    process.env.BACHS_SECRET_KEY = "sk_live_abc";
    expect(() => config.secretKey("bachs")).toThrow(/live key/);
  });
  it("the key picks the API: sandbox keys the sandbox, live keys live", () => {
    expect(config.baseUrl("bachs", "sk_sandbox_x")).toBe("https://sandbox-api.bachs.io");
    expect(config.baseUrl("bachs", "sk_live_x")).toBe("https://api.bachs.io");
  });
  it("live mode refuses sandbox keys, missing keys, base-URL overrides, the test checkout and http return URLs", () => {
    process.env.PAYMENTS_MODE = "live";
    expect(() => config.secretKey("bachs")).toThrow(/not a live key/);
    delete process.env.BACHS_SECRET_KEY;
    expect(() => config.secretKey("bachs")).toThrow(/not set/);
    process.env.BACHS_BASE_URL = "http://evil.example";
    expect(() => config.baseUrl("bachs")).toThrow(/live mode/);
    process.env.PUBLIC_APP_URL = "http://shop.example";
    expect(() => config.callbackUrl()).toThrow(/https/);
    process.env.PUBLIC_APP_URL = "https://shop.example";
  });
  it("with no key in test mode, a labelled test checkout runs the full flow", async () => {
    delete process.env.BACHS_SECRET_KEY;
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
    delete process.env.BACHS_SECRET_KEY;
    const raw = JSON.stringify({ id: "evt_x", type: "collection.succeeded", data: { reference: "pay_x" } });
    expect((await call(base, "/api/payments/webhooks/bachs", { raw, headers: { "x-bachs-signature-v2": sign(raw) } })).status).toBe(401);
  });
  it("old provider webhook URLs are gone", async () => {
    expect((await call(base, "/api/payments/webhooks/paystack", { raw: "{}" })).status).toBe(404);
  });
});

describe("reconciliation", () => {
  it("re-checks old pending payments", async () => {
    fake = fakeBachs(succeeded);
    const { body } = await checkout("ord_2");
    await sql.query("UPDATE payments SET created_at = $2 WHERE reference = $1", [body.reference, new Date(Date.now() - 3600_000).toISOString()]);
    expect(await service.reconcilePending()).toBeGreaterThanOrEqual(1);
    expect((await service.getPayment(body.reference)).status).toBe("success");
  });
});

describe("admin list", () => {
  it("filters by status and purpose, admin only", async () => {
    fake = fakeBachs(succeeded);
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

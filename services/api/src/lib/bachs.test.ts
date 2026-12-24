import { createHmac } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Bachs, baseUrlFor, toDecimal, toMinor, verifyBachsWebhook } from "./bachs.js";

process.env.TABLE_NAME = "test";
const { fromCheckout, fromPayment } = await import("./subscriptions.js");

const SECRET = "whsec_test_0123456789";
const body = JSON.stringify({ id: "evt_1", type: "collection.succeeded", created_at: "2026-10-25T00:00:00Z", organization_id: "acct_1", data: { charge_id: "ch_1" } });
const sign = (t: number, b = body, secret = SECRET) => createHmac("sha256", secret).update(`${t}.${b}`).digest("hex");
const now = 1_792_950_000_000;
const t = Math.floor(now / 1000);

describe("verifyBachsWebhook", () => {
  it("accepts a valid V2 signature, also during a secret rotation (any v1 may match)", () => {
    expect(verifyBachsWebhook(body, { "X-Bachs-Signature-V2": `t=${t},v1=${sign(t)}` }, SECRET, 300, now)?.id).toBe("evt_1");
    expect(verifyBachsWebhook(body, { "x-bachs-signature-v2": `t=${t},v1=${sign(t, body, "old")},v1=${sign(t)}` }, SECRET, 300, now)?.type).toBe("collection.succeeded");
  });
  it("accepts the legacy headers when V2 is absent", () => {
    expect(verifyBachsWebhook(body, { "X-Bachs-Timestamp": String(t), "X-Bachs-Signature": sign(t) }, SECRET, 300, now)?.id).toBe("evt_1");
  });
  it("rejects tampering, wrong secrets, replays and malformed headers", () => {
    expect(verifyBachsWebhook(body.replace("ch_1", "ch_2"), { "X-Bachs-Signature-V2": `t=${t},v1=${sign(t)}` }, SECRET, 300, now)).toBeNull();
    expect(verifyBachsWebhook(body, { "X-Bachs-Signature-V2": `t=${t},v1=${sign(t, body, "other")}` }, SECRET, 300, now)).toBeNull();
    expect(verifyBachsWebhook(body, { "X-Bachs-Signature-V2": `t=${t - 301},v1=${sign(t - 301)}` }, SECRET, 300, now)).toBeNull();
    expect(verifyBachsWebhook(body, { "X-Bachs-Signature-V2": `t=${t + 301},v1=${sign(t + 301)}` }, SECRET, 300, now)).toBeNull();
    expect(verifyBachsWebhook(body, { "X-Bachs-Signature-V2": `t=${t},t=${t},v1=${sign(t)}` }, SECRET, 300, now)).toBeNull();
    expect(verifyBachsWebhook(body, { "X-Bachs-Signature-V2": `v1=${sign(t)}` }, SECRET, 300, now)).toBeNull();
    expect(verifyBachsWebhook(body, {}, SECRET, 300, now)).toBeNull();
    expect(verifyBachsWebhook(body, { "X-Bachs-Signature-V2": `t=${t},v1=${sign(t)}` }, "", 300, now)).toBeNull();
    // A malformed V2 header never falls back to the legacy headers.
    expect(verifyBachsWebhook(body, { "X-Bachs-Signature-V2": "garbage", "X-Bachs-Timestamp": String(t), "X-Bachs-Signature": sign(t) }, SECRET, 300, now)).toBeNull();
  });
  it("rejects a signed body that isn't an event", () => {
    const b = "[1,2,3]";
    expect(verifyBachsWebhook(b, { "X-Bachs-Signature-V2": `t=${t},v1=${sign(t, b)}` }, SECRET, 300, now)).toBeNull();
  });
});

describe("money and environment", () => {
  it("converts minor units to Bachs decimal strings and back", () => {
    expect(toDecimal(2000)).toBe("20.00");
    expect(toDecimal(5)).toBe("0.05");
    expect(toMinor("18.600000000000000000")).toBe(1860);
    expect(toMinor(null)).toBe(0);
  });
  it("picks the host from the key and refuses unknown keys", () => {
    expect(baseUrlFor("sk_sandbox_x")).toBe("https://sandbox-api.bachs.io");
    expect(baseUrlFor("sk_live_x")).toBe("https://api.bachs.io");
    expect(() => baseUrlFor("sk_test_unknownprovider")).toThrow();
  });
});

describe("payment normalisation (shapes recorded from the Bachs sandbox)", () => {
  it("a paid checkout carries the charge, metadata and customer", () => {
    const r = fromCheckout({
      checkout_id: "chk_1",
      status: "completed",
      amount: "20.00",
      currency: "USD",
      reference: "cdq-sub-x",
      metadata: { sub: "u1", purpose: "subscribe", plan: "PRO" },
      customer: { id: "cust_1" },
      charge: { payment_id: "ch_1", status: "succeeded", amount: "20.00", currency: "USD", reference: "cdq-sub-x", meta: { sub: "u1", purpose: "subscribe", plan: "PRO" }, fees: { amount: "1.40", currency: "USD" } },
    });
    expect(r).toMatchObject({ status: "success", chargeId: "ch_1", amountMinor: 2000, currency: "USD", customerId: "cust_1", refundBasisMinor: 1860, metadata: { sub: "u1", purpose: "subscribe" } });
  });
  it("maps every Bachs charge state onto Codaq's four outcomes", () => {
    const st = (status: string) => fromPayment({ payment_id: "ch", status, amount: "1.00", currency: "USD" }).status;
    expect(["succeeded", "overpaid"].map(st)).toEqual(["success", "success"]);
    expect(["open", "processing", "created"].map(st)).toEqual(["pending", "pending", "pending"]);
    expect(["failed", "underpaid", "refunded"].map(st)).toEqual(["failed", "failed", "failed"]);
    expect(["expired", "incomplete"].map(st)).toEqual(["abandoned", "abandoned"]);
  });
  it("an unpaid checkout is pending while open and abandoned once closed", () => {
    expect(fromCheckout({ checkout_id: "c", status: "open" }).status).toBe("pending");
    expect(fromCheckout({ checkout_id: "c", status: "expired" }).status).toBe("abandoned");
  });
});

describe("webhook signing secret (shapes recorded from the Bachs sandbox)", () => {
  afterEach(() => vi.unstubAllGlobals());
  const reply = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });

  it("rotate-secret returns only the endpoint, so the new secret is read from GET …/secret", async () => {
    const calls: string[] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      calls.push(`${init.method} ${new URL(url).pathname}`);
      return url.endsWith("/secret") ? reply({ endpoint_id: "whe_1", secret: "whsec_new" }) : reply({ endpoint_id: "whe_1", enabled: true });
    });
    const r = await new Bachs("sk_sandbox_test1234").rotateWebhookSecret("whe_1");
    expect(r).toEqual({ endpoint_id: "whe_1", signing_secret: "whsec_new" });
    expect(calls).toEqual(["POST /v1/webhooks/endpoints/whe_1/rotate-secret", "GET /v1/webhooks/endpoints/whe_1/secret"]);
  });

  it("uses the secret from the create response when Bachs includes it", async () => {
    const calls: string[] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => (calls.push(`${init.method} ${new URL(url).pathname}`), reply({ endpoint_id: "whe_2", signing_secret: "whsec_c" })));
    expect(await new Bachs("sk_sandbox_test1234").createWebhookEndpoint({ name: "n", url: "https://x/billing/webhook", eventTypes: ["checkout.completed"] })).toEqual({ endpoint_id: "whe_2", signing_secret: "whsec_c" });
    expect(calls).toEqual(["POST /v1/webhooks/endpoints"]);
  });
});

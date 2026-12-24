import type { Server } from "node:http";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { ASSEMBLED, baseUrl, call, fakeFetch, memoryBackend } from "./helpers";

const M = `${ASSEMBLED}_modules/server/`;
process.env.NOTIFY_PROVIDER = "console";
process.env.EMAIL_PROVIDER = "console";
process.env.ADMIN_PHONES = "+2348000000000";
process.env.OTP_SECRET = "test-secret-for-otp-hashing-0123456789";

const sql = await import(`${M}lib/sql.js`);
const http = await import(`${M}lib/http.js`);
const { migrate, forDsql, statements } = await import(`${M}db/migrate.js`);
const authRoutes = await import(`${M}auth/routes.js`);
const sessions = await import(`${M}auth/sessions.js`);
const notifyMod = await import(`${M}notify/index.js`);
const { PROVIDERS } = await import(`${M}notify/providers.js`);
const { sendEmail } = await import(`${M}notify/email.js`);
const { render, smsSegments, TEMPLATES } = await import(`${M}notify/templates.js`);

let server: Server;
let base: string;
const outbox = () => PROVIDERS.console.outbox as { to: string; text: string; channel: string }[];
const lastCode = () => /(\d{6})/.exec(outbox().at(-1)!.text)![1]!;
let ipCounter = 1;
const ip = () => ({ "x-forwarded-for": `10.0.0.${ipCounter++}` });

beforeAll(async () => {
  sql.useBackend(await memoryBackend());
  await migrate({ log: () => {} });
  const app = http.createApp({ log: () => {}, origins: ["https://shop.example"] });
  authRoutes.registerAuthRoutes(app);
  app.get("/api/private", sessions.requireUser, async () => ({ secret: "yes" }));
  app.get("/api/admin-only", sessions.requireAdmin, async () => ({ admin: true }));
  app.post("/api/echo", async (req: { body: unknown }) => ({ got: req.body }));
  app.get("/api/boom", async () => {
    throw new Error("database password is hunter2");
  });
  server = await app.listen(0, "127.0.0.1");
  base = baseUrl(server);
});
afterAll(() => server?.close());
beforeEach(() => {
  outbox().length = 0;
  sendEmail.outbox.length = 0;
});

async function signIn(phone: string) {
  const h = ip();
  const r = await call(base, "/api/auth/code", { body: { phone }, headers: h });
  expect(r.status).toBe(200);
  const v = await call(base, "/api/auth/verify", { body: { challengeId: r.body.challengeId, code: lastCode() }, headers: h });
  expect(v.status).toBe(200);
  return v.body as { token: string; user: { id: string; role: string; phone: string } };
}

describe("phone sign-in (OTP)", () => {
  it("texts a 6-digit code and signs in with it, once", async () => {
    const h = ip();
    const r = await call(base, "/api/auth/code", { body: { phone: "0803 123 4567" }, headers: h });
    expect(r.body).toMatchObject({ channel: "sms", expiresInSec: 300, resendInSec: 60 });
    expect(r.body.code).toBeUndefined();
    expect(outbox().at(-1)!.to).toBe("+2348031234567");
    const code = lastCode();
    const v = await call(base, "/api/auth/verify", { body: { challengeId: r.body.challengeId, code }, headers: h });
    expect(v.body.user).toMatchObject({ phone: "+2348031234567", role: "customer" });
    expect(v.body.token.length).toBeGreaterThanOrEqual(40);
    const again = await call(base, "/api/auth/verify", { body: { challengeId: r.body.challengeId, code }, headers: h });
    expect(again.body.error).toBe("CODE_EXPIRED");
  });
  it("stores only hashes of codes and session tokens", async () => {
    const s = await signIn("08051112222");
    const rows = await sql.query("SELECT code_hash FROM otp_challenges");
    for (const r of rows) expect(r.code_hash).toMatch(/^[0-9a-f]{64}$/);
    const tokens = await sql.query("SELECT token_hash FROM sessions");
    expect(tokens.some((t: { token_hash: string }) => t.token_hash === s.token)).toBe(false);
  });
  it("locks a code after 5 wrong attempts, even if guessed in parallel", async () => {
    const h = ip();
    const r = await call(base, "/api/auth/code", { body: { phone: "08061112222" }, headers: h });
    const right = lastCode();
    const wrong = right === "000000" ? "111111" : "000000";
    const tries = await Promise.all(Array.from({ length: 8 }, () => call(base, "/api/auth/verify", { body: { challengeId: r.body.challengeId, code: wrong }, headers: ip() })));
    expect(tries.every((t) => t.status >= 400)).toBe(true);
    const [{ attempts }] = await sql.query("SELECT attempts FROM otp_challenges WHERE id = $1", [r.body.challengeId]);
    expect(Number(attempts)).toBe(5);
    const late = await call(base, "/api/auth/verify", { body: { challengeId: r.body.challengeId, code: right }, headers: ip() });
    expect(late.body.error).toBe("TOO_MANY_ATTEMPTS");
  });
  it("expires codes", async () => {
    const h = ip();
    const r = await call(base, "/api/auth/code", { body: { phone: "08071112222" }, headers: h });
    await sql.query("UPDATE otp_challenges SET expires_at = $2 WHERE id = $1", [r.body.challengeId, new Date(Date.now() - 1000).toISOString()]);
    expect((await call(base, "/api/auth/verify", { body: { challengeId: r.body.challengeId, code: lastCode() }, headers: h })).body.error).toBe("CODE_EXPIRED");
  });
  it("enforces the resend cooldown and the hourly limit per number", async () => {
    const phone = "08081112222";
    expect((await call(base, "/api/auth/code", { body: { phone }, headers: ip() })).status).toBe(200);
    const soon = await call(base, "/api/auth/code", { body: { phone }, headers: ip() });
    expect(soon.status).toBe(429);
    expect(soon.body.error).toBe("RESEND_TOO_SOON");
    expect(soon.body.details.retryAfterSec).toBeGreaterThan(50);
    for (let i = 0; i < 5; i++) {
      await sql.query("UPDATE otp_challenges SET created_at = $1", [new Date(Date.now() - 120_000).toISOString()]);
      await call(base, "/api/auth/code", { body: { phone }, headers: ip() });
    }
    await sql.query("UPDATE otp_challenges SET created_at = $1", [new Date(Date.now() - 120_000).toISOString()]);
    const limited = await call(base, "/api/auth/code", { body: { phone }, headers: ip() });
    expect(limited.body.error).toBe("RATE_LIMITED");
  });
  it("limits requests per IP across many numbers", async () => {
    const h = { "x-forwarded-for": "10.9.9.9" };
    const results = [];
    for (let i = 0; i < 22; i++) results.push(await call(base, "/api/auth/code", { body: { phone: `0809${String(1000000 + i)}` }, headers: h }));
    expect(results.filter((r) => r.status === 429).length).toBeGreaterThanOrEqual(1);
  });
  it("falls back to email when SMS can't be sent", async () => {
    const saved = PROVIDERS.console.send;
    PROVIDERS.console.send = async () => {
      throw new Error("SMS gateway down");
    };
    try {
      const r = await call(base, "/api/auth/code", { body: { phone: "08091119999" }, headers: ip() });
      expect(r.status).toBe(503);
      expect(r.body.details.fallback).toBe("email");
    } finally {
      PROVIDERS.console.send = saved;
    }
    const h = ip();
    const e = await call(base, "/api/auth/code", { body: { email: "Ada@Example.com" }, headers: h });
    expect(e.body.channel).toBe("email");
    const code = /(\d{6})/.exec(sendEmail.outbox.at(-1).text)![1];
    const v = await call(base, "/api/auth/verify", { body: { challengeId: e.body.challengeId, code }, headers: h });
    expect(v.body.user.email).toBe("ada@example.com");
  });
  it("rejects invalid numbers and doesn't reveal whether an account exists", async () => {
    expect((await call(base, "/api/auth/code", { body: { phone: "123" }, headers: ip() })).status).toBe(400);
    const a = await call(base, "/api/auth/code", { body: { phone: "08031234567" }, headers: ip() });
    const b = await call(base, "/api/auth/code", { body: { phone: "08039999999" }, headers: ip() });
    expect(Object.keys(a.body).sort()).toEqual(Object.keys(b.body).sort());
  });
});

describe("sessions and guards", () => {
  it("protects private routes and roles on the server", async () => {
    expect((await call(base, "/api/private")).status).toBe(401);
    expect((await call(base, "/api/private", { token: "x".repeat(43) })).status).toBe(401);
    const customer = await signIn("08021234567");
    expect((await call(base, "/api/private", { token: customer.token })).body).toEqual({ secret: "yes" });
    expect((await call(base, "/api/admin-only", { token: customer.token })).status).toBe(403);
    const owner = await signIn("08000000000");
    expect(owner.user.role).toBe("admin");
    expect((await call(base, "/api/admin-only", { token: owner.token })).status).toBe(200);
  });
  it("logout revokes the token", async () => {
    const s = await signIn("08024444444");
    await call(base, "/api/auth/logout", { method: "POST", token: s.token });
    expect((await call(base, "/api/private", { token: s.token })).status).toBe(401);
  });
});

describe("http layer", () => {
  it("sends security headers and no wildcard CORS", async () => {
    const r = await call(base, "/api/echo", { body: { a: 1 }, headers: { origin: "https://evil.example" } });
    expect(r.headers.get("x-content-type-options")).toBe("nosniff");
    expect(r.headers.get("x-frame-options")).toBe("DENY");
    expect(r.headers.get("content-security-policy")).toContain("default-src 'none'");
    expect(r.headers.get("access-control-allow-origin")).toBeNull();
    const ok = await call(base, "/api/echo", { body: { a: 1 }, headers: { origin: "https://shop.example" } });
    expect(ok.headers.get("access-control-allow-origin")).toBe("https://shop.example");
    expect(http.allowedOrigins("*, https://a.example, not a url")).toEqual(["https://a.example"]);
  });
  it("limits body size, rejects bad JSON, hides internal errors", async () => {
    expect((await call(base, "/api/echo", { raw: "x".repeat(200_000) })).status).toBe(413);
    expect((await call(base, "/api/echo", { raw: "{bad" })).status).toBe(400);
    const boom = await call(base, "/api/boom");
    expect(boom.status).toBe(500);
    expect(JSON.stringify(boom.body)).not.toContain("hunter2");
    expect((await call(base, "/api/nope")).status).toBe(404);
  });
});

describe("migrations", () => {
  it("are idempotent and adapt indexes for Aurora DSQL", async () => {
    await migrate({ log: () => {} });
    expect(forDsql("CREATE INDEX IF NOT EXISTS a ON t (x)")).toBe("CREATE INDEX ASYNC IF NOT EXISTS a ON t (x)");
    expect(forDsql("CREATE UNIQUE INDEX u ON t (x)")).toBe("CREATE UNIQUE INDEX ASYNC u ON t (x)");
    expect(forDsql("CREATE TABLE t (id text)")).toBe("CREATE TABLE t (id text)");
    expect(statements("-- c\nCREATE TABLE a (x int);\nCREATE INDEX b ON a (x);\n")).toHaveLength(2);
  });
});

describe("notifications", () => {
  afterEach(() => {
    process.env.NOTIFY_PROVIDER = "console";
  });
  it("renders every template without leftover placeholders, within 2 SMS segments", () => {
    const data = { app: "Lagos Pantry", code: "123456", minutes: 5, orderCode: "LP-7KX3Q2", total: "₦20,500.00", amount: "₦5,000.00", service: "Braids", when: "Sat 12 Oct, 10:00", code2: "", phone: "0803 123 4567", group: "Ajo Friday", date: "1 Nov", round: 3, student: "Tolu", term: "First term", link: "https://x.example/p", reference: "pay_x", purpose: "Order", trackUrl: "https://x.example/t", reason: "" };
    for (const t of Object.keys(TEMPLATES)) {
      const text = render(t, data);
      expect(text, t).not.toMatch(/\{\{|\}\}/);
      expect(smsSegments(text), t).toBeLessThanOrEqual(2);
    }
    expect(render("order_received", { app: "A\nB", orderCode: "X", total: "₦1" })).not.toContain("\n");
  });
  it("Termii: SMS on the DND route and WhatsApp, key in the body only", async () => {
    process.env.NOTIFY_PROVIDER = "termii";
    process.env.TERMII_API_KEY = "termii-key";
    process.env.TERMII_SENDER_ID = "LagosPantry";
    const f = fakeFetch((url) => (url.hostname === "v3.api.termii.com" ? { body: { message_id: "m1", message: "Successfully Sent" } } : undefined));
    try {
      await notifyMod.notify({ to: "08031234567", template: "order_received", data: { orderCode: "LP-1", total: "₦1" } });
      await notifyMod.notify({ to: "08031234567", template: "order_received", data: { orderCode: "LP-1", total: "₦1" }, channel: "whatsapp" });
      expect(f.calls[0]!.json).toMatchObject({ to: "2348031234567", from: "LagosPantry", channel: "dnd", type: "plain", api_key: "termii-key" });
      expect(f.calls[1]!.json.channel).toBe("whatsapp");
    } finally {
      f.restore();
    }
  });
  it("Twilio and Africa's Talking request formats", async () => {
    process.env.NOTIFY_PROVIDER = "twilio";
    Object.assign(process.env, { TWILIO_ACCOUNT_SID: "AC123", TWILIO_AUTH_TOKEN: "tok", TWILIO_SMS_FROM: "+15550001111", TWILIO_WHATSAPP_FROM: "+15550002222" });
    let f = fakeFetch((url) => (url.hostname === "api.twilio.com" ? { body: { sid: "SM1" } } : undefined));
    try {
      await notifyMod.notify({ to: "+2348031234567", template: "payment_received", data: { amount: "₦1", purpose: "Order", reference: "p" }, channel: "whatsapp" });
      expect(f.calls[0]!.url.pathname).toBe("/2010-04-01/Accounts/AC123/Messages.json");
      expect(new URLSearchParams(f.calls[0]!.body).get("To")).toBe("whatsapp:+2348031234567");
      expect(f.calls[0]!.headers.authorization).toBe(`Basic ${Buffer.from("AC123:tok").toString("base64")}`);
    } finally {
      f.restore();
    }
    process.env.NOTIFY_PROVIDER = "africastalking";
    Object.assign(process.env, { AT_USERNAME: "sandbox", AT_API_KEY: "atkey" });
    f = fakeFetch((url) => (url.hostname === "api.sandbox.africastalking.com" ? { body: { SMSMessageData: { Recipients: [{ status: "Success", messageId: "ATX" }] } } } : undefined));
    try {
      const r = await notifyMod.notify({ to: "0712345678", template: "booking_reminder", data: { service: "Braids", when: "today 2pm", phone: "x" } }).catch((e: Error) => e);
      // Kenyan local number needs DEFAULT_COUNTRY=KE; Nigerian default rejects it.
      expect(r).toBeInstanceOf(Error);
      const ok = await notifyMod.notify({ to: "+254712345678", template: "booking_reminder", data: { service: "Braids", when: "today 2pm", phone: "x" } });
      expect(ok.id).toBe("ATX");
      expect(f.calls[0]!.headers.apikey).toBe("atkey");
    } finally {
      f.restore();
    }
  });
  it("WhatsApp falls back to SMS, retries temporary errors, logs without text or full numbers", async () => {
    process.env.NOTIFY_PROVIDER = "termii";
    let n = 0;
    const f = fakeFetch((url, init) => {
      if (url.hostname !== "v3.api.termii.com") return undefined;
      n++;
      if (init.json.channel === "whatsapp") return { status: 400, body: { message: "WhatsApp not enabled" } };
      if (n === 2) return { status: 503, body: { message: "busy" } };
      return { body: { message_id: "ok" } };
    });
    try {
      const r = await notifyMod.notify({ to: "08031234567", template: "otp_code", data: { code: "654321", minutes: 5 }, channel: "whatsapp" });
      expect(r.channel).toBe("sms");
      const logs = await sql.query("SELECT * FROM messages ORDER BY created_at DESC LIMIT 5");
      expect(JSON.stringify(logs)).not.toContain("654321");
      expect(JSON.stringify(logs)).not.toContain("2348031234567");
      expect(logs.some((l: { to_masked: string }) => l.to_masked === "+234803***4567")).toBe(true);
    } finally {
      f.restore();
    }
  });
  it("the console provider refuses to run in production", async () => {
    const env = process.env.NODE_ENV;
    process.env.NODE_ENV = "production";
    try {
      await expect(PROVIDERS.console.send({ to: "+2348031234567", text: "x", channel: "sms" })).rejects.toThrow(/development/);
    } finally {
      process.env.NODE_ENV = env;
    }
  });
});

import type { Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ASSEMBLED, baseUrl, call } from "./helpers";

const T = `${ASSEMBLED}service-booking/`;
Object.assign(process.env, { NOTIFY_PROVIDER: "console", EMAIL_PROVIDER: "console", ADMIN_PHONES: "+2348000000000", OTP_SECRET: "x".repeat(40), PUBLIC_APP_URL: "https://book.example" });
delete process.env.BACHS_SECRET_KEY;

const { start } = await import(`${T}server/index.js`);
const { PROVIDERS } = await import(`${T}server/notify/providers.js`);
const sql = await import(`${T}server/lib/sql.js`);
const svc = await import(`${T}server/booking/service.js`);
const rules = await import(`${T}shared/booking-rules.js`);
const { OPENING_HOURS } = await import(`${T}src/config.js`);
/** The salon's opening time on a date (Saturdays open earlier than weekdays). */
const opensAt = (date: string): string => OPENING_HOURS[new Date(`${date}T12:00:00Z`).getUTCDay()][0];
const plusMin = (hhmm: string, m: number) => {
  const t = Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3)) + m;
  return `${String(Math.floor(t / 60)).padStart(2, "0")}:${String(t % 60).padStart(2, "0")}`;
};
let server: Server;
let base: string;
let n = 0;
const ip = () => ({ "x-forwarded-for": `10.2.0.${++n}` });

/** The next open weekday's date (Lagos) at least 2 days out. */
function nextOpenDate(min = 2) {
  for (let i = min; i < 14; i++) {
    const d = rules.localDate(Date.now() + i * 86_400_000, "+01:00");
    if (new Date(`${d}T12:00:00Z`).getUTCDay() !== 0) return d;
  }
  throw new Error("no date");
}
const at = (date: string, hhmm: string) => new Date(`${date}T${hhmm}:00+01:00`).toISOString();
const customer = { name: "Chioma Eze", phone: "0803 123 4567" };
const bookIt = (body: Record<string, unknown>) => call(base, "/api/bookings", { body: { customer, ...body }, headers: ip() });

async function payDeposit(id: string) {
  const c = await call(base, "/api/payments/checkout", { body: { purpose: "booking", purposeId: id }, headers: ip() });
  expect(c.status).toBe(200);
  await fetch(`${base}/api/payments/test-checkout/${c.body.reference}`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: "outcome=success", redirect: "manual" });
  return (await call(base, `/api/payments/${c.body.reference}`)).body;
}
async function signIn(phone: string) {
  const h = ip();
  const r = await call(base, "/api/auth/code", { body: { phone }, headers: h });
  const code = /(\d{6})/.exec(PROVIDERS.console.outbox.at(-1).text)![1];
  return (await call(base, "/api/auth/verify", { body: { challengeId: r.body.challengeId, code }, headers: h })).body.token as string;
}

beforeAll(async () => {
  server = await start({ port: 0 });
  base = baseUrl(server);
});
afterAll(() => server?.close());

describe("booking rules", () => {
  it("works in the business's time zone and respects opening hours", () => {
    expect(rules.formatWhen("2026-11-07T09:30:00.000Z", "+01:00")).toBe("Sat 7 Nov, 10:30");
    expect(rules.localDate("2026-11-07T23:30:00.000Z", "+01:00")).toBe("2026-11-08");
    expect(rules.slotKeys("2026-11-07T09:00:00.000Z", 45, 30)).toHaveLength(2);
  });
});

describe("booking server", () => {
  it("lists free times and books with a deposit hold", async () => {
    const date = nextOpenDate();
    const t = await call(base, `/api/booking/availability?serviceId=silk-press&date=${date}`);
    const first = opensAt(date);
    expect(t.body.times[0]).toMatchObject({ time: first, staffIds: ["amaka"] });
    const r = await bookIt({ serviceId: "silk-press", startsAt: at(date, first) });
    expect(r.body.booking).toMatchObject({ status: "awaiting_deposit", depositMinor: 300_000, priceMinor: 1_500_000, staffId: "amaka" });
    const after = await call(base, `/api/booking/availability?serviceId=silk-press&date=${date}`);
    expect(after.body.times.map((x: { time: string }) => x.time)).not.toContain(first);
    expect(after.body.times.map((x: { time: string }) => x.time)).not.toContain(plusMin(first, 60)); // 90 minutes
  });
  it("never double-books a slot, even with simultaneous requests", async () => {
    const date = nextOpenDate(3);
    const results = await Promise.all(Array.from({ length: 5 }, () => bookIt({ serviceId: "haircut-beard", startsAt: at(date, "11:00") })));
    expect(results.filter((r) => r.status === 200)).toHaveLength(1);
    expect(results.filter((r) => r.body.error === "SLOT_TAKEN")).toHaveLength(4);
    // An overlapping longer booking for the same person is refused too.
    expect((await bookIt({ serviceId: "haircut-beard", startsAt: at(date, "10:30") })).body.error).toBe("SLOT_TAKEN");
  });
  it("refuses closed days, outside hours, odd start times, the past and unknown staff", async () => {
    let sunday = "";
    for (let i = 2; i < 10; i++) {
      const d = rules.localDate(Date.now() + i * 86_400_000, "+01:00");
      if (new Date(`${d}T12:00:00Z`).getUTCDay() === 0) sunday = d;
    }
    const date = nextOpenDate(4);
    expect((await bookIt({ serviceId: "silk-press", startsAt: at(sunday, "10:00") })).body.error).toBe("CLOSED");
    expect((await bookIt({ serviceId: "knotless-braids", startsAt: at(date, "16:00") })).body.error).toBe("OUTSIDE_HOURS");
    expect((await bookIt({ serviceId: "silk-press", startsAt: at(date, "09:10") })).body.error).toBe("OUTSIDE_HOURS");
    expect((await bookIt({ serviceId: "silk-press", startsAt: new Date(Date.now() - 3600_000).toISOString() })).body.error).toBe("TOO_SOON");
    expect((await bookIt({ serviceId: "silk-press", staffId: "tunde", startsAt: at(date, "09:00") })).body.error).toBe("UNKNOWN_STAFF");
    expect((await bookIt({ serviceId: "silk-press", startsAt: at(date, "09:00"), customer: { name: "", phone: "1" } })).status).toBe(400);
  });
  it("a paid deposit confirms the booking and texts the customer", async () => {
    const date = nextOpenDate(5);
    const { booking } = (await bookIt({ serviceId: "gel-manicure", startsAt: at(date, "12:00") })).body;
    const sent = PROVIDERS.console.outbox.length;
    expect(await payDeposit(booking.id)).toMatchObject({ status: "success", amountMinor: 160_000 });
    const found = await call(base, `/api/bookings/lookup?code=${booking.code}&phone=08031234567`, { headers: ip() });
    expect(found.body.booking.status).toBe("confirmed");
    expect(PROVIDERS.console.outbox.slice(sent).some((m: { text: string }) => m.text.includes(booking.code))).toBe(true);
  });
  it("unpaid holds expire and free the slot; a late deposit re-claims it if still free", async () => {
    const date = nextOpenDate(6);
    const made = await bookIt({ serviceId: "lash-classic", startsAt: at(date, "14:00") });
    expect(made.body.error, JSON.stringify(made.body)).toBeUndefined();
    const { booking } = made.body;
    const checkout = await call(base, "/api/payments/checkout", { body: { purpose: "booking", purposeId: booking.id }, headers: ip() });
    await sql.query("UPDATE bookings SET hold_expires_at = $2 WHERE id = $1", [booking.id, new Date(Date.now() - 1000).toISOString()]);
    expect(await svc.expireHolds()).toBe(1);
    const times = await call(base, `/api/booking/availability?serviceId=lash-classic&date=${date}`);
    expect(times.body.times.map((x: { time: string }) => x.time)).toContain("14:00");
    // The customer finishes paying after the hold expired.
    await fetch(`${base}/api/payments/test-checkout/${checkout.body.reference}`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: "outcome=success", redirect: "manual" });
    await call(base, `/api/payments/${checkout.body.reference}`);
    expect((await call(base, `/api/bookings/lookup?code=${booking.code}&phone=08031234567`, { headers: ip() })).body.booking.status).toBe("confirmed");
    // Expired holds can't start a new checkout.
    const other = (await bookIt({ serviceId: "lash-classic", startsAt: at(date, "10:00") })).body.booking;
    await sql.query("UPDATE bookings SET hold_expires_at = $2 WHERE id = $1", [other.id, new Date(Date.now() - 1000).toISOString()]);
    expect((await call(base, "/api/payments/checkout", { body: { purpose: "booking", purposeId: other.id }, headers: ip() })).body.error).toBe("NOT_PAYABLE");
  });
  it("customers cancel with code + phone before the cut-off; it frees the slot", async () => {
    const date = nextOpenDate(7);
    const { booking } = (await bookIt({ serviceId: "kids-cut", startsAt: at(date, "15:00") })).body;
    expect((await call(base, "/api/bookings/cancel", { body: { code: booking.code, phone: "08099999999" }, headers: ip() })).status).toBe(404);
    const c = await call(base, "/api/bookings/cancel", { body: { code: booking.code, phone: "08031234567" }, headers: ip() });
    expect(c.body.booking.status).toBe("cancelled");
    expect((await bookIt({ serviceId: "kids-cut", startsAt: at(date, "15:00") })).status).toBe(200);
  });
  it("sends one reminder about a day ahead", async () => {
    const soon = new Date(Date.now() + 20 * 3600_000);
    const id = "rem-1";
    await sql.query(
      "INSERT INTO bookings (id, code, service_id, staff_id, customer_name, customer_phone, starts_at, ends_at, status, price_minor, deposit_minor, currency, created_at, updated_at) VALUES ($1,'BK-REMIND','kids-cut','tunde','A','+2348031234567',$2,$3,'confirmed',1,0,'NGN',$4,$4)",
      [id, soon.toISOString(), new Date(soon.getTime() + 1800_000).toISOString(), new Date().toISOString()],
    );
    const before = PROVIDERS.console.outbox.length;
    await svc.sendReminders();
    await svc.sendReminders();
    expect(PROVIDERS.console.outbox.slice(before).filter((m: { text: string }) => /reminder/.test(m.text))).toHaveLength(1);
  });
  it("staff schedule is for staff only; the owner can add staff by phone", async () => {
    const date = nextOpenDate();
    expect((await call(base, `/api/staff/schedule?date=${date}`)).status).toBe(401);
    const someone = await signIn("08025556666");
    expect((await call(base, `/api/staff/schedule?date=${date}`, { token: someone })).status).toBe(403);
    const owner = await signIn("08000000000");
    expect((await call(base, "/api/admin/staff", { method: "PUT", body: { phone: "08025556666", role: "admin" }, token: owner })).status).toBe(400);
    expect((await call(base, "/api/admin/staff", { method: "PUT", body: { phone: "08025556666", role: "staff", name: "Amaka" }, token: someone })).status).toBe(403);
    expect((await call(base, "/api/admin/staff", { method: "PUT", body: { phone: "08025556666", role: "staff", name: "Amaka" }, token: owner })).body.user.role).toBe("staff");
    const day = await call(base, `/api/staff/schedule?date=${date}`, { token: someone });
    expect(day.status).toBe(200);
    expect(day.body.bookings.length).toBeGreaterThan(0);
    const b = day.body.bookings.find((x: { status: string }) => x.status === "awaiting_deposit");
    expect((await call(base, `/api/staff/bookings/${b.id}`, { method: "PATCH", body: { status: "completed" }, token: someone })).status).toBe(409);
  });
});

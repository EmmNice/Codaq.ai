// Booking logic: availability, holds, deposits, confirmations, reminders and cancellations.
import { randomUUID } from "node:crypto";
import { BOOK_AHEAD_DAYS, BUSINESS, CANCEL_HOURS, CURRENCY, DEPOSIT_PERCENT, HOLD_MINUTES, OPENING_HOURS, SLOT_MINUTES, TZ_OFFSET } from "../../src/config.js";
import { SERVICES, STAFF } from "../../src/data/services.js";
import { formatMoney } from "../../shared/money.js";
import { availableTimes, BookingError, bookingCode, checkRequest, formatWhen, slotKeys } from "../../shared/booking-rules.js";
import { cleanText, formatPhone, normalizeEmail, normalizePhone } from "../../shared/validation.js";
import { HttpError } from "../lib/http.js";
import { nowIso, query, toInt, tx } from "../lib/sql.js";
import { notifyQuietly } from "../notify/index.js";

export const SETTINGS = { tz: TZ_OFFSET, openingHours: OPENING_HOURS, slotMinutes: SLOT_MINUTES, bookAheadDays: BOOK_AHEAD_DAYS, depositPercent: DEPOSIT_PERCENT };
const serviceById = (id) => SERVICES.find((s) => s.id === id);
const staffName = (id) => STAFF.find((s) => s.id === id)?.name ?? id;

const asHttp = (e) => (e instanceof BookingError ? new HttpError(409, e.code, e.message) : e);

const toBooking = (r) => ({
  id: r.id,
  code: r.code,
  serviceId: r.service_id,
  serviceName: serviceById(r.service_id)?.name ?? r.service_id,
  staffId: r.staff_id,
  staffName: staffName(r.staff_id),
  customer: { name: r.customer_name, phone: r.customer_phone, email: r.customer_email },
  note: r.note,
  startsAt: new Date(r.starts_at).toISOString(),
  endsAt: new Date(r.ends_at).toISOString(),
  status: r.status,
  priceMinor: toInt(r.price_minor),
  depositMinor: toInt(r.deposit_minor),
  currency: r.currency,
  holdExpiresAt: r.hold_expires_at ? new Date(r.hold_expires_at).toISOString() : null,
  needsRefund: Boolean(r.needs_refund),
});

/** What the booking page needs (no private data). */
export function catalog() {
  return { services: SERVICES, staff: STAFF, settings: { ...SETTINGS, cancelHours: CANCEL_HOURS, holdMinutes: HOLD_MINUTES, currency: CURRENCY }, business: BUSINESS };
}

async function busySlots(date) {
  // Slots from a day before to a day after cover any time-zone edge.
  const from = new Date(new Date(`${date}T00:00:00Z`).getTime() - 86_400_000).toISOString();
  const to = new Date(new Date(`${date}T00:00:00Z`).getTime() + 2 * 86_400_000).toISOString();
  const rows = await query("SELECT staff_id, slot_at FROM booking_slots WHERE slot_at >= $1 AND slot_at < $2", [from, to]);
  return new Set(rows.map((r) => `${r.staff_id}|${new Date(r.slot_at).toISOString()}`));
}

export async function availability({ serviceId, date, staffId }) {
  const service = serviceById(serviceId);
  if (!service) throw new HttpError(400, "UNKNOWN_SERVICE", "Choose a service.");
  if (typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new HttpError(400, "INVALID_DATE", "Choose a date.");
  return availableTimes({ date, service, staffId: staffId || undefined, busy: await busySlots(date), settings: SETTINGS });
}

/** Claims every slot for one staff member in one transaction, or nothing. */
async function claim(staffId, keys, bookingId, insertBooking) {
  try {
    return await tx(async (q) => {
      for (const k of keys) {
        const ok = await q("INSERT INTO booking_slots (staff_id, slot_at, booking_id) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING RETURNING slot_at", [staffId, k, bookingId]);
        if (!ok.length) throw new BookingError("SLOT_TAKEN", "Someone just booked that time. Please pick another.");
      }
      return insertBooking ? insertBooking(q) : true;
    });
  } catch (e) {
    if (e instanceof BookingError) return null;
    throw e;
  }
}

export async function createBooking(body, user) {
  const service = serviceById(body?.serviceId);
  const name = cleanText(body?.customer?.name, 80);
  const phone = normalizePhone(body?.customer?.phone);
  const email = body?.customer?.email ? normalizeEmail(body.customer.email) : null;
  const problems = {};
  if (!name) problems.name = "Enter your name.";
  if (!phone) problems.phone = "Enter a valid phone number.";
  if (body?.customer?.email && !email) problems.email = "Enter a valid email or leave it empty.";
  if (Object.keys(problems).length) throw new HttpError(400, "VALIDATION_FAILED", "Some details need attention.", problems);
  let checked;
  try {
    checked = checkRequest({ service, staffId: body.staffId || undefined, startsAt: body.startsAt, settings: SETTINGS });
  } catch (e) {
    throw asHttp(e);
  }
  const startsAt = new Date(body.startsAt).toISOString();
  const keys = slotKeys(startsAt, service.durationMin, SLOT_MINUTES);
  const id = randomUUID();
  const now = nowIso();
  const needsDeposit = checked.depositMinor > 0;
  for (const staffId of body.staffId ? [body.staffId] : service.staff) {
    const row = await claim(staffId, keys, id, async (q) =>
      (
        await q(
          `INSERT INTO bookings (id, code, service_id, staff_id, user_id, customer_name, customer_phone, customer_email, note, starts_at, ends_at, status, price_minor, deposit_minor, currency, hold_expires_at, created_at, updated_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$17) RETURNING *`,
          [id, bookingCode(), service.id, staffId, user?.id ?? null, name, phone, email, cleanText(body.note, 300) || null, startsAt, checked.endsAt, needsDeposit ? "awaiting_deposit" : "confirmed", service.priceMinor, checked.depositMinor, CURRENCY, needsDeposit ? new Date(Date.now() + HOLD_MINUTES * 60_000).toISOString() : null, now],
        )
      )[0],
    );
    if (row) {
      const booking = toBooking(row);
      if (!needsDeposit) await sendConfirmation(booking);
      return booking;
    }
  }
  throw new HttpError(409, "SLOT_TAKEN", "Someone just booked that time. Please pick another.");
}

async function sendConfirmation(b) {
  await notifyQuietly({ to: b.customer.phone, template: "booking_confirmed", data: { service: b.serviceName, when: formatWhen(b.startsAt, TZ_OFFSET), staffPart: ` with ${b.staffName}`, code: b.code }, channel: "whatsapp" });
}

/** Deposit to pay: only while the booking is held. */
export async function chargeForBooking(id) {
  const r = (await query("SELECT * FROM bookings WHERE id = $1", [id]))[0];
  if (!r || r.status !== "awaiting_deposit" || new Date(r.hold_expires_at).getTime() < Date.now()) throw new HttpError(409, "NOT_PAYABLE", "This booking can't be paid now (it may have expired). Please book again.");
  const b = toBooking(r);
  return { amountMinor: b.depositMinor, currency: b.currency, description: `Deposit for ${b.serviceName}, ${formatWhen(b.startsAt, TZ_OFFSET)}`, phone: b.customer.phone, email: b.customer.email, name: b.customer.name };
}

/** A verified deposit confirms the booking. A deposit that arrives after the hold expired re-claims the slot if it's still free, or is flagged for a refund. */
export async function onDepositPaid(payment) {
  if (payment.purpose !== "booking") return;
  const r = (await query("SELECT * FROM bookings WHERE id = $1", [payment.purposeId]))[0];
  if (!r) return;
  if (r.status === "awaiting_deposit") {
    const rows = await query("UPDATE bookings SET status = 'confirmed', hold_expires_at = NULL, updated_at = $2 WHERE id = $1 AND status = 'awaiting_deposit' RETURNING *", [r.id, nowIso()]);
    if (rows.length) await sendConfirmation(toBooking(rows[0]));
    return;
  }
  if (r.status === "cancelled" && r.cancel_reason === "hold_expired") {
    const b = toBooking(r);
    const keys = slotKeys(b.startsAt, serviceById(b.serviceId).durationMin, SLOT_MINUTES);
    if (await claim(b.staffId, keys, b.id)) {
      const rows = await query("UPDATE bookings SET status = 'confirmed', cancel_reason = NULL, updated_at = $2 WHERE id = $1 RETURNING *", [b.id, nowIso()]);
      await sendConfirmation(toBooking(rows[0]));
    } else {
      await query("UPDATE bookings SET needs_refund = true, updated_at = $2 WHERE id = $1", [b.id, nowIso()]);
    }
  }
}

export async function lookup(code, phone) {
  const p = normalizePhone(phone);
  if (!p || typeof code !== "string") return null;
  const r = (await query("SELECT * FROM bookings WHERE code = $1 AND customer_phone = $2", [code.trim().toUpperCase(), p]))[0];
  return r ? toBooking(r) : null;
}

async function release(q, bookingId) {
  await q("DELETE FROM booking_slots WHERE booking_id = $1", [bookingId]);
}

/** Customer cancellation (code + phone), allowed until CANCEL_HOURS before the start. */
export async function cancelByCustomer(code, phone) {
  const b = await lookup(code, phone);
  if (!b) throw new HttpError(404, "NOT_FOUND", "We couldn't find that booking.");
  if (!["confirmed", "awaiting_deposit"].includes(b.status)) throw new HttpError(409, "NOT_CANCELLABLE", "This booking can't be cancelled.");
  if (new Date(b.startsAt).getTime() - Date.now() < CANCEL_HOURS * 3600_000) throw new HttpError(409, "TOO_LATE", `Bookings can be cancelled up to ${CANCEL_HOURS} hours before. Please call us on ${formatPhone(BUSINESS.phone)}.`);
  return setStatus(b.id, "cancelled", "customer");
}

const STAFF_MOVES = { confirmed: ["completed", "no_show", "cancelled"], awaiting_deposit: ["cancelled"] };

export async function setStatus(id, to, reason) {
  const b = await tx(async (q) => {
    const r = (await q("SELECT * FROM bookings WHERE id = $1", [id]))[0];
    if (!r) throw new HttpError(404, "NOT_FOUND", "Booking not found.");
    if (!(STAFF_MOVES[r.status] ?? []).includes(to)) throw new HttpError(409, "INVALID_STATUS", `A ${r.status.replace(/_/g, " ")} booking can't become ${to.replace(/_/g, " ")}.`);
    const rows = await q("UPDATE bookings SET status = $2, cancel_reason = $3, updated_at = $4 WHERE id = $1 AND status = $5 RETURNING *", [id, to, to === "cancelled" ? reason ?? "staff" : null, nowIso(), r.status]);
    if (!rows.length) throw new HttpError(409, "CHANGED", "The booking changed meanwhile. Refresh and try again.");
    if (to === "cancelled") await release(q, id);
    return toBooking(rows[0]);
  });
  if (to === "cancelled") await notifyQuietly({ to: b.customer.phone, template: "booking_cancelled", data: { code: b.code, when: formatWhen(b.startsAt, TZ_OFFSET) } });
  return b;
}

export async function schedule(date) {
  if (typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new HttpError(400, "INVALID_DATE", "Choose a date.");
  const from = new Date(`${date}T00:00:00${TZ_OFFSET}`).toISOString();
  const to = new Date(new Date(from).getTime() + 86_400_000).toISOString();
  return (await query("SELECT * FROM bookings WHERE starts_at >= $1 AND starts_at < $2 AND status <> 'cancelled' ORDER BY starts_at", [from, to])).map(toBooking);
}

/** Releases slots of unpaid holds (run every few minutes). */
export async function expireHolds() {
  const rows = await query("SELECT id FROM bookings WHERE status = 'awaiting_deposit' AND hold_expires_at < $1 LIMIT 100", [nowIso()]);
  for (const { id } of rows) {
    await tx(async (q) => {
      const done = await q("UPDATE bookings SET status = 'cancelled', cancel_reason = 'hold_expired', updated_at = $2 WHERE id = $1 AND status = 'awaiting_deposit' RETURNING id", [id, nowIso()]);
      if (done.length) await release(q, id);
    });
  }
  return rows.length;
}

/** Sends one reminder per booking, about 24 hours ahead (run every 15 minutes). */
export async function sendReminders() {
  const soon = new Date(Date.now() + 24 * 3600_000).toISOString();
  const rows = await query("SELECT * FROM bookings WHERE status = 'confirmed' AND reminded_at IS NULL AND starts_at > $1 AND starts_at < $2 LIMIT 100", [nowIso(), soon]);
  for (const r of rows) {
    const claimed = await query("UPDATE bookings SET reminded_at = $2 WHERE id = $1 AND reminded_at IS NULL RETURNING id", [r.id, nowIso()]);
    if (!claimed.length) continue;
    const b = toBooking(r);
    await notifyQuietly({ to: b.customer.phone, template: "booking_reminder", data: { service: b.serviceName, when: formatWhen(b.startsAt, TZ_OFFSET), phone: formatPhone(BUSINESS.phone) } });
  }
  return rows.length;
}

export const depositText = (b) => formatMoney(b.depositMinor, b.currency);

// Demo backend for previews: the booking endpoints on sample data, with the same rules as the server.
import { BOOK_AHEAD_DAYS, CANCEL_HOURS, CURRENCY, DEPOSIT_PERCENT, HOLD_MINUTES, OPENING_HOURS, SLOT_MINUTES, TZ_OFFSET } from "../config.js";
import { SERVICES, STAFF } from "../data/services.js";
import { availableTimes, BookingError, bookingCode, checkRequest, slotKeys } from "../../shared/booking-rules.js";
import { normalizePhone } from "../../shared/validation.js";
import { registerAuthDemo } from "../lib/auth-demo.js";
import { demoError, demoRoute, demoTable } from "../lib/demo.js";
import { registerPaymentDemo } from "../lib/payments-demo.js";

const SETTINGS = { tz: TZ_OFFSET, openingHours: OPENING_HOURS, slotMinutes: SLOT_MINUTES, bookAheadDays: BOOK_AHEAD_DAYS, depositPercent: DEPOSIT_PERCENT };

export function registerDemo() {
  const bookings = demoTable("bookings", []);
  const auth = registerAuthDemo({ adminPhones: ["+2348000000000"], staffRoles: ["staff"] });
  const staffOnly = (token) => {
    const u = auth.userFor(token);
    if (!u) throw demoError(401, "SIGN_IN_REQUIRED", "Please sign in.");
    if (!["staff", "admin"].includes(u.role)) throw demoError(403, "FORBIDDEN", "You don't have access to this.");
  };
  const busy = () => new Set(bookings.find((b) => ["confirmed", "awaiting_deposit"].includes(b.status)).flatMap((b) => slotKeys(b.startsAt, SERVICES.find((s) => s.id === b.serviceId).durationMin, SLOT_MINUTES).map((k) => `${b.staffId}|${k}`)));
  const view = (b) => ({ ...b, serviceName: SERVICES.find((s) => s.id === b.serviceId)?.name, staffName: STAFF.find((s) => s.id === b.staffId)?.name });

  demoRoute("GET", "/api/booking/catalog", () => ({ services: SERVICES, staff: STAFF, settings: { ...SETTINGS, cancelHours: CANCEL_HOURS, holdMinutes: HOLD_MINUTES, currency: CURRENCY } }));
  demoRoute("GET", "/api/booking/availability", ({ query }) => {
    const service = SERVICES.find((s) => s.id === query.serviceId);
    if (!service) throw demoError(400, "UNKNOWN_SERVICE", "Choose a service.");
    return { times: availableTimes({ date: query.date, service, staffId: query.staffId || undefined, busy: busy(), settings: SETTINGS }) };
  });
  demoRoute("POST", "/api/bookings", ({ body }) => {
    const service = SERVICES.find((s) => s.id === body.serviceId);
    const phone = normalizePhone(body?.customer?.phone);
    if (!body?.customer?.name || !phone) throw demoError(400, "VALIDATION_FAILED", "Some details need attention.");
    let checked;
    try {
      checked = checkRequest({ service, staffId: body.staffId, startsAt: body.startsAt, settings: SETTINGS });
    } catch (e) {
      if (e instanceof BookingError) throw demoError(409, e.code, e.message);
      throw e;
    }
    const taken = busy();
    const keys = slotKeys(body.startsAt, service.durationMin, SLOT_MINUTES);
    const staffId = (body.staffId ? [body.staffId] : service.staff).find((s) => keys.every((k) => !taken.has(`${s}|${k}`)));
    if (!staffId) throw demoError(409, "SLOT_TAKEN", "Someone just booked that time. Please pick another.");
    const deposit = checked.depositMinor > 0;
    const b = bookings.insert({ id: crypto.randomUUID(), code: bookingCode(), serviceId: service.id, staffId, customer: { name: body.customer.name, phone }, note: body.note || null, startsAt: new Date(body.startsAt).toISOString(), endsAt: checked.endsAt, status: deposit ? "awaiting_deposit" : "confirmed", priceMinor: service.priceMinor, depositMinor: checked.depositMinor, currency: CURRENCY });
    return { booking: view(b) };
  });
  demoRoute("GET", "/api/bookings/lookup", ({ query }) => {
    const b = bookings.find((x) => x.code === String(query.code ?? "").trim().toUpperCase() && x.customer.phone === normalizePhone(query.phone))[0];
    if (!b) throw demoError(404, "NOT_FOUND", "We couldn't find a booking with that code and phone number.");
    return { booking: view(b) };
  });
  demoRoute("POST", "/api/bookings/cancel", ({ body }) => {
    const b = bookings.find((x) => x.code === String(body.code ?? "").trim().toUpperCase() && x.customer.phone === normalizePhone(body.phone))[0];
    if (!b) throw demoError(404, "NOT_FOUND", "We couldn't find that booking.");
    if (new Date(b.startsAt).getTime() - Date.now() < CANCEL_HOURS * 3600_000) throw demoError(409, "TOO_LATE", `Bookings can be cancelled up to ${CANCEL_HOURS} hours before.`);
    return { booking: view(bookings.update(b.id, { status: "cancelled" })) };
  });
  demoRoute("GET", "/api/staff/schedule", ({ token, query }) => {
    staffOnly(token);
    const from = new Date(`${query.date}T00:00:00${TZ_OFFSET}`).getTime();
    return { bookings: bookings.find((b) => b.status !== "cancelled" && new Date(b.startsAt).getTime() >= from && new Date(b.startsAt).getTime() < from + 86_400_000).sort((a, b) => a.startsAt.localeCompare(b.startsAt)).map(view) };
  });
  demoRoute("PATCH", "/api/staff/bookings/:id", ({ token, params, body }) => {
    staffOnly(token);
    const b = bookings.get(params.id);
    if (!b || b.status !== "confirmed") throw demoError(409, "INVALID_STATUS", "That status change isn't allowed.");
    return { booking: view(bookings.update(b.id, { status: body.status })) };
  });
  registerPaymentDemo({
    resolveCharge: ({ purposeId }) => {
      const b = bookings.get(purposeId);
      if (!b || b.status !== "awaiting_deposit") throw demoError(409, "NOT_PAYABLE", "This booking can't be paid now.");
      return { amountMinor: b.depositMinor, currency: b.currency, description: `Deposit: ${view(b).serviceName}` };
    },
    onPaid: (p) => bookings.update(p.purposeId, { status: "confirmed" }),
  });
}

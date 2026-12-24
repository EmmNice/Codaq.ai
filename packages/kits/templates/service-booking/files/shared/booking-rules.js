// Booking rules shared by the server (which enforces them) and the demo backend.
// Times are stored as UTC ISO strings; the business works in its own fixed offset (TZ_OFFSET).
import { percent } from "./money.js";

export class BookingError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

const pad = (n) => String(n).padStart(2, "0");
const offsetMinutes = (tz) => {
  const m = /^([+-])(\d{2}):(\d{2})$/.exec(tz);
  if (!m) throw new Error(`Bad TZ_OFFSET ${tz}`);
  return (m[1] === "-" ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3]));
};

/** "2026-11-02" in the business's time zone for a moment. */
export function localDate(when, tz) {
  const d = new Date(new Date(when).getTime() + offsetMinutes(tz) * 60_000);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}

/** UTC Date for a local date and "HH:MM". */
export function toUtc(date, hhmm, tz) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^\d{2}:\d{2}$/.test(hhmm)) throw new BookingError("INVALID_TIME", "Choose a valid date and time.");
  return new Date(`${date}T${hhmm}:00${tz}`);
}

/** "Sat 7 Nov, 10:30" in the business's time zone. */
export function formatWhen(iso, tz) {
  const d = new Date(new Date(iso).getTime() + offsetMinutes(tz) * 60_000);
  const day = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][d.getUTCDay()];
  const month = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][d.getUTCMonth()];
  return `${day} ${d.getUTCDate()} ${month}, ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
}

export const localTime = (iso, tz) => formatWhen(iso, tz).split(", ")[1];

const weekday = (date) => new Date(`${date}T12:00:00Z`).getUTCDay();

/** Slot keys ("2026-11-02T09:00:00.000Z") a booking occupies, one per SLOT_MINUTES. */
export function slotKeys(startsAt, durationMin, slotMinutes) {
  const start = new Date(startsAt).getTime();
  const n = Math.ceil(durationMin / slotMinutes);
  return Array.from({ length: n }, (_, i) => new Date(start + i * slotMinutes * 60_000).toISOString());
}

/**
 * Free start times for a service on a date. `busy` is a Set of `${staffId}|${slotKey}` already taken.
 * Returns [{ time: "09:00", startsAt, staffIds: [...] }].
 */
export function availableTimes({ date, service, staffId, busy, settings, now = Date.now() }) {
  const hours = settings.openingHours[weekday(date)];
  if (!hours) return [];
  const staff = staffId ? service.staff.filter((s) => s === staffId) : service.staff;
  const open = toUtc(date, hours[0], settings.tz).getTime();
  const close = toUtc(date, hours[1], settings.tz).getTime();
  const out = [];
  for (let t = open; t + service.durationMin * 60_000 <= close; t += settings.slotMinutes * 60_000) {
    if (t < now + 30 * 60_000) continue; // at least 30 minutes' notice
    const startsAt = new Date(t).toISOString();
    const keys = slotKeys(startsAt, service.durationMin, settings.slotMinutes);
    const free = staff.filter((s) => keys.every((k) => !busy.has(`${s}|${k}`)));
    if (free.length) out.push({ time: localTime(startsAt, settings.tz), startsAt, staffIds: free });
  }
  return out;
}

/** Checks a requested booking is bookable and works out the deposit. */
export function checkRequest({ service, staffId, startsAt, settings, now = Date.now() }) {
  if (!service) throw new BookingError("UNKNOWN_SERVICE", "Choose a service.");
  if (staffId && !service.staff.includes(staffId)) throw new BookingError("UNKNOWN_STAFF", "That person doesn't do this service.");
  const start = new Date(startsAt);
  if (Number.isNaN(start.getTime())) throw new BookingError("INVALID_TIME", "Choose a valid time.");
  if (start.getTime() < now + 30 * 60_000) throw new BookingError("TOO_SOON", "Please book at least 30 minutes ahead.");
  if (start.getTime() > now + settings.bookAheadDays * 86_400_000) throw new BookingError("TOO_FAR", `You can book up to ${settings.bookAheadDays} days ahead.`);
  const date = localDate(start, settings.tz);
  const hours = settings.openingHours[weekday(date)];
  if (!hours) throw new BookingError("CLOSED", "We're closed that day.");
  const open = toUtc(date, hours[0], settings.tz).getTime();
  const close = toUtc(date, hours[1], settings.tz).getTime();
  const end = start.getTime() + service.durationMin * 60_000;
  if (start.getTime() < open || end > close || (start.getTime() - open) % (settings.slotMinutes * 60_000) !== 0) throw new BookingError("OUTSIDE_HOURS", "That time is outside our opening hours.");
  return { endsAt: new Date(end).toISOString(), depositMinor: settings.depositPercent > 0 ? percent(service.priceMinor, settings.depositPercent) : 0 };
}

export const STATUS_LABEL = {
  awaiting_deposit: "Awaiting deposit",
  confirmed: "Confirmed",
  completed: "Completed",
  no_show: "No-show",
  cancelled: "Cancelled",
};

const ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
export const bookingCode = () => `BK-${Array.from(crypto.getRandomValues(new Uint8Array(6)), (b) => ALPHABET[b % ALPHABET.length]).join("")}`;

// Booking API. Public: catalogue, availability, book, look up, cancel. Staff/admin: day schedule and status.
import { currentUser, requireRole } from "../auth/sessions.js";
import { HttpError } from "../lib/http.js";
import { hit } from "../lib/rate-limit.js";
import { availability, cancelByCustomer, catalog, createBooking, lookup, schedule, setStatus } from "./service.js";

const requireStaff = requireRole("staff", "admin");

export function registerBookingRoutes(app) {
  app.get("/api/booking/catalog", async () => catalog());
  app.get("/api/booking/availability", async (req) => ({ times: await availability(req.query) }));

  app.post("/api/bookings", async (req) => {
    await hit(`book:${req.ip}`, { limit: 15, windowSec: 600 });
    return { booking: await createBooking(req.body, await currentUser(req)) };
  });
  app.get("/api/bookings/lookup", async (req) => {
    await hit(`lookup:${req.ip}`, { limit: 30, windowSec: 600 });
    const booking = await lookup(req.query.code, req.query.phone);
    if (!booking) throw new HttpError(404, "NOT_FOUND", "We couldn't find a booking with that code and phone number.");
    return { booking };
  });
  app.post("/api/bookings/cancel", async (req) => {
    await hit(`cancel:${req.ip}`, { limit: 10, windowSec: 600 });
    return { booking: await cancelByCustomer(req.body?.code, req.body?.phone) };
  });

  app.get("/api/staff/schedule", requireStaff, async (req) => ({ bookings: await schedule(req.query.date) }));
  app.patch("/api/staff/bookings/:id", requireStaff, async (req) => {
    const to = String(req.body?.status ?? "");
    if (!["completed", "no_show", "cancelled"].includes(to)) throw new HttpError(400, "INVALID_STATUS", "Unknown status.");
    return { booking: await setStatus(req.params.id, to, "staff") };
  });
}

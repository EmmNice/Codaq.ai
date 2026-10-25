// Glow Studio server: bookings, deposits, staff schedule, reminders.
// Run: cd server && npm install && npm start   (PORT 8080). See README.md for going live.
import { registerAuthRoutes } from "./auth/routes.js";
import { currentUser, requireAdmin } from "./auth/sessions.js";
import { registerBookingRoutes } from "./booking/routes.js";
import { chargeForBooking, expireHolds, onDepositPaid, sendReminders } from "./booking/service.js";
import { migrate } from "./db/migrate.js";
import { createApp, HttpError } from "./lib/http.js";
import { sweepRateLimits } from "./lib/rate-limit.js";
import { registerPaymentRoutes } from "./payments/routes.js";
import { onPaid, reconcilePending } from "./payments/service.js";

export async function start({ port } = {}) {
  await migrate({ log: () => {} });
  const app = createApp();
  app.get("/api/health", async () => ({ ok: true }));
  registerAuthRoutes(app, { staffRoles: ["staff"] });
  registerBookingRoutes(app);
  registerPaymentRoutes(app, {
    currentUser,
    requireAdmin,
    resolveCharge: async (_req, { purpose, purposeId }) => {
      if (purpose !== "booking") throw new HttpError(400, "INVALID_PURPOSE", "Unknown purchase.");
      return chargeForBooking(purposeId);
    },
  });
  onPaid(onDepositPaid);

  const timer = setInterval(() => {
    void reconcilePending({ olderThanMin: 2 }).catch(() => {});
    void expireHolds().catch(() => {});
    void sendReminders().catch(() => {});
    void sweepRateLimits().catch(() => {});
  }, 5 * 60_000);
  timer.unref();
  return app.listen(port ?? Number(process.env.PORT ?? 8080));
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const server = await start();
  console.log(`Server listening on ${server.address().port}`);
}

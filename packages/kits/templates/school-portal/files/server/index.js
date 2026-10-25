// Bright Future Academy portal server: results, fees and announcements.
// Run: cd server && npm install && npm start   (PORT 8080). See README.md.
import { registerAuthRoutes } from "./auth/routes.js";
import { currentUser, requireAdmin } from "./auth/sessions.js";
import { migrate } from "./db/migrate.js";
import { createApp, HttpError } from "./lib/http.js";
import { sweepRateLimits } from "./lib/rate-limit.js";
import { registerPaymentRoutes } from "./payments/routes.js";
import { onPaid, reconcilePending } from "./payments/service.js";
import { registerSchoolRoutes } from "./school/routes.js";
import { chargeForInvoice, onFeesPaid, seedSchool } from "./school/service.js";

export async function start({ port } = {}) {
  await migrate({ log: () => {} });
  await seedSchool();
  const app = createApp();
  app.get("/api/health", async () => ({ ok: true }));
  registerAuthRoutes(app);
  registerSchoolRoutes(app);
  registerPaymentRoutes(app, {
    currentUser,
    requireAdmin,
    resolveCharge: async (_req, { purpose, purposeId, user }) => {
      if (purpose !== "fees") throw new HttpError(400, "INVALID_PURPOSE", "Unknown purchase.");
      return chargeForInvoice(purposeId, user);
    },
  });
  onPaid(onFeesPaid);
  const timer = setInterval(() => {
    void reconcilePending().catch(() => {});
    void sweepRateLimits().catch(() => {});
  }, 10 * 60_000);
  timer.unref();
  return app.listen(port ?? Number(process.env.PORT ?? 8080));
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const server = await start();
  console.log(`Server listening on ${server.address().port}`);
}

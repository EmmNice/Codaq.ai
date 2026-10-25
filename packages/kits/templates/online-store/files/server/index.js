// Lagos Pantry server: store API, phone sign-in, payments and WhatsApp/SMS updates.
// Run: cd server && npm install && npm start   (PORT 8080). See README.md for going live.
import { registerAuthRoutes } from "./auth/routes.js";
import { currentUser, requireAdmin } from "./auth/sessions.js";
import { migrate } from "./db/migrate.js";
import { createApp } from "./lib/http.js";
import { sweepRateLimits } from "./lib/rate-limit.js";
import { registerPaymentRoutes } from "./payments/routes.js";
import { onPaid, reconcilePending } from "./payments/service.js";
import { registerStoreRoutes } from "./store/routes.js";
import { chargeForOrder, expireUnpaidOrders, markOrderPaid, seedProducts } from "./store/service.js";
import { HttpError } from "./lib/http.js";

export async function start({ port } = {}) {
  await migrate({ log: () => {} });
  await seedProducts();

  const app = createApp();
  app.get("/api/health", async () => ({ ok: true }));
  registerAuthRoutes(app);
  registerStoreRoutes(app);
  registerPaymentRoutes(app, {
    currentUser,
    requireAdmin,
    // The amount always comes from the order in the database.
    resolveCharge: async (_req, { purpose, purposeId }) => {
      if (purpose !== "order") throw new HttpError(400, "INVALID_PURPOSE", "Unknown purchase.");
      return chargeForOrder(purposeId);
    },
  });
  onPaid(markOrderPaid);

  // Housekeeping: confirm late payments, release stock of abandoned orders, clear old limits.
  const timer = setInterval(() => {
    void reconcilePending().catch(() => {});
    void expireUnpaidOrders(60).catch(() => {});
    void sweepRateLimits().catch(() => {});
  }, 5 * 60_000);
  timer.unref();

  return app.listen(port ?? Number(process.env.PORT ?? 8080));
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const server = await start();
  console.log(`Server listening on ${server.address().port}`);
}

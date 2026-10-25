// Iya Basira's Kitchen server: menu, orders, kitchen board, riders and updates.
// Run: cd server && npm install && npm start   (PORT 8080). See README.md.
import { registerAuthRoutes } from "./auth/routes.js";
import { currentUser, requireAdmin } from "./auth/sessions.js";
import { registerDeliveryRoutes } from "./delivery/routes.js";
import { chargeForOrder, expireUnpaid, onOrderPaid } from "./delivery/service.js";
import { migrate } from "./db/migrate.js";
import { createApp, HttpError } from "./lib/http.js";
import { sweepRateLimits } from "./lib/rate-limit.js";
import { registerPaymentRoutes } from "./payments/routes.js";
import { onPaid, reconcilePending } from "./payments/service.js";

export async function start({ port } = {}) {
  await migrate({ log: () => {} });
  const app = createApp();
  app.get("/api/health", async () => ({ ok: true }));
  registerAuthRoutes(app, { staffRoles: ["kitchen", "rider"] });
  registerDeliveryRoutes(app);
  registerPaymentRoutes(app, {
    currentUser,
    requireAdmin,
    resolveCharge: async (_req, { purpose, purposeId }) => {
      if (purpose !== "order") throw new HttpError(400, "INVALID_PURPOSE", "Unknown purchase.");
      return chargeForOrder(purposeId);
    },
  });
  onPaid(onOrderPaid);
  const timer = setInterval(() => {
    void reconcilePending({ olderThanMin: 3 }).catch(() => {});
    void expireUnpaid(30).catch(() => {});
    void sweepRateLimits().catch(() => {});
  }, 3 * 60_000);
  timer.unref();
  return app.listen(port ?? Number(process.env.PORT ?? 8080));
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const server = await start();
  console.log(`Server listening on ${server.address().port}`);
}

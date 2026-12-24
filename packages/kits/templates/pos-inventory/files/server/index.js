// Mama T Provisions POS server: sales, stock, cashiers and daily reports.
// Run: cd server && npm install && npm start   (PORT 8080). See README.md.
import { registerAuthRoutes } from "./auth/routes.js";
import { migrate } from "./db/migrate.js";
import { createApp } from "./lib/http.js";
import { sweepRateLimits } from "./lib/rate-limit.js";
import { registerPosRoutes } from "./pos/routes.js";
import { seedProducts } from "./pos/service.js";

export async function start({ port } = {}) {
  await migrate({ log: () => {} });
  await seedProducts();
  const app = createApp();
  app.get("/api/health", async () => ({ ok: true }));
  registerAuthRoutes(app, { staffRoles: ["cashier"] });
  registerPosRoutes(app);
  const timer = setInterval(() => void sweepRateLimits().catch(() => {}), 30 * 60_000);
  timer.unref();
  return app.listen(port ?? Number(process.env.PORT ?? 8080));
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const server = await start();
  console.log(`Server listening on ${server.address().port}`);
}

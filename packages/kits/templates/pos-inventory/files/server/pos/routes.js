// POS API. Everything needs sign-in: cashiers sell; the owner (admin) manages products, stock and reports.
import { currentUser, requireAdmin, requireRole } from "../auth/sessions.js";
import { HttpError } from "../lib/http.js";
import { hit } from "../lib/rate-limit.js";
import { adjustStock, dailyReport, listProducts, movements, recordSale, upsertProduct } from "./service.js";

const requireCashier = requireRole("cashier", "admin");

export function registerPosRoutes(app) {
  app.get("/api/pos/products", requireCashier, async (req) => {
    const user = await currentUser(req);
    return { products: await listProducts({ includeCost: user.role === "admin" }) };
  });
  app.post("/api/pos/sales", requireCashier, async (req) => {
    const user = await currentUser(req);
    await hit(`sale:${user.id}`, { limit: 600, windowSec: 3600 });
    return recordSale(req.body, user);
  });
  app.get("/api/pos/report", requireCashier, async (req) => {
    const user = await currentUser(req);
    return { report: await dailyReport(req.query.date, { includeProfit: user.role === "admin" }) };
  });

  app.get("/api/admin/products", requireAdmin, async () => ({ products: await listProducts({ includeInactive: true, includeCost: true }) }));
  app.put("/api/admin/products", requireAdmin, async (req) => ({ product: await upsertProduct(req.body) }));
  app.post("/api/admin/products/:id/stock", requireAdmin, async (req) => ({ product: await adjustStock(req.params.id, req.body ?? {}, await currentUser(req)) }));
  app.get("/api/admin/products/:id/movements", requireAdmin, async (req) => {
    if (!/^[\w-]{1,60}$/.test(req.params.id)) throw new HttpError(404, "NOT_FOUND", "Not found.");
    return { movements: await movements(req.params.id) };
  });
}

// Store API routes. Public: products, place order, track. Admin (phone sign-in, ADMIN_PHONES): orders, products.
import { currentUser, requireAdmin } from "../auth/sessions.js";
import { HttpError } from "../lib/http.js";
import { hit } from "../lib/rate-limit.js";
import { createOrder, getOrder, listOrders, listProducts, moveOrder, trackOrder, updateProduct } from "./service.js";

export function registerStoreRoutes(app) {
  app.get("/api/products", async () => ({ products: await listProducts() }));

  app.post("/api/orders", async (req) => {
    await hit(`order:${req.ip}`, { limit: 20, windowSec: 600 });
    return { order: await createOrder(req.body, await currentUser(req)) };
  });

  // Customers check an order with its code AND their phone number (no account needed).
  app.get("/api/orders/track", async (req) => {
    await hit(`track:${req.ip}`, { limit: 30, windowSec: 600 });
    const order = await trackOrder(req.query.code, req.query.phone);
    if (!order) throw new HttpError(404, "NOT_FOUND", "We couldn't find an order with that code and phone number.");
    return { order };
  });

  app.get("/api/admin/orders", requireAdmin, async (req) => ({ orders: await listOrders({ status: req.query.status }) }));
  app.get("/api/admin/orders/:id", requireAdmin, async (req) => {
    const order = await getOrder(req.params.id);
    if (!order) throw new HttpError(404, "NOT_FOUND", "Order not found.");
    return { order };
  });
  app.patch("/api/admin/orders/:id", requireAdmin, async (req) => {
    const to = String(req.body?.status ?? "");
    if (!["preparing", "out_for_delivery", "delivered", "cancelled"].includes(to)) throw new HttpError(400, "INVALID_STATUS", "Unknown status.");
    return { order: await moveOrder(req.params.id, to) };
  });
  app.get("/api/admin/products", requireAdmin, async () => ({ products: await listProducts({ includeInactive: true }) }));
  app.patch("/api/admin/products/:id", requireAdmin, async (req) => ({ product: await updateProduct(req.params.id, req.body ?? {}) }));
}

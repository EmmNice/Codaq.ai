// Ordering API. Public: menu, order, track. Kitchen (role kitchen/admin): board, statuses, sold-out.
// Riders (role rider): their deliveries, confirm with the customer's code.
import { currentUser, requireRole } from "../auth/sessions.js";
import { HttpError } from "../lib/http.js";
import { hit } from "../lib/rate-limit.js";
import { board, confirmDelivery, kitchenMove, menu, myDeliveries, placeOrder, riders, setAvailability, track } from "./service.js";

const kitchen = requireRole("kitchen", "admin");
const rider = requireRole("rider");

export function registerDeliveryRoutes(app) {
  app.get("/api/menu", async () => menu());
  app.post("/api/orders", async (req) => {
    await hit(`order:${req.ip}`, { limit: 15, windowSec: 600 });
    return placeOrder(req.body);
  });
  app.get("/api/orders/track", async (req) => {
    await hit(`track:${req.ip}`, { limit: 60, windowSec: 600 });
    const order = await track(req.query.code, req.query.phone);
    if (!order) throw new HttpError(404, "NOT_FOUND", "We couldn't find an order with that code and phone number.");
    return { order };
  });

  app.get("/api/kitchen/orders", kitchen, async () => ({ orders: await board(), riders: await riders() }));
  app.patch("/api/kitchen/orders/:id", kitchen, async (req) => ({ order: await kitchenMove(req.params.id, req.body, await currentUser(req)) }));
  app.put("/api/kitchen/menu/:itemId", kitchen, async (req) => setAvailability(req.params.itemId, req.body?.available));

  app.get("/api/rider/deliveries", rider, async (req) => ({ orders: await myDeliveries(await currentUser(req)) }));
  app.post("/api/rider/deliveries/:id/delivered", rider, async (req) => ({ order: await confirmDelivery(req.params.id, String(req.body?.code ?? ""), await currentUser(req)) }));
}

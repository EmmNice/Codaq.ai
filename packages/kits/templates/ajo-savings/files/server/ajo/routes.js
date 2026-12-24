// Savings-group API. Everything needs sign-in; group data only for its members.
import { currentUser, requireUser } from "../auth/sessions.js";
import { hit } from "../lib/rate-limit.js";
import { createGroup, groupDetail, joinGroup, myGroups, recordContribution, recordPayout, saveBankAccount, startGroup } from "./service.js";

export function registerAjoRoutes(app) {
  app.get("/api/groups", requireUser, async (req) => ({ groups: await myGroups(await currentUser(req)) }));
  app.post("/api/groups", requireUser, async (req) => {
    const user = await currentUser(req);
    await hit(`group:create:${user.id}`, { limit: 10, windowSec: 86_400 });
    return createGroup(req.body, user);
  });
  app.post("/api/groups/join", requireUser, async (req) => {
    const user = await currentUser(req);
    await hit(`group:join:${user.id}`, { limit: 20, windowSec: 3600 }); // slows down guessing invite codes
    return joinGroup(req.body, user);
  });
  app.get("/api/groups/:id", requireUser, async (req) => groupDetail(req.params.id, await currentUser(req)));
  app.put("/api/groups/:id/bank-account", requireUser, async (req) => saveBankAccount(req.params.id, req.body, await currentUser(req)));
  app.post("/api/groups/:id/start", requireUser, async (req) => startGroup(req.params.id, req.body, await currentUser(req)));
  app.post("/api/groups/:id/contributions", requireUser, async (req) => recordContribution(req.params.id, req.body, await currentUser(req)));
  app.post("/api/groups/:id/payouts", requireUser, async (req) => recordPayout(req.params.id, req.body, await currentUser(req)));
}

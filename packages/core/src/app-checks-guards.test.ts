import { describe, expect, it } from "vitest";
import { codaqChecks as appChecks } from "./app-checks.js";

const ROUTES = `import { requireAdmin, requireRole } from "../auth/sessions.js";
const requireReception = requireRole("reception", "admin");
const requireDoctor = requireRole("doctor", "admin");
export function routes(app) {
  app.patch("/api/reception/bookings/:id/status", requireReception, async (req, res) => { res.json({}) });
  app.patch("/api/doctor/bookings/:id/note", requireDoctor, async (req, res) => { res.json({}) });
  app.get("/api/admin/doctors-list", requireReception, async (_req, res) => { res.json([]) });
  app.patch("/api/staff/bookings/:id", async (req, res) => { res.json({}) });
}`;

describe("route guards", () => {
  it("recognises guards defined in the file under any name", () => {
    const f = appChecks({ "server/booking/routes.js": ROUTES }).filter((x) => x.category === "auth");
    expect(f.map((x) => x.title)).toEqual(["PATCH /api/staff/bookings/:id works without signing in"]);
  });
  it("tells the agent to keep a customer booking endpoint public but rate-limited", () => {
    const f = appChecks({ "server/routes.js": 'app.post("/api/bookings/lookup", async (req, res) => { res.json(await find(req.body)) });' }).find((x) => x.category === "auth");
    expect(f?.fix).toMatch(/keep it public but rate-limit it/);
  });
});

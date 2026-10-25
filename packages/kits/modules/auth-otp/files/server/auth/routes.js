// Sign-in routes. Wire them in server/index.js: registerAuthRoutes(app, { staffRoles: ["cashier"] }).
// staffRoles: roles the admin may give to people by phone number (e.g. teacher, cashier, rider).
// Codaq module: auth-otp.
import { cleanText, normalizePhone } from "../../shared/validation.js";
import { bearerToken, HttpError } from "../lib/http.js";
import { hit } from "../lib/rate-limit.js";
import { query } from "../lib/sql.js";
import { requestCode, verifyCode } from "./otp.js";
import { createSession, currentUser, findOrCreateUser, listStaff, requireAdmin, requireUser, revokeSession, setStaffRole } from "./sessions.js";

export function registerAuthRoutes(app, { staffRoles = [] } = {}) {
  app.post("/api/auth/code", async (req) => {
    const { phone, email, channel } = req.body ?? {};
    if (!phone && !email) throw new HttpError(400, "INVALID_DESTINATION", "Enter your phone number or email.");
    return requestCode({ phone: typeof phone === "string" ? phone : undefined, email: typeof email === "string" ? email : undefined, channel, ip: req.ip });
  });

  app.post("/api/auth/verify", async (req) => {
    await hit(`otp:verify:${req.ip}`, { limit: 30, windowSec: 600 });
    const who = await verifyCode({ challengeId: req.body?.challengeId, code: String(req.body?.code ?? "") });
    const user = await findOrCreateUser(who);
    const session = await createSession(user.id);
    return { token: session.token, expiresAt: session.expiresAt, user };
  });

  app.get("/api/auth/me", requireUser, async (req) => ({ user: await currentUser(req) }));

  app.patch("/api/auth/me", requireUser, async (req) => {
    const user = await currentUser(req);
    const name = cleanText(req.body?.name, 80);
    if (!name) throw new HttpError(400, "VALIDATION_FAILED", "Enter your name.");
    await query("UPDATE users SET name = $2 WHERE id = $1", [user.id, name]);
    return { user: { ...user, name } };
  });

  app.post("/api/auth/logout", async (req) => {
    await revokeSession(bearerToken(req));
    return { ok: true };
  });

  if (staffRoles.length) {
    app.get("/api/admin/staff", requireAdmin, async () => ({ staff: await listStaff(staffRoles) }));
    // Admins add staff by phone; they can only give the listed roles (never admin) or remove them.
    app.put("/api/admin/staff", requireAdmin, async (req) => {
      const phone = normalizePhone(req.body?.phone);
      const role = String(req.body?.role ?? "");
      if (!phone) throw new HttpError(400, "VALIDATION_FAILED", "Enter a valid phone number.", { phone: "Enter a valid phone number." });
      if (![...staffRoles, "customer"].includes(role)) throw new HttpError(400, "VALIDATION_FAILED", "Unknown role.", { role: "Unknown role." });
      return { user: await setStaffRole(phone, role, cleanText(req.body?.name, 80) || null) };
    });
  }
}

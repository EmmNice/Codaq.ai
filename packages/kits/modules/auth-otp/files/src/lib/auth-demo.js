// Demo sign-in (no server): any valid number or email, code 123456. Codaq module: auth-otp.
import { normalizeEmail, normalizePhone } from "../../shared/validation.js";
import { demoError, demoId, demoRoute, demoTable } from "./demo.js";

export const DEMO_CODE = "123456";

/**
 * `adminPhones`: demo numbers that sign in as admin (e.g. the owner).
 * `staff`: demo numbers with a staff role, e.g. { "+2348011111111": "teacher" }.
 * `staffRoles`: roles the admin may give in the demo (mirrors registerAuthRoutes on the server).
 * `seedUsers`: demo accounts that exist from the start ({ id, phone, name, role }), so sample data can belong to them.
 */
export function registerAuthDemo({ adminPhones = ["+2348000000000"], staff = {}, staffRoles = [], seedUsers = [] } = {}) {
  const users = demoTable("users", seedUsers.map((u) => ({ email: null, role: "customer", name: null, ...u })));
  const challenges = new Map();
  const sessions = demoTable("sessions", []);

  demoRoute("POST", "/api/auth/code", ({ body }) => {
    const destination = body.phone ? normalizePhone(body.phone) : normalizeEmail(body.email);
    if (!destination) throw demoError(400, "INVALID_DESTINATION", body.phone ? "Enter a valid mobile number, e.g. 0803 123 4567." : "Enter a valid email address.");
    const id = crypto.randomUUID();
    challenges.set(id, { destination, attempts: 0, channel: body.phone ? "sms" : "email" });
    return { challengeId: id, channel: body.phone ? "sms" : "email", expiresInSec: 300, resendInSec: 60, demoCode: DEMO_CODE };
  });

  demoRoute("POST", "/api/auth/verify", ({ body }) => {
    const c = challenges.get(body.challengeId);
    if (!c) throw demoError(400, "CODE_EXPIRED", "This code has expired. Ask for a new code.");
    if (++c.attempts > 5) throw demoError(429, "TOO_MANY_ATTEMPTS", "Too many wrong codes. Ask for a new code.");
    if (String(body.code).trim() !== DEMO_CODE) throw demoError(400, "WRONG_CODE", `That code isn't right. ${5 - c.attempts} attempts left.`);
    challenges.delete(body.challengeId);
    const isPhone = c.destination.startsWith("+");
    let user = users.find((u) => (isPhone ? u.phone : u.email) === c.destination)[0];
    if (!user) user = users.insert({ id: demoId("usr"), phone: isPhone ? c.destination : null, email: isPhone ? null : c.destination, name: null, role: adminPhones.includes(c.destination) ? "admin" : staff[c.destination] ?? "customer" });
    const token = demoId("tok") + demoId("x") + demoId("y");
    sessions.insert({ id: token, userId: user.id });
    return { token, expiresAt: new Date(Date.now() + 30 * 86_400_000).toISOString(), user };
  });

  demoRoute("GET", "/api/auth/me", ({ token }) => {
    const s = token && sessions.get(token);
    if (!s) throw demoError(401, "SIGN_IN_REQUIRED", "Please sign in.");
    return { user: users.get(s.userId) };
  });

  demoRoute("POST", "/api/auth/logout", ({ token }) => {
    if (token) sessions.remove(token);
    return { ok: true };
  });

  const requireAdminDemo = (token) => {
    const s = token && sessions.get(token);
    const u = s && users.get(s.userId);
    if (!u) throw demoError(401, "SIGN_IN_REQUIRED", "Please sign in.");
    if (u.role !== "admin") throw demoError(403, "FORBIDDEN", "You don't have access to this.");
  };
  if (staffRoles.length) {
    demoRoute("GET", "/api/admin/staff", ({ token }) => {
      requireAdminDemo(token);
      return { staff: users.find((u) => staffRoles.includes(u.role)) };
    });
    demoRoute("PUT", "/api/admin/staff", ({ token, body }) => {
      requireAdminDemo(token);
      const phone = normalizePhone(body.phone);
      if (!phone) throw demoError(400, "VALIDATION_FAILED", "Enter a valid phone number.", { phone: "Enter a valid phone number." });
      if (![...staffRoles, "customer"].includes(body.role)) throw demoError(400, "VALIDATION_FAILED", "Unknown role.");
      const existing = users.find((u) => u.phone === phone)[0];
      if (existing?.role === "admin") throw demoError(409, "IS_ADMIN", "This person is an admin.");
      const user = existing ? users.update(existing.id, { role: body.role, name: body.name || existing.name }) : users.insert({ id: demoId("usr"), phone, email: null, name: body.name || null, role: body.role });
      return { user };
    });
  }

  return {
    /** The demo user for a token (for other demo routes that need sign-in). */
    userFor(token) {
      const s = token && sessions.get(token);
      return s ? users.get(s.userId) : null;
    },
  };
}

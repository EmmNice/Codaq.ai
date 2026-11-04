// Users and sessions. Session tokens are random 256-bit values; only their SHA-256 is stored.
// Codaq module: auth-otp.
import { randomUUID } from "node:crypto";
import { normalizePhone } from "../../shared/validation.js";
import { randomToken, sha256 } from "../lib/crypto.js";
import { bearerToken, HttpError } from "../lib/http.js";
import { nowIso, query } from "../lib/sql.js";

const SESSION_DAYS = Number(process.env.SESSION_DAYS ?? 30);

/** Numbers / emails that become admins when they sign in (comma-separated env values). */
function adminRole({ phone, email }) {
  const phones = (process.env.ADMIN_PHONES ?? "").split(",").map((p) => normalizePhone(p.trim())).filter(Boolean);
  const emails = (process.env.ADMIN_EMAILS ?? "").split(",").map((e) => e.trim().toLowerCase()).filter(Boolean);
  return (phone && phones.includes(phone)) || (email && emails.includes(email)) ? "admin" : null;
}

const toUser = (r) => r && { id: r.id, phone: r.phone, email: r.email, name: r.name, role: r.role };

// Fixed statements per sign-in method (no SQL is ever built from input).
const SQL = {
  phone: {
    find: "SELECT * FROM users WHERE phone = $1",
    insert: "INSERT INTO users (id, phone, role, created_at, last_login_at) VALUES ($1, $2, $3, $4, $4) ON CONFLICT (phone) DO NOTHING RETURNING *",
  },
  email: {
    find: "SELECT * FROM users WHERE email = $1",
    insert: "INSERT INTO users (id, email, role, created_at, last_login_at) VALUES ($1, $2, $3, $4, $4) ON CONFLICT (email) DO NOTHING RETURNING *",
  },
};

export async function findOrCreateUser({ phone, email }) {
  const sql = phone ? SQL.phone : SQL.email;
  const value = phone ?? email;
  const promote = adminRole({ phone, email });
  const existing = (await query(sql.find, [value]))[0];
  if (existing) {
    const role = promote && existing.role !== "admin" ? "admin" : existing.role;
    await query("UPDATE users SET last_login_at = $2, role = $3 WHERE id = $1", [existing.id, nowIso(), role]);
    return toUser({ ...existing, role });
  }
  const created = await query(sql.insert, [randomUUID(), value, promote ?? "customer", nowIso()]);
  return toUser(created[0] ?? (await query(sql.find, [value]))[0]);
}

export async function createSession(userId) {
  const token = randomToken();
  const expiresAt = new Date(Date.now() + SESSION_DAYS * 86_400_000).toISOString();
  await query("INSERT INTO sessions (id, token_hash, user_id, expires_at, created_at) VALUES ($1,$2,$3,$4,$5)", [randomUUID(), sha256(token), userId, expiresAt, nowIso()]);
  return { token, expiresAt };
}

export async function userForToken(token) {
  if (!token || token.length < 32 || token.length > 100) return null;
  const rows = await query(
    `SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = $1 AND s.revoked_at IS NULL AND s.expires_at > $2`,
    [sha256(token), nowIso()],
  );
  return toUser(rows[0]) ?? null;
}

export async function revokeSession(token) {
  if (token) await query("UPDATE sessions SET revoked_at = $2 WHERE token_hash = $1", [sha256(token), nowIso()]);
}

/** The signed-in user, or null. */
export async function currentUser(req) {
  if (req.user !== undefined) return req.user;
  req.user = await userForToken(bearerToken(req));
  return req.user;
}

/** Route guard: signed in. */
export async function requireUser(req) {
  if (!(await currentUser(req))) throw new HttpError(401, "SIGN_IN_REQUIRED", "Please sign in.");
}

/** Route guard: one of the roles (checked on the server for every request). */
export const requireRole = (...roles) =>
  async function (req) {
    const user = await currentUser(req);
    if (!user) throw new HttpError(401, "SIGN_IN_REQUIRED", "Please sign in.");
    if (!roles.includes(user.role)) throw new HttpError(403, "FORBIDDEN", "You don't have access to this.");
  };

export const requireAdmin = requireRole("admin");

/** Gives a phone number a staff role (creating the account if needed). Admins can't be changed here. */
export async function setStaffRole(phone, role, name) {
  const user = await findOrCreateUser({ phone });
  if (user.role === "admin") throw new HttpError(409, "IS_ADMIN", "This person is an admin; change admins in ADMIN_PHONES.");
  const rows = await query("UPDATE users SET role = $2, name = COALESCE($3, name) WHERE id = $1 RETURNING *", [user.id, role, name]);
  return toUser(rows[0]);
}

export async function listStaff(roles) {
  return (await query("SELECT * FROM users WHERE role = ANY($1) ORDER BY name", [roles])).map(toUser);
}

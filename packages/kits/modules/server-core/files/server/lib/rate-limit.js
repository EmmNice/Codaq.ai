// Fixed-window rate limits stored in the database, so they hold across restarts and instances.
// Codaq module: server-core.
import { createHash } from "node:crypto";
import { HttpError } from "./http.js";
import { query } from "./sql.js";

/** Hashes identifiers (phone numbers, IPs) so the limits table holds no personal data. */
const hashKey = (key) => createHash("sha256").update(key).digest("hex").slice(0, 40);

/**
 * Counts one hit for `key` in the current window and throws 429 when over `limit`.
 * hit("otp:phone:+234…", { limit: 5, windowSec: 3600 })
 */
export async function hit(key, { limit, windowSec }) {
  const windowStart = Math.floor(Date.now() / 1000 / windowSec) * windowSec;
  const id = `${hashKey(key)}:${windowStart}`;
  const rows = await query(
    `INSERT INTO rate_limits (id, hits, expires_at) VALUES ($1, 1, $2)
     ON CONFLICT (id) DO UPDATE SET hits = rate_limits.hits + 1
     RETURNING hits`,
    [id, new Date((windowStart + windowSec) * 1000).toISOString()],
  );
  const hits = Number(rows[0]?.hits ?? 1);
  if (hits > limit) {
    const retryAfter = windowStart + windowSec - Math.floor(Date.now() / 1000);
    throw new HttpError(429, "RATE_LIMITED", `Too many attempts. Try again in ${Math.max(1, Math.ceil(retryAfter / 60))} minute(s).`, { retryAfterSec: retryAfter });
  }
  return hits;
}

/** Deletes expired windows (call from a timer or a daily job). */
export async function sweepRateLimits() {
  await query("DELETE FROM rate_limits WHERE expires_at < $1", [new Date().toISOString()]);
}

// Database access with one SQL dialect everywhere (PostgreSQL):
//  - Codaq managed database (Aurora DSQL) when CODAQ_DB_HOST is set (server/db.js from provision_database),
//  - any PostgreSQL via DATABASE_URL,
//  - otherwise an embedded PostgreSQL (PGlite) for development and previews, in memory or DATA_DIR.
// Every query is parameterized: query("SELECT * FROM t WHERE id = $1", [id]). Never build SQL from input.
// Codaq module: server-core.

let backend = null; // { kind, query(text, params), tx(fn) }

const RETRYABLE = new Set(["40001", "OC000", "OC001"]); // serialization / DSQL optimistic conflicts

async function pgBackend(pool, kind) {
  return {
    kind,
    query: async (text, params = []) => (await pool.query(text, params)).rows,
    tx: async (fn) => {
      for (let attempt = 1; ; attempt++) {
        const client = await pool.connect();
        try {
          await client.query("BEGIN");
          const result = await fn(async (text, params = []) => (await client.query(text, params)).rows);
          await client.query("COMMIT");
          return result;
        } catch (e) {
          await client.query("ROLLBACK").catch(() => {});
          if (RETRYABLE.has(e?.code) && attempt < 4) {
            await new Promise((r) => setTimeout(r, 25 * 2 ** attempt + Math.random() * 25));
            continue;
          }
          throw e;
        } finally {
          client.release();
        }
      }
    },
    close: () => pool.end?.(),
  };
}

async function embeddedBackend() {
  if (process.env.NODE_ENV === "production" && process.env.ALLOW_EMBEDDED_DB !== "1") {
    throw new Error("No database configured. Set DATABASE_URL or add a Codaq managed database before running in production.");
  }
  const { PGlite } = await import("@electric-sql/pglite");
  const db = new PGlite(process.env.DATA_DIR || undefined);
  let chain = Promise.resolve();
  // PGlite runs one statement at a time; serialize transactions so they don't interleave.
  const serial = (fn) => {
    const run = chain.then(fn, fn);
    chain = run.catch(() => {});
    return run;
  };
  return {
    kind: "embedded",
    query: (text, params = []) => serial(async () => (await db.query(text, params)).rows),
    tx: (fn) => serial(() => db.transaction(async (t) => fn(async (text, params = []) => (await t.query(text, params)).rows))),
    close: () => db.close(),
  };
}

async function connect() {
  if (process.env.CODAQ_DB_HOST) {
    const { pool } = await import("../db.js");
    return pgBackend(pool, "dsql");
  }
  if (process.env.DATABASE_URL) {
    const pg = (await import("pg")).default;
    const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 5, ssl: /sslmode=disable/.test(process.env.DATABASE_URL) ? false : { rejectUnauthorized: true } });
    return pgBackend(pool, "postgres");
  }
  return embeddedBackend();
}

export async function db() {
  backend ??= await connect();
  return backend;
}

/** Runs one parameterized statement and returns the rows. */
export async function query(text, params = []) {
  return (await db()).query(text, params);
}

/** Runs fn(q) in a transaction (retried on optimistic-concurrency conflicts). */
export async function tx(fn) {
  return (await db()).tx(fn);
}

/** Tests and scripts: use a specific backend (e.g. an in-memory PGlite). */
export function useBackend(b) {
  backend = b;
}

export async function closeDb() {
  await backend?.close?.();
  backend = null;
}

/** PostgreSQL returns BIGINT as a string through node-postgres: always read amounts with this. */
export function toInt(value) {
  if (value === null || value === undefined) return null;
  const n = typeof value === "bigint" ? Number(value) : Number(value);
  if (!Number.isSafeInteger(n)) throw new Error(`Not a safe integer: ${value}`);
  return n;
}

export const nowIso = () => new Date().toISOString();

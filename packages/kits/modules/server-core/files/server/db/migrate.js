// Applies server/db/migrations/*.sql in name order, once each. Works on PostgreSQL, Aurora DSQL
// (indexes become CREATE INDEX ASYNC, one DDL statement per transaction) and the embedded dev database.
// Run: node db/migrate.js   (the server also runs it at startup).
// Codaq module: server-core.
import { readdir, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { db, query } from "../lib/sql.js";

const DIR = fileURLToPath(new URL("./migrations/", import.meta.url));

/** Splits a migration into statements (no semicolons inside strings in our migrations). */
export function statements(sql) {
  return sql
    .replace(/--[^\n]*/g, "")
    .split(/;\s*(?:\n|$)/)
    .map((s) => s.trim())
    .filter(Boolean);
}

export function forDsql(statement) {
  return statement.replace(/^CREATE\s+(UNIQUE\s+)?INDEX\s+(?!ASYNC)/i, (_, u) => `CREATE ${u ?? ""}INDEX ASYNC `);
}

export async function migrate({ dir = DIR, log = console.log } = {}) {
  const { kind } = await db();
  await query("CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL)");
  const done = new Set((await query("SELECT name FROM schema_migrations")).map((r) => r.name));
  const files = (await readdir(dir).catch(() => [])).filter((f) => f.endsWith(".sql")).sort();
  for (const file of files) {
    if (done.has(file)) continue;
    for (const s of statements(await readFile(dir + file, "utf8"))) {
      await query(kind === "dsql" ? forDsql(s) : s);
    }
    await query("INSERT INTO schema_migrations (name, applied_at) VALUES ($1, $2) ON CONFLICT (name) DO NOTHING", [file, new Date().toISOString()]);
    log(`migrated ${file}`);
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  migrate()
    .then(() => process.exit(0))
    .catch((e) => {
      console.error(e);
      process.exit(1);
    });
}

/**
 * Live check: a project's managed database works from a locked-down sandbox (egress lockdown on)
 * and from the open internet, with the same secret.
 *   STACK=CodaqDev npx tsx eval/app-db-lockdown.ts
 *
 * 1. Builds a tiny Express + pg backend with the agent, asking it to use provision_database.
 * 2. The platform's backend check runs it in a real Console container (isolated subnet): POST a row,
 *    then GET it back. Data only round-trips through the real database.
 * 3. From outside AWS's VPC (this machine), the public hostname + token broker reach the same rows.
 */
import { createRequire } from "node:module";
import { Harness } from "./harness.js";

const h = new Harness(process.env.STACK ?? "CodaqDev");
const fail: string[] = [];
const check = (name: string, ok: boolean, detail?: unknown) => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail === undefined ? "" : `: ${JSON.stringify(detail).slice(0, 300)}`}`);
  if (!ok) fail.push(name);
};

await h.setup(20_000_000);
try {
  const pid = await h.createProject("DB lockdown check");
  const r = await h.generate(
    pid,
    "Build only a Node.js Express backend in server/ (no frontend): GET /api/notes returns all notes as JSON, POST /api/notes {text} saves one. Use Codaq's managed database (call provision_database). Create the table at startup. Keep it minimal.",
    { timeoutMs: 900_000 },
  );
  check("agent finished the backend", Boolean(r.done), r.error ?? { model: r.model });
  const proj = (await h.api("GET", `/projects/${pid}`)).body;
  const files = proj.files ?? {};
  const usesDb = Object.entries(files).some(([p, t]) => /server\//.test(p) && /CODAQ_DB_HOST|from "\.\/db\.js"|from '\.\/db\.js'/.test(String(t)));
  check("the backend uses the managed database helper", usesDb, Object.keys(files));

  // Round trip inside a locked-down Console container (no internet route).
  const marker = `lockdown-${Date.now().toString(36)}`;
  const run = await h.runBackend(pid, "/api/notes", { method: "POST", body: { text: marker }, thenGet: "/api/notes" });
  check("POST then GET in a locked-down container returns the saved row", run.ok && String(run.body).includes(marker), { ok: run.ok, body: String(run.body).slice(0, 200), error: run.error });

  // The same database from the open internet (public host, token broker).
  const envRes = await h.projectEnv(pid);
  const req = createRequire(import.meta.url);
  const pg = req("pg");
  if (envRes.CODAQ_DB_HOST && envRes.CODAQ_DB_SECRET) {
    const t = await fetch(envRes.CODAQ_DB_TOKEN_URL, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ projectId: envRes.CODAQ_DB_PROJECT, secret: envRes.CODAQ_DB_SECRET }) });
    const tok = (await t.json()) as { token?: string; host?: string };
    check("the public token broker issues a token for the public host", t.ok && tok.host === envRes.CODAQ_DB_HOST && !/dsql-/.test(String(tok.host)), { status: t.status, host: tok.host });
    const c = new pg.Client({ host: envRes.CODAQ_DB_HOST, user: "app", database: "postgres", port: 5432, ssl: true, password: tok.token });
    await c.connect();
    const rows = (await c.query("SELECT table_name FROM information_schema.tables WHERE table_schema = 'app'")).rows as { table_name: string }[];
    const tables = rows.map((x) => x.table_name);
    let found = false;
    for (const tbl of tables) {
      const q = await c.query(`SELECT * FROM app."${tbl.replace(/"/g, "")}"`).catch(() => ({ rows: [] }));
      if (JSON.stringify(q.rows).includes(marker)) found = true;
    }
    await c.end();
    check("from the internet, the row saved inside the sandbox is in the same database", found, tables);
  } else check("project has database variables", false, Object.keys(envRes));
} finally {
  await h.teardown();
}
console.log(fail.length ? `\nFAILED (${fail.length}): ${fail.join("; ")}` : "\nALL CHECKS PASSED");
process.exit(fail.length ? 1 : 0);

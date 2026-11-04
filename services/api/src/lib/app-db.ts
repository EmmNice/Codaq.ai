/**
 * Managed Postgres for user apps (capability "appDatabases"): one Aurora DSQL cluster per project.
 *
 * Security model: no AWS credentials ever leave Codaq:
 *   - Each cluster gets a Postgres role `app` that can only use schema `app` (its search_path).
 *     `public` and the admin role stay off-limits to the app.
 *   - `app` is mapped (AWS IAM GRANT) to the token-broker Lambda's role only.
 *   - The user's app holds a per-project secret (CODAQ_DB_SECRET, stored encrypted with the
 *     project's environment variables) and exchanges it at the broker for a 15-minute IAM auth
 *     token for that one cluster. Only a SHA-256 hash of the secret is stored.
 *   - Clusters are tagged with the stage/project/owner; IAM policies only allow acting on clusters
 *     tagged with this stage.
 * DSQL is serverless: an idle database costs only its storage.
 */
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { CreateClusterCommand, DeleteClusterCommand, DSQLClient, GetClusterCommand, GetVpcEndpointServiceNameCommand } from "@aws-sdk/client-dsql";
import { DsqlSigner } from "@aws-sdk/dsql-signer";
import { DeleteCommand, GetCommand, PutCommand, QueryCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import pg from "pg";
import { ddb, nowIso } from "./db.js";
import { env } from "./env.js";
import { loadProjectEnv, saveProjectEnv } from "./project-env.js";

const REGION = process.env.AWS_REGION ?? "us-east-1";
export const TOKEN_TTL_SEC = 15 * 60;
/** Databases per account, by plan. A database is only created when an app actually needs one. */
export const MAX_DATABASES: Record<string, number> = { FREE: 1, PAYG: 10, PRO: 10, SCALE: 25, TEAM: 50 };

export interface AppDatabase {
  projectId: string;
  sub: string;
  clusterId: string;
  host: string;
  /** PrivateLink hostname, used from Codaq sandboxes under egress lockdown. */
  privateHost?: string;
  secretHash: string;
  createdAt: string;
  /** Set when a day's usage couldn't be paid from the owner's balance; cleared when one is. */
  unpaidSince?: string;
}

/** After this long unpaid, with no credit, the app's backend gets no new database tokens. */
export const DB_UNPAID_GRACE_MS = 7 * 86_400_000;

export class DatabaseSuspendedError extends Error {
  constructor() {
    super("This app's database is paused because its usage couldn't be paid. The owner can add credit to turn it back on.");
  }
}

/** Records whether the latest daily database charge was paid in full (jobs/db-usage.ts). */
export async function markDbPaid(projectId: string, paid: boolean): Promise<void> {
  await ddb.send(
    new UpdateCommand({
      TableName: env.tableName,
      Key: dbKey(projectId),
      ConditionExpression: "attribute_exists(PK)",
      ...(paid ? { UpdateExpression: "REMOVE unpaidSince" } : { UpdateExpression: "SET unpaidSince = if_not_exists(unpaidSince, :now)", ExpressionAttributeValues: { ":now": nowIso() } }),
    }),
  ).catch(() => undefined);
}

const dbKey = (projectId: string) => ({ PK: `PROJECT#${projectId}`, SK: "APPDB" });
const ownerKey = (sub: string, projectId: string) => ({ PK: `USER#${sub}`, SK: `APPDB#${projectId}` });
/** Lists every database of the stage on GSI2 (daily usage billing). */
export const appDbIndex = (r: { createdAt: string; projectId: string }) => ({ GSI2PK: "APPDBS", GSI2SK: `${r.createdAt}#${r.projectId}` });

export async function listAppDatabases(tableName = env.tableName): Promise<AppDatabase[]> {
  const out: AppDatabase[] = [];
  let cursor: Record<string, unknown> | undefined;
  do {
    const r = await ddb.send(new QueryCommand({ TableName: tableName, IndexName: "GSI2", KeyConditionExpression: "GSI2PK = :p", ExpressionAttributeValues: { ":p": "APPDBS" }, ExclusiveStartKey: cursor }));
    out.push(...((r.Items ?? []) as AppDatabase[]));
    cursor = r.LastEvaluatedKey;
  } while (cursor);
  return out;
}
const hostOf = (clusterId: string) => `${clusterId}.dsql.${REGION}.on.aws`;

/**
 * DSQL connection endpoint services the stage's VPC has a PrivateLink endpoint for. Keep in sync
 * with DSQL_CONNECTION_SERVICES in infra/lib/constructs/egress.ts.
 */
export const DSQL_CONNECTION_SERVICES = ["dsql-fnh4"];

/** The cluster's PrivateLink hostname (cluster-id.service-id.region.on.aws), if the VPC has that endpoint. */
async function privateHostFor(clusterId: string): Promise<string | undefined> {
  const r = await client().send(new GetVpcEndpointServiceNameCommand({ identifier: clusterId }));
  const svc = String(r.serviceName ?? "").split(".").pop() ?? "";
  if (!DSQL_CONNECTION_SERVICES.includes(svc)) {
    console.error("APPDB PRIVATE ENDPOINT MISSING", { clusterId, serviceName: r.serviceName });
    return undefined;
  }
  return `${clusterId}.${svc}.${REGION}.on.aws`;
}

/** Sandboxes run without internet (egress lockdown): they reach the database over PrivateLink. */
export async function sandboxDbVars(vars: Record<string, string>, projectId: string): Promise<Record<string, string>> {
  if (!vars.CODAQ_DB_HOST || !env.egressProxyEnv().length) return vars;
  const db = await getAppDatabase(projectId);
  if (!db) return vars;
  let privateHost = db.privateHost;
  if (!privateHost) {
    privateHost = await privateHostFor(db.clusterId).catch((e) => {
      console.warn("could not look up the database's private endpoint", e);
      return undefined;
    });
    if (privateHost) await ddb.send(new UpdateCommand({ TableName: env.tableName, Key: dbKey(projectId), UpdateExpression: "SET privateHost = :h", ConditionExpression: "attribute_exists(PK)", ExpressionAttributeValues: { ":h": privateHost } })).catch(() => undefined);
  }
  return privateHost ? { ...vars, CODAQ_DB_HOST: privateHost } : vars;
}
export const hashSecret = (secret: string) => createHash("sha256").update(secret).digest("hex");

let dsql: DSQLClient | null = null;
const client = () => (dsql ??= new DSQLClient({ region: REGION }));

export async function countAppDatabases(sub: string): Promise<number> {
  const r = await ddb.send(
    new QueryCommand({ TableName: env.tableName, KeyConditionExpression: "PK = :p AND begins_with(SK, :s)", ExpressionAttributeValues: { ":p": `USER#${sub}`, ":s": "APPDB#" }, Select: "COUNT" }),
  );
  return r.Count ?? 0;
}

export async function getAppDatabase(projectId: string): Promise<AppDatabase | null> {
  const item = (await ddb.send(new GetCommand({ TableName: env.tableName, Key: dbKey(projectId) }))).Item;
  return (item as AppDatabase | undefined) ?? null;
}

/** Statements that lock the app role into its own schema. Exported for tests. */
export function bootstrapSql(brokerRoleArn: string): string[] {
  if (!/^arn:aws:iam::\d{12}:role\/[\w+=,.@\/-]+$/.test(brokerRoleArn)) throw new Error("invalid broker role ARN");
  return [
    "CREATE ROLE app WITH LOGIN",
    `AWS IAM GRANT app TO '${brokerRoleArn}'`,
    "CREATE SCHEMA app",
    "GRANT USAGE, CREATE ON SCHEMA app TO app",
    "ALTER ROLE app SET search_path = app",
  ];
}

async function waitActive(clusterId: string, deadline: number) {
  while (Date.now() < deadline) {
    const c = await client().send(new GetClusterCommand({ identifier: clusterId }));
    if (c.status === "ACTIVE") return;
    if (c.status === "FAILED" || c.status === "DELETING" || c.status === "DELETED") throw new Error(`database cluster is ${c.status}`);
    await new Promise((r) => setTimeout(r, 3000));
  }
  throw new Error("The database took too long to start. Try again in a minute.");
}

async function adminExec(host: string, statements: string[]) {
  const signer = new DsqlSigner({ hostname: host, region: REGION });
  const c = new pg.Client({ host, user: "admin", database: "postgres", password: await signer.getDbConnectAdminAuthToken(), ssl: true, connectionTimeoutMillis: 10_000 });
  await c.connect();
  try {
    for (const s of statements) {
      // Idempotent bootstrap: a retry after a partial run must not fail on what already exists.
      await c.query(s).catch((e: Error) => {
        if (!/already exists|already granted|duplicate/i.test(e.message)) throw e;
      });
    }
  } finally {
    await c.end().catch(() => undefined);
  }
}

export interface ProvisionResult {
  created: boolean;
  host: string;
  /** Environment variables the app needs (values include the secret: never show them to the model). */
  vars: Record<string, string>;
}

/**
 * Creates (or returns) the project's database and stores its connection variables in the
 * project's encrypted environment. Idempotent per project.
 */
export async function provisionAppDatabase(input: { sub: string; projectId: string; plan: string; countForOwner: () => Promise<number>; deadline: number }): Promise<ProvisionResult> {
  const brokerRoleArn = env.required("APPDB_BROKER_ROLE_ARN");
  const tokenUrl = env.required("APPDB_TOKEN_URL");
  const existing = await getAppDatabase(input.projectId);
  const current = await loadProjectEnv(input.sub, input.projectId);
  if (existing && existing.sub === input.sub && current.CODAQ_DB_SECRET && hashSecret(current.CODAQ_DB_SECRET) === existing.secretHash) {
    return { created: false, host: existing.host, vars: { CODAQ_DB_HOST: existing.host, CODAQ_DB_TOKEN_URL: tokenUrl, CODAQ_DB_PROJECT: input.projectId, CODAQ_DB_SECRET: current.CODAQ_DB_SECRET } };
  }
  if (existing && existing.sub !== input.sub) throw new Error("This project's database belongs to another account.");

  let clusterId = existing?.clusterId;
  if (!clusterId) {
    const limit = MAX_DATABASES[input.plan] ?? 1;
    if ((await input.countForOwner()) >= limit) throw new Error(`Your plan includes ${limit} database${limit === 1 ? "" : "s"}. Upgrade to add more.`);
    const c = await client().send(
      new CreateClusterCommand({
        deletionProtectionEnabled: false,
        tags: { "codaq-stage": env.stage, "codaq-project": input.projectId, "codaq-owner": input.sub, Name: `codaq-${env.stage}-${input.projectId}`.slice(0, 256) },
      }),
    );
    clusterId = c.identifier!;
  }
  const host = hostOf(clusterId);
  await waitActive(clusterId, input.deadline);
  await adminExec(host, bootstrapSql(brokerRoleArn));

  // A new secret on every (re)provision: rotating is the recovery path if one ever leaks.
  const secret = randomBytes(32).toString("base64url");
  const record: AppDatabase = { projectId: input.projectId, sub: input.sub, clusterId, host, secretHash: hashSecret(secret), createdAt: existing?.createdAt ?? nowIso() };
  await ddb.send(new PutCommand({ TableName: env.tableName, Item: { ...dbKey(input.projectId), type: "APPDB", ...record, ...appDbIndex(record) } }));
  await ddb.send(new PutCommand({ TableName: env.tableName, Item: { ...ownerKey(input.sub, input.projectId), type: "APPDB_OWNER", clusterId, createdAt: record.createdAt } }));
  const vars = { CODAQ_DB_HOST: host, CODAQ_DB_TOKEN_URL: tokenUrl, CODAQ_DB_PROJECT: input.projectId, CODAQ_DB_SECRET: secret };
  await saveProjectEnv(input.sub, input.projectId, { ...current, ...vars });
  return { created: !existing, host, vars };
}

/**
 * Deletes one project's database (project deletion). The cluster, both records and the
 * CODAQ_DB_* connection variables are removed. Returns the deleted cluster id, or null when the
 * project had no database. Only the owning account's database is touched.
 */
export async function deleteProjectDatabase(sub: string, projectId: string, tableName = env.tableName): Promise<string | null> {
  const item = (await ddb.send(new GetCommand({ TableName: tableName, Key: dbKey(projectId), ConsistentRead: true }))).Item as AppDatabase | undefined;
  if (!item) return null;
  if (item.sub !== sub) throw new Error("This database belongs to another account.");
  await client()
    .send(new DeleteClusterCommand({ identifier: item.clusterId }))
    .catch((e: Error) => {
      if (!/not ?found|ResourceNotFound/i.test(e.name + e.message)) throw e;
    });
  await ddb.send(new DeleteCommand({ TableName: tableName, Key: dbKey(projectId) }));
  await ddb.send(new DeleteCommand({ TableName: tableName, Key: ownerKey(sub, projectId) }));
  const vars = await loadProjectEnv(sub, projectId).catch(() => ({}) as Record<string, string>);
  const kept = Object.fromEntries(Object.entries(vars).filter(([k]) => !k.startsWith("CODAQ_DB_")));
  if (Object.keys(kept).length !== Object.keys(vars).length) await saveProjectEnv(sub, projectId, kept);
  return item.clusterId;
}

/**
 * Deletes every database an account owns (account deletion, test teardown). The data is gone
 * for good: callers must only use this when the account itself is being removed.
 */
export async function deleteOwnerDatabases(sub: string, tableName = env.tableName): Promise<string[]> {
  const owned = await ddb.send(
    new QueryCommand({ TableName: tableName, KeyConditionExpression: "PK = :p AND begins_with(SK, :s)", ExpressionAttributeValues: { ":p": `USER#${sub}`, ":s": "APPDB#" } }),
  );
  const deleted: string[] = [];
  for (const item of owned.Items ?? []) {
    const projectId = String(item.SK).slice("APPDB#".length);
    await client()
      .send(new DeleteClusterCommand({ identifier: String(item.clusterId) }))
      .catch((e: Error) => {
        if (!/not ?found|ResourceNotFound/i.test(e.name + e.message)) throw e;
      });
    await ddb.send(new DeleteCommand({ TableName: tableName, Key: dbKey(projectId) }));
    await ddb.send(new DeleteCommand({ TableName: tableName, Key: ownerKey(sub, projectId) }));
    deleted.push(String(item.clusterId));
  }
  return deleted;
}

/** The project's database variables, if it has a database (for the agent workspace). */
export async function appDatabaseEnv(sub: string, projectId: string): Promise<Record<string, string> | null> {
  const db = await getAppDatabase(projectId);
  if (!db || db.sub !== sub) return null;
  const vars = await loadProjectEnv(sub, projectId);
  const picked = Object.fromEntries(Object.entries(vars).filter(([k]) => k.startsWith("CODAQ_DB_")));
  return picked.CODAQ_DB_SECRET ? picked : null;
}

/** Broker: exchanges a project's DB secret for a short-lived IAM auth token. */
export async function issueDbToken(projectId: string, secret: string, requestedHost?: string): Promise<{ host: string; user: string; database: string; token: string; expiresAt: string } | null> {
  const db = await getAppDatabase(projectId);
  if (!db) return null;
  const a = Buffer.from(hashSecret(secret), "hex");
  const b = Buffer.from(db.secretHash, "hex");
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  // A closed or banned account's apps lose database access at once.
  const owner = (await ddb.send(new GetCommand({ TableName: env.tableName, Key: { PK: `USER#${db.sub}`, SK: "PROFILE" }, ProjectionExpression: "#s, balanceMicro", ExpressionAttributeNames: { "#s": "status" } }))).Item;
  if (!owner || owner.status === "PENDING_DELETION" || owner.status === "BANNED") return null;
  // Usage that keeps going unpaid stops after a grace period (the data stays; adding credit restores access).
  if (db.unpaidSince && Date.now() - Date.parse(db.unpaidSince) > DB_UNPAID_GRACE_MS && Number(owner.balanceMicro ?? 0) <= 0) throw new DatabaseSuspendedError();
  // Tokens are signed for the hostname the app connects to: public, or the PrivateLink name in a sandbox.
  const host = requestedHost && requestedHost === db.privateHost ? db.privateHost : db.host;
  const signer = new DsqlSigner({ hostname: host, region: REGION, expiresIn: TOKEN_TTL_SEC });
  const token = await signer.getDbConnectAuthToken();
  return { host, user: "app", database: "postgres", token, expiresAt: new Date(Date.now() + TOKEN_TTL_SEC * 1000).toISOString() };
}

/** The connection helper written into the user's project (Node, `pg`). */
export const DB_HELPER_JS = `// Codaq Database (managed by Codaq, PostgreSQL-compatible).
// Connection settings come from environment variables Codaq manages for this project:
// CODAQ_DB_HOST, CODAQ_DB_TOKEN_URL, CODAQ_DB_PROJECT, CODAQ_DB_SECRET. Never hard-code them.
import pg from "pg";

let cached = null; // { token, expiresAt }

async function authToken() {
  if (cached && Date.parse(cached.expiresAt) - Date.now() > 60_000) return cached.token;
  const res = await fetch(process.env.CODAQ_DB_TOKEN_URL, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ projectId: process.env.CODAQ_DB_PROJECT, secret: process.env.CODAQ_DB_SECRET, host: process.env.CODAQ_DB_HOST }),
  });
  if (!res.ok) throw new Error("database auth failed (" + res.status + ")");
  cached = await res.json();
  return cached.token;
}

export const pool = new pg.Pool({
  host: process.env.CODAQ_DB_HOST,
  user: "app",
  database: "postgres",
  port: 5432,
  ssl: true,
  password: authToken, // fresh 15-minute token whenever a new connection opens
  max: 5,
  idleTimeoutMillis: 30_000,
});

/** Run a parameterized query: query("SELECT * FROM todos WHERE id = $1", [id]). */
export async function query(text, params = []) {
  const { rows } = await pool.query(text, params);
  return rows;
}
`;

/** Guidance for the model: DSQL is Postgres-compatible with a few important differences. */
export const DSQL_RULES = [
  "Tables live in schema `app` (the default search_path). You cannot use `public`.",
  "Primary keys: `id uuid PRIMARY KEY DEFAULT gen_random_uuid()`. SERIAL does not exist; IDENTITY/SEQUENCE need `CACHE 65536` — prefer UUIDs.",
  "Indexes must be created with `CREATE INDEX ASYNC ...`.",
  "Run each DDL statement (CREATE TABLE/INDEX) in its own transaction; keep transactions small (Codaq Database limits rows changed per transaction to a few thousand).",
  "Use parameterized queries ($1, $2) only — never string-built SQL.",
  "Create tables idempotently at startup or in a migrate script (`CREATE TABLE IF NOT EXISTS`).",
];

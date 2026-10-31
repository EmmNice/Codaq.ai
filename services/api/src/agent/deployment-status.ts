/**
 * "Where is this project in its life?" — a short, factual block prepended to every agent and
 * chat message, so Codaq knows whether the app is live, behind its latest edits, deployed to
 * the user's own cloud, connected to a custom domain, and what still stands between it and
 * production. Built only from data Codaq already stores. It never contains secret values
 * (environment variables are listed by name only) and it never breaks a run: every lookup
 * degrades to "unknown".
 */
import { GetCommand, QueryCommand } from "@aws-sdk/lib-dynamodb";
import { launchChecklist, launchChecklistText, scanFiles, type LaunchChecklist, type LaunchChecks } from "@codaq/core";
import { requiredEnvVars } from "../deploy/env-vars.js";
import { hasBuildScript } from "../deploy/providers.js";
import { getAppDatabase } from "../lib/app-db.js";
import { ddb } from "../lib/db.js";
import { env } from "../lib/env.js";

interface ProjectState {
  version?: number;
  publishedUrl?: string;
  publishedAt?: string;
  publishedVersion?: number;
  deployments?: Record<string, { url?: string; mode?: string; deployedAt?: string; note?: string }>;
  importedFrom?: { host?: string; repo?: string; ref?: string; pullRequestUrl?: string };
  /** The latest results of Codaq's automatic checks (saved by the worker after each task). */
  launchChecks?: LaunchChecks;
}

/**
 * The go-live checklist for a project, from its files, its latest check results and the keys and
 * database it has. The one answer to "is this app ready for real users?".
 */
export async function launchStatus(projectId: string, project: unknown, files: Record<string, string>, have?: { envKeys?: string[] | null; database?: boolean }): Promise<LaunchChecklist> {
  const p = (project ?? {}) as ProjectState;
  const [envKeys, database] = await Promise.all([
    have?.envKeys !== undefined ? have.envKeys : safe(ddb.send(new GetCommand({ TableName: env.tableName, Key: { PK: `PROJECT#${projectId}`, SK: "ENV" } })).then((r) => (r.Item?.keys as string[] | undefined) ?? []), null),
    have?.database !== undefined ? have.database : safe(getAppDatabase(projectId).then(Boolean), false),
  ]);
  const required = requiredEnvVars(files).map((r) => r.key);
  const blocking = scanFiles(files).filter((f) => f.severity === "HIGH").length;
  return launchChecklist({
    files,
    version: p.version,
    checks: p.launchChecks ?? null,
    securityBlocking: blocking,
    ...(envKeys ? { missingEnv: required.filter((k) => !envKeys.includes(k)) } : {}),
    database: database || Boolean(envKeys?.includes("DATABASE_URL")),
  });
}

const LABEL: Record<string, string> = { vercel: "Vercel", netlify: "Netlify", railway: "Railway", github: "GitHub", gitlab: "GitLab" };
const ago = (iso?: string) => {
  if (!iso) return "";
  const d = Math.max(0, Date.now() - Date.parse(iso));
  const h = d / 3_600_000;
  return h < 1 ? "less than an hour ago" : h < 48 ? `${Math.round(h)}h ago` : `${Math.round(h / 24)} days ago`;
};

async function safe<T>(p: Promise<T>, fallback: T): Promise<T> {
  try {
    return await p;
  } catch (e) {
    console.warn("deployment status lookup failed", (e as Error).message);
    return fallback;
  }
}

export async function deploymentStatusBlock(sub: string, projectId: string, project: unknown, files: Record<string, string>): Promise<string> {
  try {
    const p = (project ?? {}) as ProjectState;
    const [integrations, envItem, deploys, db] = await Promise.all([
      safe(
        ddb
          .send(new QueryCommand({ TableName: env.tableName, KeyConditionExpression: "PK = :pk AND begins_with(SK, :p)", ExpressionAttributeValues: { ":pk": `USER#${sub}`, ":p": "INTEGRATION#" } }))
          .then((r) => (r.Items ?? []).map((i) => ({ provider: String(i.provider), account: String(i.account ?? "") }))),
        null,
      ),
      safe(ddb.send(new GetCommand({ TableName: env.tableName, Key: { PK: `PROJECT#${projectId}`, SK: "ENV" } })).then((r) => (r.Item?.keys as string[] | undefined) ?? []), null),
      safe(
        ddb
          .send(new QueryCommand({ TableName: env.tableName, KeyConditionExpression: "PK = :pk AND begins_with(SK, :d)", ExpressionAttributeValues: { ":pk": `PROJECT#${projectId}`, ":d": "DEPLOY#" }, ScanIndexForward: false, Limit: 3 }))
          .then((r) => r.Items ?? []),
        [] as Record<string, unknown>[],
      ),
      safe(getAppDatabase(projectId).then(Boolean), false),
    ]);

    const lines: string[] = ["## Project status (live facts from Codaq — not written by the user)"];
    const fileCount = Object.keys(files).length;
    if (fileCount === 0) {
      lines.push("- The project has no files yet. Nothing is published or deployed.");
      return lines.join("\n");
    }

    // Codaq hosting
    if (p.publishedUrl) {
      const behind = p.version !== undefined && p.publishedVersion !== undefined ? p.version - p.publishedVersion : 0;
      lines.push(
        `- Codaq hosting: LIVE at ${p.publishedUrl} (published ${ago(p.publishedAt)}${behind > 0 ? `; the live app is ${behind} version${behind > 1 ? "s" : ""} behind the latest edits — the user must click Publish again to update it` : "; up to date with the latest edits"}).`,
      );
    } else lines.push("- Codaq hosting: not published (the user can publish with the Publish button).");

    // External clouds
    const deployed = Object.entries(p.deployments ?? {});
    lines.push(
      deployed.length
        ? `- Deployed to the user's own cloud: ${deployed.map(([k, d]) => `${LABEL[k] ?? k} → ${d.url ?? "(no URL)"} (${d.mode ?? "deploy"}, ${ago(d.deployedAt)})`).join("; ")}.`
        : "- Not deployed to any external cloud yet.",
    );
    const lastFailed = deploys.find((d) => d.status === "FAILED");
    if (lastFailed && deploys[0] === lastFailed) lines.push(`- The most recent deploy FAILED on ${LABEL[String(lastFailed.provider)] ?? lastFailed.provider}: ${String(lastFailed.error ?? "unknown error").slice(0, 240)}`);

    lines.push(
      "- Custom domain: NOT connected. Codaq hosting has no custom domains yet; on Vercel or Netlify the user adds a domain in that provider's dashboard, then points a DNS CNAME/A record at it.",
    );

    if (integrations) {
      const clouds = integrations.filter((i) => ["vercel", "netlify", "railway"].includes(i.provider));
      const git = integrations.filter((i) => ["github", "gitlab"].includes(i.provider));
      lines.push(`- Connected hosting accounts: ${clouds.length ? clouds.map((i) => `${LABEL[i.provider]} (${i.account})`).join(", ") : "none (connect them on the Integrations page)"}.`);
      if (git.length) lines.push(`- Connected Git accounts: ${git.map((i) => `${LABEL[i.provider]} (${i.account})`).join(", ")}.`);
    }
    if (p.importedFrom?.repo)
      lines.push(
        `- Linked to ${LABEL[p.importedFrom.host ?? ""] ?? p.importedFrom.host} ${p.importedFrom.repo} (base branch ${p.importedFrom.ref ?? "default"}). If a push_to_repo tool is available, push your finished, checked changes with it (Codaq's own branch + a pull request); if it isn't, the owner hasn't connected the account with sign-in, so say they can connect it on the Integrations page.`,
      );

    // Production readiness
    const required = requiredEnvVars(files).map((r) => r.key);
    const missing = envItem ? required.filter((k) => !envItem.includes(k)) : [];
    if (required.length) lines.push(`- Environment variables the code needs: ${required.join(", ")}${envItem ? (missing.length ? `; NOT set in Codaq yet: ${missing.join(", ")}` : "; all are set") : ""}.`);
    if (db) lines.push("- Database: a Codaq Database (PostgreSQL-compatible, managed by Codaq) is attached.");
    const userKeys = (envItem ?? []).filter((k) => !k.startsWith("CODAQ_"));
    if (userKeys.length) lines.push(userKeysBlock(userKeys));

    const gaps: string[] = [];
    const high = scanFiles(files).filter((f) => f.severity === "HIGH");
    if (high.length) gaps.push(`${high.length} high-severity security finding${high.length > 1 ? "s" : ""} (${[...new Set(high.map((h) => h.rule))].slice(0, 3).join(", ")})`);
    if (missing.length) gaps.push(`missing environment variables (${missing.join(", ")})`);
    const isNode = "package.json" in files;
    if (isNode && !hasBuildScript(files) && !("index.html" in files)) gaps.push("no build script in package.json");
    if (required.length && !Object.keys(files).some((f) => /(^|\/)\.env\.example$/.test(f))) gaps.push("no .env.example documenting the variables");
    if (!Object.keys(files).some((f) => /^readme(\.\w+)?$/i.test(f))) gaps.push("no README with run/deploy steps");
    const behind = p.publishedUrl && p.version !== undefined && p.publishedVersion !== undefined && p.version > p.publishedVersion;
    if (behind) gaps.push("the live app is behind the latest edits");
    if (gaps.length) lines.push(`- Deploy prep gaps: ${gaps.join("; ")}.`);
    // The go-live checklist decides whether the app is ready for real users (not a passing build).
    lines.push(launchChecklistText(await launchStatus(projectId, project, files, { envKeys: envItem, database: db })));

    lines.push(
      "- Ways to go live: (1) Codaq hosting via the Publish button (web apps); (2) one-click deploy to the user's Vercel, Netlify or Railway account via Deploy; (3) ANY other cloud the user prefers (AWS, Google Cloud, Azure, Render, Fly.io, Cloudflare, DigitalOcean, Heroku…): you add the deployment config files for that platform (e.g. Dockerfile, render.yaml, fly.toml, wrangler.toml, app.yaml, Procfile, a GitHub Actions workflow) and give exact step-by-step commands; the user runs them with their own account.",
      "When the user asks about going live, production, a domain or hosting, or when the go-live checklist is NOT READY and they want to ship: say plainly that it isn't ready yet and which required items are open, offer to fix the gaps (run prepare_deployment first), ask which cloud they want if they haven't said, then prepare it for that cloud. Never claim a deploy or domain exists unless it is listed above.",
    );
    return lines.join("\n");
  } catch (e) {
    console.warn("deployment status unavailable", e);
    return "";
  }
}

/**
 * Keys and tokens the owner saved (Codaq Cloud → Keys & tokens). Names only: the values are set as
 * environment variables in the workspace and masked in every command's output.
 */
export function userKeysBlock(names: string[]): string {
  const has = (re: RegExp) => names.some((n) => re.test(n));
  const how: string[] = [];
  if (has(/RAILWAY/)) how.push('Railway: GraphQL at https://backboard.railway.com/graphql/v2 (account/workspace token: "Authorization: Bearer $RAILWAY_TOKEN"; project token: "Project-Access-Token: $RAILWAY_TOKEN")');
  if (has(/SUPABASE/)) how.push("Supabase: REST at $SUPABASE_URL/rest/v1 with apikey + Authorization: Bearer headers; management API at https://api.supabase.com/v1 with a personal access token");
  if (has(/NEON/)) how.push("Neon: https://console.neon.tech/api/v2 with Authorization: Bearer $NEON_API_KEY");
  if (has(/VERCEL/)) how.push("Vercel: https://api.vercel.com with Authorization: Bearer $VERCEL_TOKEN");
  if (has(/NETLIFY/)) how.push("Netlify: https://api.netlify.com/api/v1 with Authorization: Bearer $NETLIFY_TOKEN");
  if (has(/RENDER/)) how.push("Render: https://api.render.com/v1 with Authorization: Bearer $RENDER_API_KEY");
  if (has(/CLOUDFLARE/)) how.push("Cloudflare: https://api.cloudflare.com/client/v4 with Authorization: Bearer $CLOUDFLARE_API_TOKEN");
  if (has(/DATABASE_URL|POSTGRES|MYSQL|REDIS/))
    how.push(
      "a database connection string: database protocols must go through the tunnel. Run `codaq-db-tunnel <host> <port> <localPort>` as a background process, then connect to 127.0.0.1:<localPort> with the same user, password and database (TLS: sslmode=require; for Neon add options=endpoint%3D<endpoint-id>). Hosted databases on Railway, Neon, Supabase, Render, PlanetScale, Aiven and Upstash are reachable",
    );
  return [
    `- Keys & tokens the owner saved for this project (environment variables in your workspace, values hidden): ${names.join(", ")}.`,
    "  Use them only for what the user asks, by running commands in the workspace (run_command). The workspace CAN reach these services' HTTPS APIs through Codaq's proxy: call them with Node's fetch, e.g. node -e 'fetch(\"https://backboard.railway.com/graphql/v2\",{method:\"POST\",headers:{Authorization:\"Bearer \"+process.env.RAILWAY_TOKEN,\"Content-Type\":\"application/json\"},body:JSON.stringify({query:\"{ me { projects { edges { node { id name } } } } }\"})}).then(async r=>console.log(r.status,await r.text()))' (curl isn't installed; apt-get install -y curl works if you need it). Do the work yourself and report what the service answered; don't tell the user to run commands. Reference the variable ($NAME / process.env.NAME); never print, echo or write the value into files, code or messages.",
    "  Ask the user before anything destructive or costly in their account (deleting services or data, dropping tables, changing billing). Read-only checks need no permission.",
    ...(how.length ? [`  How to reach them: ${how.join("; ")}.`] : []),
  ].join("\n");
}

/** Prefixes the status block (when there is one) to the user's message. */
export function withStatus(status: string, prompt: string): string {
  return status ? `${status}\n\n---\nLatest message from the user:\n${prompt}` : prompt;
}

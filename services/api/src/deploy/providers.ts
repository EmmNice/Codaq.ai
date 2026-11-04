/**
 * Third-party hosting providers. Each one validates a user's API token and deploys a
 * project with its environment variables. Errors are turned into messages users can act on.
 *
 * API references:
 *   Vercel   https://vercel.com/docs/rest-api
 *   Netlify  https://docs.netlify.com/api/get-started/
 *   Railway  https://docs.railway.com/reference/public-api
 */
import { strToU8, zipSync } from "fflate";

export type ProviderId = "vercel" | "netlify" | "railway";

export interface DeployInput {
  token: string;
  /** Slug-safe project name, e.g. "coffee-shop-3f2a1b". */
  name: string;
  /** Full source files (Vercel builds them when there is a build script). */
  files: Record<string, string>;
  /** Single-file static build from the Codaq builder (used when the project can't be built remotely). */
  staticHtml: string;
  env: Record<string, string>;
  /** Provider-side id from a previous deploy, so redeploys update the same project/site. */
  existingId?: string;
  /** Vercel team id / Railway workspace id for team-scoped tokens (from verify). */
  teamId?: string;
}

export interface VerifyResult {
  account: string;
  /** Set when the token is scoped to a Vercel team or Railway workspace. */
  teamId?: string;
}

export interface DeployResult {
  url: string;
  dashboardUrl: string;
  /** Stored and passed back as existingId on the next deploy. */
  providerProjectId: string;
  mode: "source" | "static" | "setup-only";
  note?: string;
}

export interface Provider {
  id: ProviderId;
  label: string;
  verify(token: string): Promise<VerifyResult>;
  deploy(input: DeployInput): Promise<DeployResult>;
}

export class ProviderError extends Error {
  constructor(
    public readonly provider: ProviderId,
    message: string,
    public readonly status?: number,
  ) {
    super(message);
  }
}

const TIMEOUT_MS = 20_000;
const LABEL: Record<ProviderId, string> = { vercel: "Vercel", netlify: "Netlify", railway: "Railway" };

/** fetch with timeout and up to 2 retries on network errors / 429 / 5xx. */
async function request(provider: ProviderId, url: string, init: RequestInit, attempt = 0): Promise<any> {
  const label = LABEL[provider];
  let res: Response;
  try {
    res = await fetch(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch (e) {
    if (attempt < 2) return request(provider, url, init, attempt + 1);
    throw new ProviderError(provider, `Could not reach ${label}: ${(e as Error).message}`);
  }
  if ((res.status === 429 || res.status >= 500) && attempt < 2) {
    await new Promise((r) => setTimeout(r, 800 * (attempt + 1)));
    return request(provider, url, init, attempt + 1);
  }
  const text = await res.text();
  const body = text ? safeJson(text) : {};
  if (!res.ok) {
    const msg = body?.error?.message ?? body?.message ?? body?.errors?.[0]?.message ?? text.slice(0, 200) ?? res.statusText;
    if (res.status === 401 || res.status === 403) throw new ProviderError(provider, `${label} rejected the token. Check that it is valid and has access.`, res.status);
    throw new ProviderError(provider, `${label}: ${msg}`, res.status);
  }
  return body;
}

function safeJson(text: string) {
  try {
    return JSON.parse(text);
  } catch {
    return { message: text };
  }
}

export function hasBuildScript(files: Record<string, string>): boolean {
  try {
    return Boolean(JSON.parse(files["package.json"] ?? "{}").scripts?.build);
  } catch {
    return false;
  }
}

// ───────────────────────────── Vercel ─────────────────────────────

const VERCEL = "https://api.vercel.com";

const vercel: Provider = {
  id: "vercel",
  label: "Vercel",
  async verify(token) {
    const headers = { authorization: `Bearer ${token}` };
    try {
      const r = await request("vercel", `${VERCEL}/v2/user`, { headers });
      return { account: r.user?.username ?? r.user?.email ?? "Vercel account" };
    } catch (e) {
      // 401 means the token is unknown. Anything else ("User not found", 403) is usually a
      // team-scoped token, which can't read /v2/user but can list its team.
      if (!(e instanceof ProviderError) || e.status === undefined || e.status === 401) throw e;
      const r = await request("vercel", `${VERCEL}/v2/teams`, { headers }).catch((te) => {
        throw te instanceof ProviderError && (te.status === 401 || te.status === 403) ? te : e;
      });
      const team = r.teams?.[0];
      if (!team?.id) throw e;
      return { account: team.slug ?? team.name ?? "Vercel team", teamId: team.id as string };
    }
  },
  async deploy({ token, name, files, staticHtml, env, existingId, teamId }) {
    const headers = { authorization: `Bearer ${token}`, "content-type": "application/json" };
    const buildRemotely = hasBuildScript(files);
    // Team-scoped tokens must name the team on every call, or Vercel looks in the personal account.
    const url = (path: string) => `${VERCEL}${path}${teamId ? `${path.includes("?") ? "&" : "?"}teamId=${encodeURIComponent(teamId)}` : ""}`;

    // 1) Project (create once; reuse afterwards).
    let projectId = existingId;
    if (!projectId) {
      const p = await request("vercel", url("/v11/projects"), {
        method: "POST",
        headers,
        body: JSON.stringify({ name }),
      }).catch(async (e) => {
        // Name already taken in this account → reuse it.
        if (e instanceof ProviderError && e.status === 409) return request("vercel", url(`/v9/projects/${name}`), { headers });
        throw e;
      });
      projectId = p.id as string;
    }

    // 2) Environment variables (upsert, all environments).
    const entries = Object.entries(env);
    if (entries.length) {
      await request("vercel", url(`/v10/projects/${projectId}/env?upsert=true`), {
        method: "POST",
        headers,
        body: JSON.stringify(
          entries.map(([key, value]) => ({ key, value, type: "encrypted", target: ["production", "preview", "development"] })),
        ),
      });
    }

    // 3) Deployment: source build when the project has a build script, else the static build.
    const upload = buildRemotely
      ? Object.entries(files).map(([file, data]) => ({ file, data }))
      : [{ file: "index.html", data: staticHtml }];
    const d = await request("vercel", url("/v13/deployments"), {
      method: "POST",
      headers,
      body: JSON.stringify({ name, project: projectId, target: "production", files: upload, projectSettings: buildRemotely ? undefined : { framework: null } }),
    });
    const host = d.alias?.[0] ?? `${name}.vercel.app`;
    return {
      url: `https://${host}`,
      dashboardUrl: `https://vercel.com/dashboard`,
      providerProjectId: projectId,
      mode: buildRemotely ? "source" : "static",
      note: buildRemotely ? "Vercel is building your app. It's usually live within a minute." : undefined,
    };
  },
};

// ───────────────────────────── Netlify ─────────────────────────────

const NETLIFY = "https://api.netlify.com/api/v1";

const netlify: Provider = {
  id: "netlify",
  label: "Netlify",
  async verify(token) {
    const r = await request("netlify", `${NETLIFY}/user`, { headers: { authorization: `Bearer ${token}` } });
    return { account: r.email ?? r.full_name ?? "Netlify account" };
  },
  async deploy({ token, name, staticHtml, env, existingId }) {
    const auth = { authorization: `Bearer ${token}` };
    let siteId = existingId;
    let site: any;
    if (siteId) {
      site = await request("netlify", `${NETLIFY}/sites/${siteId}`, { headers: auth });
    } else {
      site = await request("netlify", `${NETLIFY}/sites`, {
        method: "POST",
        headers: { ...auth, "content-type": "application/json" },
        body: JSON.stringify({ name }),
      });
      siteId = site.id as string;
    }
    const entries = Object.entries(env);
    if (entries.length && site.account_slug) {
      // Netlify env vars live on the account, scoped to the site.
      for (const [key, value] of entries) {
        await request("netlify", `${NETLIFY}/accounts/${site.account_slug}/env/${encodeURIComponent(key)}?site_id=${siteId}`, {
          method: "PATCH",
          headers: { ...auth, "content-type": "application/json" },
          body: JSON.stringify({ context: "all", value }),
        }).catch(async (e) => {
          if (!(e instanceof ProviderError) || e.status !== 404) throw e;
          await request("netlify", `${NETLIFY}/accounts/${site.account_slug}/env?site_id=${siteId}`, {
            method: "POST",
            headers: { ...auth, "content-type": "application/json" },
            body: JSON.stringify([{ key, values: [{ context: "all", value }] }]),
          });
        });
      }
    }
    const zip = zipSync({ "index.html": strToU8(staticHtml) });
    await request("netlify", `${NETLIFY}/sites/${siteId}/deploys`, {
      method: "POST",
      headers: { ...auth, "content-type": "application/zip" },
      body: zip,
    });
    return {
      url: site.ssl_url ?? site.url,
      dashboardUrl: site.admin_url ?? "https://app.netlify.com",
      providerProjectId: siteId!,
      mode: "static",
    };
  },
};

// ───────────────────────────── Railway ─────────────────────────────

const RAILWAY = "https://backboard.railway.com/graphql/v2";

const RAILWAY_REJECTED = "Railway rejected the token. Check that it is valid and has access.";

/** Account and workspace tokens use Bearer; project tokens use their own header. */
async function railway(token: string, query: string, variables: Record<string, unknown> = {}, kind: "bearer" | "project" = "bearer") {
  const auth: Record<string, string> = kind === "project" ? { "project-access-token": token } : { authorization: `Bearer ${token}` };
  const r = await request("railway", RAILWAY, {
    method: "POST",
    headers: { ...auth, "content-type": "application/json" },
    body: JSON.stringify({ query, variables }),
  });
  // Authorization failures come back as HTTP 200 with "Not Authorized" in errors.
  if (r.errors?.length) {
    const msg = String(r.errors[0].message ?? "Railway error");
    if (/not authorized|unauthorized/i.test(msg)) throw new ProviderError("railway", RAILWAY_REJECTED, 401);
    throw new ProviderError("railway", `Railway: ${msg}`);
  }
  return r.data;
}

const isRejected = (e: unknown) => e instanceof ProviderError && (e.status === 401 || e.status === 403);

/**
 * Railway runs backends from a Git repository or a container image; its public API has no
 * file upload. Codaq creates the project, the service and all variables, so the only step
 * left is connecting the repository in Railway (or via Codaq's GitHub sync once enabled).
 */
const railwayProvider: Provider = {
  id: "railway",
  label: "Railway",
  async verify(token) {
    // Account token ("No workspace"): the only kind that resolves `me`.
    try {
      const d = await railway(token, "query { me { email name } }");
      return { account: d.me?.email ?? d.me?.name ?? "Railway account" };
    } catch (e) {
      if (!isRejected(e)) throw e;
    }
    // Workspace token: has no user, but apiToken lists the workspace it belongs to.
    try {
      const d = await railway(token, "query { apiToken { workspaces { id name } } }");
      const ws = d.apiToken?.workspaces?.[0];
      if (ws?.id) return { account: ws.name ?? "Railway workspace", teamId: ws.id as string };
    } catch (e) {
      if (!isRejected(e)) throw e;
    }
    // Project token: valid, but scoped to one environment, so it can't create projects.
    const isProjectToken = await railway(token, "query { projectToken { projectId environmentId } }", {}, "project").then(
      (d) => Boolean(d.projectToken?.projectId),
      () => false,
    );
    if (isProjectToken) throw new ProviderError("railway", "That's a project token. Create an account or workspace token at railway.com/account/tokens.", 401);
    throw new ProviderError("railway", RAILWAY_REJECTED, 401);
  },
  async deploy({ token, name, env, existingId, teamId }) {
    let projectId = existingId;
    let environmentId: string;
    let serviceId: string;
    if (!projectId) {
      // Workspace tokens must say which workspace the project goes in.
      const input = teamId ? { name, workspaceId: teamId } : { name };
      const created = await railway(token, "mutation($input: ProjectCreateInput!) { projectCreate(input: $input) { id environments { edges { node { id name } } } } }", { input });
      projectId = created.projectCreate.id as string;
      environmentId = created.projectCreate.environments.edges[0].node.id;
      const svc = await railway(token, "mutation($projectId: String!, $name: String!) { serviceCreate(input: { projectId: $projectId, name: $name }) { id } }", { projectId, name: "app" });
      serviceId = svc.serviceCreate.id;
    } else {
      const p = await railway(token, "query($id: String!) { project(id: $id) { environments { edges { node { id } } } services { edges { node { id } } } } }", { id: projectId });
      environmentId = p.project.environments.edges[0].node.id;
      serviceId = p.project.services.edges[0].node.id;
    }
    if (Object.keys(env).length) {
      await railway(
        token,
        "mutation($input: VariableCollectionUpsertInput!) { variableCollectionUpsert(input: $input) }",
        { input: { projectId, environmentId, serviceId, variables: env } },
      );
    }
    return {
      url: `https://railway.com/project/${projectId}`,
      dashboardUrl: `https://railway.com/project/${projectId}`,
      providerProjectId: projectId!,
      mode: "setup-only",
      note: "Project, service and variables are set up. Connect the service to your GitHub repository in Railway to start the first deploy.",
    };
  },
};

export const PROVIDERS: Record<ProviderId, Provider> = { vercel, netlify, railway: railwayProvider };

export function isProviderId(v: string): v is ProviderId {
  return v in PROVIDERS;
}

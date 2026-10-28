/**
 * Bring-your-own-cloud: users connect Vercel / Netlify / Railway with an API token and Codaq
 * deploys their project there, including environment variables.
 *
 *   GET    /integrations                        connected providers (never the token)
 *   PUT    /integrations/{provider}             { token } → verified with the provider, stored encrypted
 *   DELETE /integrations/{provider}
 *   POST   /integrations/{provider}/oauth/start     { origin, install? } → GitHub/GitLab sign-in URL
 *   POST   /integrations/{provider}/oauth/callback  { code, state } → connected (tokens stored encrypted)
 *   GET    /projects/{projectId}/env            required variables + which are set (values masked)
 *   PUT    /projects/{projectId}/env            { vars: { KEY: "value" | null } }  (null deletes)
 *   POST   /projects/{projectId}/deploy/{provider}   { html } → deploys, returns URL
 */
import { DeleteCommand, GetCommand, QueryCommand, PutCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { keys } from "@codaq/core";
import { z } from "zod";
import { projectWith } from "../lib/workspaces.js";
import { audit } from "../lib/audit.js";
import { recordActivity } from "../lib/activity.js";
import { decryptSecret, encryptSecret, maskSecret } from "../lib/crypto.js";
import { loadProjectEnv, MAX_VALUE, MAX_VARS, saveProjectEnv } from "../lib/project-env.js";
import { ddb, newId, nowIso, ttlIn } from "../lib/db.js";
import { env } from "../lib/env.js";
import { caller, liveCaller, handler, HttpError, json, parseBody, type AuthedEvent } from "../lib/http.js";
import { addStats, getProfile } from "../lib/ledger.js";
import { getFiles, getProject } from "../lib/projects.js";
import { assertNoMaliciousCode } from "../lib/security.js";
import { hit, HOUR, MINUTE } from "../lib/rate.js";
import { slugify } from "../deploy/slug.js";
import { isValidEnvKey, requiredEnvVars } from "../deploy/env-vars.js";
import { isProviderId, PROVIDERS, ProviderError, type ProviderId, type VerifyResult } from "../deploy/providers.js";
import { requireFeature } from "../lib/platform-config.js";
import { GIT_HOST_LABEL, GitHostError, isGitHost, verifyGitToken, type GitHost } from "../git/hosts.js";
import { completeAuthorization, startAuthorization } from "../lib/git-auth.js";
import { buildPublishArtifact, PublishValidationError, showsBadge, withBadge } from "./publish-build.js";
import { assertDeployable } from "../lib/deploy-gate.js";
import { FigmaError, verifyFigmaToken } from "../lib/figma.js";
import { capability } from "../lib/env.js";

const integrationKey = (sub: string, provider: ProviderId | GitHost | "figma") => ({ PK: `USER#${sub}`, SK: `INTEGRATION#${provider}` });

const OAuthStart = z.object({ origin: z.string().url().max(200), install: z.boolean().optional(), client: z.enum(["web", "mobile"]).optional() });
const OAuthCallback = z.object({ code: z.string().min(4).max(500), state: z.string().min(16).max(100) });
const TokenBody = z.object({ token: z.string().trim().min(10).max(500) });
const EnvBody = z.object({ vars: z.record(z.string(), z.string().max(MAX_VALUE).nullable()) });

export const main = handler(async (event: AuthedEvent) => {
  const me = await liveCaller(event);
  if ((await hit("DEPLOYAPI", me.sub, MINUTE)) > 60) throw new HttpError(429, "RATE_LIMITED");
  const params = event.pathParameters ?? {};
  const provider = params.provider;
  // GitHub/GitLab can be connected (for importing repositories) but aren't deploy targets.
  const gitHost = isGitHost(provider) && event.routeKey !== "POST /projects/{projectId}/deploy/{provider}";
  // Figma (design import): a token integration only, never a deploy target. Off unless enabled.
  const figma = provider === "figma" && capability("figmaImport") && (event.routeKey === "PUT /integrations/{provider}" || event.routeKey === "DELETE /integrations/{provider}");
  if (provider !== undefined && !isProviderId(provider) && !gitHost && !figma) throw new HttpError(404, "UNKNOWN_PROVIDER");

  switch (event.routeKey) {
    case "GET /integrations": {
      const res = await ddb.send(
        new QueryCommand({
          TableName: env.tableName,
          KeyConditionExpression: "PK = :pk AND begins_with(SK, :p)",
          ExpressionAttributeValues: { ":pk": `USER#${me.sub}`, ":p": "INTEGRATION#" },
        }),
      );
      return json(200, {
        connected: (res.Items ?? []).map((i) => ({ provider: i.provider, account: i.account, tokenHint: i.tokenHint, connectedAt: i.connectedAt, authType: i.authType ?? "token" })),
        available: [
          ...Object.values(PROVIDERS).map((p) => ({ id: p.id, label: p.label })),
          ...(["github", "gitlab"] as const).map((id) => ({ id, label: GIT_HOST_LABEL[id] })),
          ...(capability("figmaImport") ? [{ id: "figma", label: "Figma" }] : []),
        ],
      });
    }

    case "PUT /integrations/{provider}": {
      const { token } = parseBody(event, TokenBody);
      const p: { id: ProviderId | GitHost | "figma"; verify: (t: string) => Promise<VerifyResult> } = figma
        ? {
            id: "figma",
            verify: (t: string) =>
              verifyFigmaToken(t).catch((e) => {
                if (e instanceof FigmaError) throw new HttpError(e.status === 429 ? 429 : 400, e.code, e.message);
                throw e;
              }),
          }
        : gitHost
          ? { id: provider as GitHost, verify: (t: string) => verifyGitToken(provider as GitHost, t) }
          : PROVIDERS[provider as ProviderId];
      const { account, teamId } = await p.verify(token).catch(toHttp);
      await ddb.send(
        new PutCommand({
          TableName: env.tableName,
          Item: {
            ...integrationKey(me.sub, p.id),
            type: "INTEGRATION",
            provider: p.id,
            account,
            // Vercel team / Railway workspace the token is scoped to; deploys must target it.
            teamId,
            tokenHint: maskSecret(token),
            token: await encryptSecret(token, { sub: me.sub, provider: p.id }),
            connectedAt: nowIso(),
          },
        }),
      );
      await audit({ actor: me.sub, action: "INTEGRATION_CONNECT", target: p.id, details: { account } });
      return json(200, { provider: p.id, account, tokenHint: maskSecret(token) });
    }

    case "POST /integrations/{provider}/oauth/start": {
      if (!gitHost) throw new HttpError(404, "UNKNOWN_PROVIDER");
      const body = parseBody(event, OAuthStart);
      if ((await hit("OAUTHSTART", me.sub, HOUR)) > 30) throw new HttpError(429, "RATE_LIMITED");
      const r = await startAuthorization(me.sub, provider as GitHost, body.origin, body.client);
      // GitHub: the install page (choose repositories) carries the same one-time state.
      const url = body.install && r.installUrl ? `${r.installUrl}?state=${new URL(r.url).searchParams.get("state")}` : r.url;
      return json(200, { url });
    }

    case "POST /integrations/{provider}/oauth/callback": {
      if (!gitHost) throw new HttpError(404, "UNKNOWN_PROVIDER");
      const body = parseBody(event, OAuthCallback);
      const { account } = await completeAuthorization(me.sub, provider as GitHost, body.code, body.state);
      await audit({ actor: me.sub, action: "INTEGRATION_CONNECT", target: provider, details: { account, method: "oauth" } });
      return json(200, { provider, account, authType: "oauth" });
    }

    case "DELETE /integrations/{provider}": {
      await ddb.send(new DeleteCommand({ TableName: env.tableName, Key: integrationKey(me.sub, provider as ProviderId | GitHost | "figma") }));
      await audit({ actor: me.sub, action: "INTEGRATION_DISCONNECT", target: provider });
      return json(200, { ok: true });
    }

    case "GET /projects/{projectId}/env": {
      const projectId = params.projectId!;
      const { ownerSub: owner } = await projectWith(me.sub, projectId, "secrets");
      const [files, stored] = await Promise.all([getFiles(owner, projectId), loadProjectEnv(owner, projectId)]);
      const required = requiredEnvVars(files);
      const keysSet = new Set([...required.map((r) => r.key), ...Object.keys(stored)]);
      return json(200, {
        vars: [...keysSet].sort().map((key) => ({
          key,
          required: required.some((r) => r.key === key),
          hint: required.find((r) => r.key === key)?.hint,
          set: key in stored,
          managed: key.startsWith("CODAQ_"),
          preview: key in stored ? maskSecret(stored[key]!) : undefined,
        })),
      });
    }

    case "PUT /projects/{projectId}/env": {
      const projectId = params.projectId!;
      const { ownerSub: owner } = await projectWith(me.sub, projectId, "secrets");
      const { vars } = parseBody(event, EnvBody);
      const current = await loadProjectEnv(owner, projectId);
      for (const [key, value] of Object.entries(vars)) {
        if (!isValidEnvKey(key)) throw new HttpError(400, "INVALID_KEY", `"${key}" is not a valid variable name (use UPPER_SNAKE_CASE).`);
        // CODAQ_* are Codaq's own (the managed database connection): changing them would cut the app off.
        if (key.startsWith("CODAQ_")) throw new HttpError(400, "RESERVED_KEY", `${key} is managed by Codaq and can't be changed here.`);
        if (value === null) delete current[key];
        else current[key] = value;
      }
      if (Object.keys(current).length > MAX_VARS) throw new HttpError(400, "TOO_MANY_VARS");
      await saveProjectEnv(owner, projectId, current);
      if (owner !== me.sub) await audit({ actor: me.sub, action: "PROJECT_ENV_SET", target: projectId, details: { keys: Object.keys(vars), owner } });
      return json(200, { keys: Object.keys(current) });
    }

    case "POST /projects/{projectId}/deploy/{provider}": {
      const projectId = params.projectId!;
      if ((await hit("DEPLOY", me.sub, HOUR)) > 20) throw new HttpError(429, "RATE_LIMITED", "Too many deploys. Try again later.");
      // The owner or a workspace admin. It deploys to the OWNER's connected host account.
      const { ownerSub: owner } = await projectWith(me.sub, projectId, "publish");
      const profile = await getProfile(owner);
      if (!profile || profile.status !== "ACTIVE") throw new HttpError(403, "ACCOUNT_BLOCKED");
      await requireFeature("deploy");
      const project = await getProject(owner, projectId);
      const p = PROVIDERS[provider as ProviderId];

      const integration = (await ddb.send(new GetCommand({ TableName: env.tableName, Key: integrationKey(owner, p.id) }))).Item;
      if (!integration) throw new HttpError(400, "NOT_CONNECTED", owner === me.sub ? `Connect your ${p.label} account first.` : `The workspace owner needs to connect their ${p.label} account first.`);
      const token = await decryptSecret(String(integration.token), { sub: owner, provider: p.id });

      const [rawFiles, vars] = await Promise.all([getFiles(owner, projectId), loadProjectEnv(owner, projectId)]);
      await assertNoMaliciousCode(me.sub, projectId, rawFiles, "deploy");
      // The badge goes with the app wherever it is hosted (also into source builds on Vercel).
      const badgeOn = showsBadge(profile.plan, project as { hideBadge?: boolean });
      const files = badgeOn && rawFiles["index.html"] ? { ...rawFiles, "index.html": withBadge(rawFiles["index.html"]) } : rawFiles;
      // Build the static artifact on the server from saved files — never trust client HTML.
      let html: string;
      try {
        html = buildPublishArtifact(files, { badge: badgeOn }).html;
      } catch (e) {
        if (e instanceof PublishValidationError) throw new HttpError(400, e.code, `${e.message}${e.details.length ? ` (${e.details.slice(0, 3).join("; ")})` : ""}`);
        throw e;
      }
      const missing = requiredEnvVars(files).filter((r) => r.source === ".env.example" && !(r.key in vars)).map((r) => r.key);
      if (missing.length) throw new HttpError(400, "MISSING_ENV", `Set these variables before deploying: ${missing.join(", ")}`);
      // Security gate on the files being shipped (servers included): Critical/High findings block.
      await assertDeployable(owner, projectId, project.version, rawFiles);

      const deployments = ((project as unknown as { deployments?: Record<string, { providerProjectId: string }> }).deployments ?? {}) as Record<string, { providerProjectId: string }>;
      const result = await p
        .deploy({
          token,
          name: `${slugify(project.name)}-${projectId.slice(0, 6)}`,
          files,
          staticHtml: html,
          env: vars,
          existingId: deployments[p.id]?.providerProjectId,
          teamId: integration.teamId ? String(integration.teamId) : undefined,
        })
        .catch(async (e: unknown) => {
          await recordDeploy(owner, projectId, project.name, p.id, { status: "FAILED", error: String((e as Error).message ?? e).slice(0, 500) });
          return toHttp(e);
        });
      await recordDeploy(owner, projectId, project.name, p.id, { status: "SUCCEEDED", url: result.url, mode: result.mode });

      await ddb.send(
        new UpdateCommand({
          TableName: env.tableName,
          Key: keys.project(owner, projectId),
          UpdateExpression: "SET deployments = if_not_exists(deployments, :empty)",
          ExpressionAttributeValues: { ":empty": {} },
        }),
      );
      await ddb.send(
        new UpdateCommand({
          TableName: env.tableName,
          Key: keys.project(owner, projectId),
          UpdateExpression: "SET deployments.#p = :d",
          ExpressionAttributeNames: { "#p": p.id },
          ExpressionAttributeValues: { ":d": { ...result, deployedAt: nowIso() } },
        }),
      );
      await audit({ actor: me.sub, action: "EXTERNAL_DEPLOY", target: projectId, details: { provider: p.id, url: result.url, mode: result.mode, ...(owner !== me.sub ? { owner } : {}) } });
      await recordActivity({ sub: me.sub, kind: "deployed", projectId, projectName: project.name, detail: p.id });
      return json(200, result);
    }

    default:
      throw new HttpError(404, "NOT_FOUND");
  }
});

/** One item per deploy attempt, success or failure, listed globally in the staff console. */
async function recordDeploy(sub: string, projectId: string, projectName: string, provider: string, outcome: Record<string, unknown>) {
  const iso = nowIso();
  const id = newId();
  await ddb
    .send(
      new PutCommand({
        TableName: env.tableName,
        Item: {
          ...keys.deployment(projectId, iso, id),
          GSI2PK: "DEPLOYS",
          GSI2SK: `${iso}#${id}`,
          type: "DEPLOYMENT",
          sub,
          projectId,
          projectName,
          provider,
          createdAt: iso,
          ttl: ttlIn(365 * 86400),
          ...outcome,
        },
      }),
    )
    .catch((e) => console.error("deploy record failed", e));
  await addStats({ deploys: 1, [`deploys_${String(outcome.status).toLowerCase()}`]: 1 });
}

function toHttp(e: unknown): never {
  // A rejected token (401/403 from the provider) is the user's input, not an outage.
  if (e instanceof GitHostError) {
    const rejected = e.status === 401 || e.status === 403;
    throw new HttpError(rejected ? 400 : 502, rejected ? "TOKEN_REJECTED" : "PROVIDER_ERROR", e.message);
  }
  if (e instanceof ProviderError) {
    const rejected = e.status === 401 || e.status === 403;
    throw new HttpError(rejected ? 400 : 502, rejected ? "TOKEN_REJECTED" : "PROVIDER_ERROR", e.message);
  }
  throw e;
}

/**
 * Connecting GitHub and GitLab accounts by signing in (OAuth), the way Kiro does, instead of
 * pasting a token. Codaq's GitHub App and GitLab application credentials live in the app secret.
 *
 *  - GitHub: a GitHub App (user-to-server tokens, 8 h, refreshable). The customer also installs the
 *    app on the accounts/repositories Codaq may use; tokens only reach those repositories.
 *  - GitLab: an OAuth application (2 h tokens, refreshable), scopes api + read_user.
 *
 * Tokens are stored encrypted (KMS, bound to the user and provider) and refreshed on use. Accounts
 * connected with a pasted token keep working.
 */
import { randomBytes } from "node:crypto";
import { DeleteCommand, GetCommand, PutCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import type { GitHost } from "@codaq/core";
import { decryptSecret, encryptSecret } from "./crypto.js";
import { ddb, nowIso } from "./db.js";
import { env } from "./env.js";
import { HttpError } from "./http.js";
import { appSecret } from "./secrets.js";

const TIMEOUT_MS = 15_000;
const STATE_TTL_S = 15 * 60;
/** Refresh a little before the token actually expires. */
const REFRESH_EARLY_MS = 5 * 60_000;

export const integrationKey = (sub: string, host: GitHost) => ({ PK: `USER#${sub}`, SK: `INTEGRATION#${host}` });
const stateKey = (state: string) => ({ PK: `OAUTHSTATE#${state}`, SK: "STATE" });

interface OAuthApp {
  clientId: string;
  clientSecret: string;
  /** GitHub App URL name, for the install page. */
  slug?: string;
}

export async function oauthApp(host: GitHost): Promise<OAuthApp | null> {
  const s = (await appSecret()) as unknown as Record<string, string | undefined>;
  if (host === "github") return s.githubClientId && s.githubClientSecret ? { clientId: s.githubClientId, clientSecret: s.githubClientSecret, slug: s.githubAppSlug } : null;
  return s.gitlabClientId && s.gitlabClientSecret ? { clientId: s.gitlabClientId, clientSecret: s.gitlabClientSecret } : null;
}

/** The callback page on the site the customer is using. Only Codaq's own sites are accepted. */
export function callbackUrl(host: GitHost, origin: string | undefined): string {
  const allowed = new Set([...env.allowedOrigins, env.publicSiteUrl].map((o) => o.replace(/\/$/, "")));
  const o = (origin ?? "").replace(/\/$/, "");
  if (!allowed.has(o)) throw new HttpError(400, "BAD_ORIGIN", "Connect from the Codaq site.");
  return `${o}/integrations/${host}/callback`;
}

/**
 * Sign-ins started in the mobile app: the provider still returns to the site's callback page (the
 * only redirect registered with GitHub/GitLab), which sees this prefix and hands code + state to
 * the app (codaq://oauth-return) instead of finishing in the browser. The state stays one-time and
 * bound to the user, so a code that reaches another app can't be redeemed without their session.
 */
export const MOBILE_STATE_PREFIX = "m.";

/** Starts a connection: a one-time state bound to this user, and the provider's sign-in URL. */
export async function startAuthorization(sub: string, host: GitHost, origin: string | undefined, client: "web" | "mobile" = "web"): Promise<{ url: string; installUrl?: string }> {
  const app = await oauthApp(host);
  if (!app) throw new HttpError(503, "NOT_CONFIGURED", `Connecting ${host === "github" ? "GitHub" : "GitLab"} isn't set up yet.`);
  const redirectUri = callbackUrl(host, origin);
  const state = `${client === "mobile" ? MOBILE_STATE_PREFIX : ""}${randomBytes(24).toString("base64url")}`;
  await ddb.send(
    new PutCommand({
      TableName: env.tableName,
      Item: { ...stateKey(state), sub, host, redirectUri, createdAt: nowIso(), ttl: Math.floor(Date.now() / 1000) + STATE_TTL_S },
    }),
  );
  if (host === "github") {
    const q = new URLSearchParams({ client_id: app.clientId, redirect_uri: redirectUri, state });
    return { url: `https://github.com/login/oauth/authorize?${q}`, installUrl: app.slug ? `https://github.com/apps/${app.slug}/installations/new` : undefined };
  }
  const q = new URLSearchParams({ client_id: app.clientId, redirect_uri: redirectUri, response_type: "code", state, scope: "api read_user" });
  return { url: `https://gitlab.com/oauth/authorize?${q}` };
}

interface TokenSet {
  accessToken: string;
  refreshToken?: string;
  /** ms epoch; undefined = doesn't expire. */
  expiresAt?: number;
}

async function tokenRequest(host: GitHost, body: Record<string, string>): Promise<TokenSet> {
  const url = host === "github" ? "https://github.com/login/oauth/access_token" : "https://gitlab.com/oauth/token";
  let res: Response;
  try {
    res = await fetch(url, {
      method: "POST",
      headers: { accept: "application/json", "content-type": "application/x-www-form-urlencoded", "user-agent": "Codaq" },
      body: new URLSearchParams(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    throw new HttpError(504, "GIT_HOST_ERROR", "The sign-in service didn't respond. Try again.");
  }
  const j = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok || j.error || typeof j.access_token !== "string") {
    console.warn("oauth token error", { host, status: res.status, error: j.error, description: j.error_description });
    throw new HttpError(400, "OAUTH_FAILED", "The sign-in didn't complete. Try connecting again.");
  }
  const expiresIn = Number(j.expires_in);
  return { accessToken: j.access_token, refreshToken: typeof j.refresh_token === "string" ? j.refresh_token : undefined, expiresAt: Number.isFinite(expiresIn) && expiresIn > 0 ? Date.now() + expiresIn * 1000 : undefined };
}

async function saveTokens(sub: string, host: GitHost, t: TokenSet, account?: string): Promise<void> {
  const blob = await encryptSecret(JSON.stringify(t), { sub, provider: host });
  if (account !== undefined) {
    await ddb.send(
      new PutCommand({
        TableName: env.tableName,
        Item: { ...integrationKey(sub, host), type: "INTEGRATION", provider: host, authType: "oauth", account, tokenHint: "signed in", oauth: blob, connectedAt: nowIso() },
      }),
    );
    return;
  }
  await ddb.send(new UpdateCommand({ TableName: env.tableName, Key: integrationKey(sub, host), UpdateExpression: "SET oauth = :o", ExpressionAttributeValues: { ":o": blob } }));
}

/** Finishes a connection: checks the state belongs to this user, trades the code for tokens. */
export async function completeAuthorization(sub: string, host: GitHost, code: string, state: string): Promise<{ account: string }> {
  const s = (await ddb.send(new GetCommand({ TableName: env.tableName, Key: stateKey(state) }))).Item;
  // One use only, whatever happens next.
  await ddb.send(new DeleteCommand({ TableName: env.tableName, Key: stateKey(state) })).catch(() => undefined);
  if (!s || s.sub !== sub || s.host !== host || Number(s.ttl) * 1000 < Date.now()) throw new HttpError(400, "BAD_STATE", "This sign-in link has expired. Start connecting again.");
  const app = await oauthApp(host);
  if (!app) throw new HttpError(503, "NOT_CONFIGURED");
  const tokens = await tokenRequest(host, {
    client_id: app.clientId,
    client_secret: app.clientSecret,
    code,
    redirect_uri: String(s.redirectUri),
    ...(host === "gitlab" ? { grant_type: "authorization_code" } : {}),
  });
  const account = await whoAmI(host, tokens.accessToken);
  await saveTokens(sub, host, tokens, account);
  return { account };
}

async function whoAmI(host: GitHost, token: string): Promise<string> {
  const url = host === "github" ? "https://api.github.com/user" : "https://gitlab.com/api/v4/user";
  const res = await fetch(url, { headers: { authorization: `Bearer ${token}`, "user-agent": "Codaq", accept: "application/json" }, signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!res.ok) throw new HttpError(400, "OAUTH_FAILED", "Couldn't read your account after signing in. Try again.");
  const u = (await res.json()) as { login?: string; username?: string; name?: string };
  return u.login ?? u.username ?? u.name ?? (host === "github" ? "GitHub account" : "GitLab account");
}

export interface GitCredential {
  token: string;
  /** "oauth" = signed in through Codaq's app; "token" = a pasted personal access token. */
  kind: "oauth" | "token";
  account?: string;
}

/** The user's working token for a host (refreshed when needed), or undefined when not connected. */
export async function gitCredential(sub: string, host: GitHost): Promise<GitCredential | undefined> {
  const item = (await ddb.send(new GetCommand({ TableName: env.tableName, Key: integrationKey(sub, host) }))).Item;
  if (!item) return undefined;
  if (item.authType !== "oauth") {
    return item.token ? { token: await decryptSecret(String(item.token), { sub, provider: host }), kind: "token", account: item.account } : undefined;
  }
  let t = JSON.parse(await decryptSecret(String(item.oauth), { sub, provider: host })) as TokenSet;
  if (t.expiresAt && t.expiresAt - REFRESH_EARLY_MS < Date.now()) {
    if (!t.refreshToken) throw new HttpError(400, "TOKEN_REJECTED", `Your ${host === "github" ? "GitHub" : "GitLab"} sign-in expired. Connect it again.`);
    const app = await oauthApp(host);
    if (!app) throw new HttpError(503, "NOT_CONFIGURED");
    t = await tokenRequest(host, { client_id: app.clientId, client_secret: app.clientSecret, grant_type: "refresh_token", refresh_token: t.refreshToken }).catch(() => {
      throw new HttpError(400, "TOKEN_REJECTED", `Your ${host === "github" ? "GitHub" : "GitLab"} sign-in expired. Connect it again.`);
    });
    await saveTokens(sub, host, t);
  }
  return { token: t.accessToken, kind: "oauth", account: item.account };
}

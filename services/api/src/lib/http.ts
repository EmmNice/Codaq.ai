import { gzipSync } from "node:zlib";
import type { APIGatewayProxyEventV2, APIGatewayProxyEventV2WithJWTAuthorizer, APIGatewayProxyResultV2 } from "aws-lambda";
import { z } from "zod";

export type AuthedEvent = APIGatewayProxyEventV2WithJWTAuthorizer;

export class HttpError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message?: string,
    public readonly details?: unknown,
  ) {
    super(message ?? code);
  }
}

export function json(status: number, body: unknown, headers: Record<string, string> = {}): APIGatewayProxyResultV2 {
  return {
    statusCode: status,
    headers: { "content-type": "application/json", "cache-control": "no-store", ...headers },
    body: JSON.stringify(body),
  };
}

export function parseBody<T extends z.ZodType>(event: APIGatewayProxyEventV2, schema: T): z.infer<T> {
  let raw: unknown = {};
  if (event.body) {
    if (event.body.length > 512_000) throw new HttpError(413, "PAYLOAD_TOO_LARGE");
    try {
      raw = JSON.parse(event.isBase64Encoded ? Buffer.from(event.body, "base64").toString() : event.body);
    } catch {
      throw new HttpError(400, "INVALID_JSON");
    }
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) throw new HttpError(400, "VALIDATION_ERROR", "Invalid request", z.treeifyError(parsed.error));
  return parsed.data;
}

export interface Caller {
  sub: string;
  email: string;
}

export function caller(event: AuthedEvent): Caller {
  const claims = event.requestContext.authorizer?.jwt?.claims ?? {};
  const sub = String(claims.sub ?? "");
  if (!sub) throw new HttpError(401, "UNAUTHORIZED");
  return { sub, email: String(claims.email ?? "") };
}

/**
 * The caller, refused when their account is closed (pending deletion) or banned. ID tokens stay
 * valid for up to an hour after sign-in is disabled, so every customer API checks the account
 * itself, not just the token. `allowClosed` lets GET /me report the state to the UI.
 */
export async function liveCaller(event: AuthedEvent, opts: { allowClosed?: boolean } = {}): Promise<Caller> {
  const me = caller(event);
  if (opts.allowClosed) return me;
  const { ddb } = await import("./db.js");
  const { GetCommand } = await import("@aws-sdk/lib-dynamodb");
  const { env } = await import("./env.js");
  const p = (
    await ddb.send(
      new GetCommand({
        TableName: env.tableName,
        Key: { PK: `USER#${me.sub}`, SK: "PROFILE" },
        ProjectionExpression: "#s, restrictionLevel, restrictedUntil",
        ExpressionAttributeNames: { "#s": "status" },
      }),
    )
  ).Item;
  if (p?.status === "PENDING_DELETION") throw new HttpError(403, "ACCOUNT_CLOSED", "This account has been closed. Contact support within 14 days of closing it if you want it back.");
  if (p?.status === "BANNED") throw new HttpError(403, "ACCOUNT_BLOCKED", "This account has been closed by Codaq. Contact support.");
  const blocked = writeBlock(p, event);
  if (blocked) throw blocked;
  return me;
}

/**
 * Suspended / flagged / restricted accounts keep read access (view and export their work), and can
 * still reach support, appeal, manage notifications and close their account. Everything that
 * spends, publishes, deploys or pays is refused with a clear message. Throttled accounts aren't
 * refused here (the ledger limits them to one task at a time).
 */
const ALWAYS_ALLOWED_WRITES = [
  /^\/support(\/|$)/,
  /^\/contact$/,
  /^\/assistant\/(chat|handoff)$/,
  /^\/me\/appeal$/,
  /^\/me\/exports$/,
  /^\/me(\/onboarding)?$/,
  /^\/notifications\//,
  // Never trap a customer into paying: cancelling and removing a card always work.
  /^\/billing\/(cancel|card\/remove)$/,
  /^\/projects\/[^/]+\/runs\/[^/]+\/stop$/,
];

export function writeBlock(p: { status?: string; restrictionLevel?: string; restrictedUntil?: string } | undefined, event: APIGatewayProxyEventV2): HttpError | null {
  const method = event.requestContext?.http?.method ?? "GET";
  if (method === "GET" || method === "HEAD" || method === "OPTIONS") return null;
  const path = event.rawPath ?? "";
  // Removing your own things (projects, keys, integrations, the account) is always allowed.
  if (method === "DELETE" || ALWAYS_ALLOWED_WRITES.some((re) => re.test(path))) return null;
  if (p?.status === "SUSPENDED") return new HttpError(403, "ACCOUNT_SUSPENDED", "Your account is suspended. You can still view and export your work. Contact support if you think this is a mistake.");
  if (p?.status === "FLAGGED_FOR_FRAUD")
    return new HttpError(403, "ACCOUNT_UNDER_REVIEW", "Your account is being reviewed by our team, so new tasks, publishing and payments are paused. You can still view and export your work, or contact support.");
  if (p?.restrictionLevel === "restricted" && p.restrictedUntil && Date.parse(p.restrictedUntil) > Date.now())
    return new HttpError(403, "ACCOUNT_RESTRICTED", `Some activity on your account needs a quick review, so new tasks, publishing and payments are paused until ${p.restrictedUntil.slice(0, 16).replace("T", " ")} UTC or until our team clears it. You can still view and export your work. If this is a mistake, appeal from Settings or contact support.`, { until: p.restrictedUntil, appeal: "/me/appeal" });
  return null;
}

/** Wraps a handler with uniform error handling; internal errors never leak details. */
export function handler<E extends APIGatewayProxyEventV2>(fn: (event: E) => Promise<APIGatewayProxyResultV2>) {
  return async (event: E): Promise<APIGatewayProxyResultV2> => {
    try {
      return compress(event, await fn(event));
    } catch (err) {
      if (err instanceof HttpError) {
        if (err.status === 404 || (err.status === 403 && err.code === "FORBIDDEN")) await noteDenial(event).catch(() => undefined);
        return json(err.status, { error: err.code, message: err.message, details: err.details });
      }
      console.error("Unhandled error", { path: event.rawPath, name: (err as Error)?.name, message: (err as Error)?.message, stack: (err as Error)?.stack });
      return json(500, { error: "INTERNAL", message: "Something went wrong" });
    }
  };
}

/**
 * Gzip JSON responses over 1.4 KB when the client accepts it (browsers and the mobile app do):
 * project files and lists shrink 4-8×, which matters most on 2G/3G. API Gateway HTTP APIs don't
 * compress by themselves.
 */
export function compress(event: APIGatewayProxyEventV2, res: APIGatewayProxyResultV2): APIGatewayProxyResultV2 {
  if (typeof res !== "object" || res === null || typeof res.body !== "string" || res.isBase64Encoded || res.body.length < 1400) return res;
  const accept = String(event.headers?.["accept-encoding"] ?? "");
  if (!/\bgzip\b/i.test(accept)) return res;
  const headers = { ...(res.headers ?? {}) } as Record<string, string | number | boolean>;
  if (Object.keys(headers).some((h) => h.toLowerCase() === "content-encoding")) return res;
  const body = gzipSync(Buffer.from(res.body), { level: 6 }).toString("base64");
  return { ...res, body, isBase64Encoded: true, headers: { ...headers, "content-encoding": "gzip", vary: "accept-encoding" } };
}

export function clientIp(event: APIGatewayProxyEventV2): string {
  return event.requestContext.http.sourceIp;
}

/**
 * Cross-tenant probing: many "not found / forbidden" answers on resource paths for one signed-in
 * account in an hour (e.g. walking other customers' project IDs). One signal when the hourly
 * count crosses the policy limit. Normal use (a deleted project, a stale link) never gets close.
 */
export async function noteDenial(event: APIGatewayProxyEventV2): Promise<void> {
  const sub = (event as AuthedEvent).requestContext?.authorizer?.jwt?.claims?.sub;
  if (!sub || !/^\/(projects|workspaces|deployments|runs|exports|me\/exports)\//.test(event.rawPath ?? "")) return;
  await countDenial(String(sub), event.rawPath);
}

export async function countDenial(sub: string, path: string): Promise<void> {
  const [{ hit, HOUR }, { securityPolicy, signal }] = await Promise.all([import("./rate.js"), import("./security.js")]);
  const n = await hit("XTENANT", sub, HOUR);
  const limit = (await securityPolicy()).usage.crossTenantDenialsPerHour;
  if (n === limit + 1) await signal({ kind: "cross_tenant_probe", sub, note: `${n} denied resource requests in an hour (last: ${path.slice(0, 80)})` });
}

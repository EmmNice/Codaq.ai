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
  const p = (await ddb.send(new GetCommand({ TableName: env.tableName, Key: { PK: `USER#${me.sub}`, SK: "PROFILE" }, ProjectionExpression: "#s", ExpressionAttributeNames: { "#s": "status" } }))).Item;
  if (p?.status === "PENDING_DELETION") throw new HttpError(403, "ACCOUNT_CLOSED", "This account has been closed. Contact support within 14 days of closing it if you want it back.");
  if (p?.status === "BANNED") throw new HttpError(403, "ACCOUNT_BLOCKED", "This account has been closed by Codaq. Contact support.");
  return me;
}

/** Wraps a handler with uniform error handling; internal errors never leak details. */
export function handler<E extends APIGatewayProxyEventV2>(fn: (event: E) => Promise<APIGatewayProxyResultV2>) {
  return async (event: E): Promise<APIGatewayProxyResultV2> => {
    try {
      return await fn(event);
    } catch (err) {
      if (err instanceof HttpError) {
        return json(err.status, { error: err.code, message: err.message, details: err.details });
      }
      console.error("Unhandled error", { path: event.rawPath, err });
      return json(500, { error: "INTERNAL", message: "Something went wrong" });
    }
  };
}

export function clientIp(event: APIGatewayProxyEventV2): string {
  return event.requestContext.http.sourceIp;
}

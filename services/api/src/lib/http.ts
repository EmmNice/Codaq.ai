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
  isAdmin: boolean;
}

export function caller(event: AuthedEvent): Caller {
  const claims = event.requestContext.authorizer?.jwt?.claims ?? {};
  const sub = String(claims.sub ?? "");
  if (!sub) throw new HttpError(401, "UNAUTHORIZED");
  const groupsRaw = claims["cognito:groups"];
  const groups = Array.isArray(groupsRaw) ? groupsRaw.map(String) : String(groupsRaw ?? "").replace(/[[\]]/g, "").split(/[ ,]+/);
  return { sub, email: String(claims.email ?? ""), isAdmin: groups.includes("ADMIN") };
}

export function requireAdmin(event: AuthedEvent): Caller {
  const c = caller(event);
  if (!c.isAdmin) throw new HttpError(403, "FORBIDDEN");
  return c;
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

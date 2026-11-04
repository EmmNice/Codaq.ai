/**
 * Public token broker for Codaq-managed app databases (capability "appDatabases").
 * POST /db/token { projectId, secret } → a 15-minute IAM auth token for that project's database.
 * Called by users' own backends (Codaq workspace, Vercel/Railway/…), so it is unauthenticated by
 * design and protected by the per-project secret (hash compared in constant time) + rate limits.
 */
import type { APIGatewayProxyEventV2 } from "aws-lambda";
import { z } from "zod";
import { DatabaseSuspendedError, issueDbToken } from "../lib/app-db.js";
import { clientIp, handler, HttpError, json, parseBody } from "../lib/http.js";
import { hit, MINUTE } from "../lib/rate.js";

const Body = z.object({ projectId: z.string().regex(/^[\w-]{1,64}$/), secret: z.string().min(20).max(200), host: z.string().max(200).optional() });

export const main = handler(async (event: APIGatewayProxyEventV2) => {
  const ip = clientIp(event);
  // Healthy pools ask about every 14 minutes per connection; this only stops guessing and abuse.
  if ((await hit("DBTOKEN_IP", ip, MINUTE)) > 60) throw new HttpError(429, "RATE_LIMITED");
  const { projectId, secret, host } = parseBody(event, Body);
  if ((await hit("DBTOKEN_PROJECT", projectId, MINUTE)) > 120) throw new HttpError(429, "RATE_LIMITED");
  const token = await issueDbToken(projectId, secret, host).catch((e) => {
    if (e instanceof DatabaseSuspendedError) throw new HttpError(402, "DATABASE_SUSPENDED", e.message);
    throw e;
  });
  if (!token) {
    await hit("DBTOKEN_FAIL", ip, MINUTE);
    throw new HttpError(401, "INVALID_CREDENTIALS");
  }
  return json(200, token);
});

/**
 * Preview proxy for running containers (Lambda Function URL, inside the runner VPC).
 *
 *   /__codaq/open?token=…   sets the run cookie and redirects to "/"
 *   everything else         forwarded to the container on port 8080
 *
 * The proxy has its own domain, separate from the Codaq site, so a user's app can never see
 * Codaq cookies. The run cookie is HttpOnly and stripped before forwarding.
 */
import { GetCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import type { LambdaFunctionURLEvent, LambdaFunctionURLResult } from "aws-lambda";
import { ddb, nowIso } from "../lib/db.js";
import { env } from "../lib/env.js";
import { RUN_PORT } from "./detect.js";
import { runKey, tokenKey } from "./runs.js";

const COOKIE = "codaq_run";
const HOP_BY_HOP = new Set(["connection", "keep-alive", "transfer-encoding", "upgrade", "proxy-connection", "te", "trailer", "host", "content-length"]);
const TOUCH_EVERY_MS = 30_000;

function page(status: number, title: string, body: string): LambdaFunctionURLResult {
  return {
    statusCode: status,
    headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" },
    body: `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title>
<body style="margin:0;font-family:system-ui,sans-serif;background:#0B0B0E;color:#B4B4BD;display:grid;place-items:center;min-height:100vh;text-align:center">
<main style="max-width:420px;padding:24px"><h1 style="color:#fff;font-size:20px">${title}</h1><p>${body}</p></main></body>`,
  };
}

function readCookie(event: LambdaFunctionURLEvent): string | undefined {
  for (const c of event.cookies ?? []) {
    const [k, ...v] = c.split("=");
    if (k?.trim() === COOKIE) return v.join("=").trim();
  }
  return undefined;
}

export async function main(event: LambdaFunctionURLEvent): Promise<LambdaFunctionURLResult> {
  const path = event.rawPath || "/";

  if (path === "/__codaq/open") {
    const token = event.queryStringParameters?.token ?? "";
    if (!/^[\w-]{20,64}$/.test(token)) return page(400, "Invalid link", "Open the app from the Codaq editor.");
    return {
      statusCode: 302,
      headers: { location: "/", "cache-control": "no-store" },
      // Partitioned + SameSite=None so the cookie also works inside the editor's iframe.
      cookies: [`${COOKIE}=${token}; Path=/; HttpOnly; Secure; SameSite=None; Partitioned; Max-Age=3600`],
      body: "",
    };
  }

  const token = readCookie(event);
  if (!token) return page(401, "Open this app from Codaq", "Running apps are private. Start or open it from the editor.");
  const ref = (await ddb.send(new GetCommand({ TableName: env.tableName, Key: tokenKey(token) }))).Item as
    | { sub: string; runId: string; privateIp?: string }
    | undefined;
  if (!ref) return page(410, "This app isn't running", "It was stopped. Start it again from the Codaq editor.");
  if (!ref.privateIp) return page(503, "Starting…", "The app is still starting. Refresh in a few seconds.");

  const run = (await ddb.send(new GetCommand({ TableName: env.tableName, Key: runKey(ref.sub, ref.runId) }))).Item as
    | { lastActivityAt: string; status: string }
    | undefined;
  if (run?.status !== "RUNNING") return page(410, "This app isn't running", "It was stopped. Start it again from the Codaq editor.");
  if (Date.now() - new Date(run.lastActivityAt).getTime() > TOUCH_EVERY_MS) {
    await ddb
      .send(new UpdateCommand({ TableName: env.tableName, Key: runKey(ref.sub, ref.runId), UpdateExpression: "SET lastActivityAt = :now", ExpressionAttributeValues: { ":now": nowIso() } }))
      .catch(() => undefined);
  }

  const headers = new Headers();
  for (const [k, v] of Object.entries(event.headers ?? {})) {
    if (v !== undefined && !HOP_BY_HOP.has(k.toLowerCase()) && !k.toLowerCase().startsWith("x-amz")) headers.set(k, v);
  }
  const forwardedCookies = (event.cookies ?? []).filter((c) => !c.trim().startsWith(`${COOKIE}=`));
  if (forwardedCookies.length) headers.set("cookie", forwardedCookies.join("; "));
  else headers.delete("cookie");
  headers.set("x-forwarded-proto", "https");
  headers.set("x-forwarded-host", event.requestContext.domainName);

  const body = event.body ? (event.isBase64Encoded ? Buffer.from(event.body, "base64") : event.body) : undefined;
  const query = event.rawQueryString ? `?${event.rawQueryString}` : "";
  let upstream: Response;
  try {
    upstream = await fetch(`http://${ref.privateIp}:${RUN_PORT}${path}${query}`, {
      method: event.requestContext.http.method,
      headers,
      body: ["GET", "HEAD"].includes(event.requestContext.http.method) ? undefined : body,
      redirect: "manual",
      signal: AbortSignal.timeout(25_000),
    });
  } catch {
    return page(502, "The app isn't responding", `Make sure it listens on 0.0.0.0 and port ${RUN_PORT} (the PORT variable). Check the logs in the editor.`);
  }

  const outHeaders: Record<string, string> = {};
  upstream.headers.forEach((v, k) => {
    if (!HOP_BY_HOP.has(k) && k !== "set-cookie" && k !== "content-encoding") outHeaders[k] = v;
  });
  const buf = Buffer.from(await upstream.arrayBuffer());
  return {
    statusCode: upstream.status,
    headers: outHeaders,
    cookies: upstream.headers.getSetCookie(),
    body: buf.toString("base64"),
    isBase64Encoded: true,
  };
}

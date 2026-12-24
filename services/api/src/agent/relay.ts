/**
 * Workspace relay (Lambda inside the runner VPC). The worker invokes it directly (never over
 * the internet) to reach an agent workspace's daemon on its private IP, port 7070.
 *
 * It only forwards to private VPC addresses and only to the daemon port, so it can't be used
 * to reach anything else.
 */
import type { RelayRequest } from "./sandbox.js";

const DAEMON_PORT = 7070;
const PRIVATE = /^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/;

export async function main(req: RelayRequest): Promise<{ status: number; body: unknown }> {
  if (!PRIVATE.test(req.ip ?? "")) return { status: 400, body: { error: "relay: invalid workspace address" } };
  if (!/^\/[\w/-]{1,40}$/.test(req.path ?? "")) return { status: 400, body: { error: "relay: invalid path" } };
  try {
    const res = await fetch(`http://${req.ip}:${DAEMON_PORT}${req.path}`, {
      method: req.method === "GET" ? "GET" : "POST",
      headers: { authorization: `Bearer ${req.token}`, "content-type": "application/json" },
      body: req.method === "GET" ? undefined : JSON.stringify(req.body ?? {}),
      signal: AbortSignal.timeout(Math.min(Math.max(req.timeoutMs ?? 60_000, 1000), 330_000)),
    });
    return { status: res.status, body: await res.json().catch(() => ({ error: "non-JSON response from workspace" })) };
  } catch (e) {
    const err = e as { name?: string; cause?: { code?: string }; message?: string };
    return { status: err.name === "TimeoutError" ? 504 : 502, body: { error: `relay: ${err.cause?.code ?? err.message ?? "unreachable"}` } };
  }
}

/**
 * Component-library documentation over MCP (Model Context Protocol, Streamable HTTP transport).
 *
 * The agent may ask staff-allowlisted MCP servers (Console settings → docsServers) for docs of a
 * UI library it is about to use. Guardrails:
 *  - only servers on the allowlist, by id; the agent never supplies a URL;
 *  - https only, the hostname must resolve to public addresses (no loopback, link-local, private
 *    ranges: the Lambda runtime API and AWS metadata are unreachable), redirects are refused;
 *  - no credentials are sent; 10 s timeout; responses capped at 64 KB; at most 5 calls per task;
 *  - the result is plain text, secret-redacted and labelled as untrusted reference material.
 */
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import type { DocsServer } from "@codaq/core";

export const DOCS_TIMEOUT_MS = 10_000;
export const DOCS_MAX_BYTES = 64 * 1024;
export const DOCS_MAX_CALLS = 5;
const PROTOCOL_VERSION = "2025-06-18";

export class DocsError extends Error {}

export interface DocsDeps {
  fetch: typeof fetch;
  resolve: (host: string) => Promise<string[]>;
}
const defaultDeps: DocsDeps = {
  fetch: (...a) => fetch(...a),
  resolve: async (host) => (await lookup(host, { all: true, verbatim: true })).map((a) => a.address),
};

/** Loopback, private, link-local, CGNAT, multicast and reserved ranges (v4 and v6). */
export function isNonPublicAddress(ip: string): boolean {
  if (isIP(ip) === 4) {
    const [a, b] = ip.split(".").map(Number) as [number, number];
    return a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 198 && (b === 18 || b === 19)) || a >= 224;
  }
  const v = ip.toLowerCase();
  if (v.startsWith("::ffff:")) return isNonPublicAddress(v.slice(7));
  return v === "::" || v === "::1" || v.startsWith("fc") || v.startsWith("fd") || v.startsWith("fe8") || v.startsWith("fe9") || v.startsWith("fea") || v.startsWith("feb") || v.startsWith("ff");
}

async function readCapped(res: Response): Promise<string> {
  if (Number(res.headers.get("content-length") ?? 0) > DOCS_MAX_BYTES * 4) throw new DocsError("The documentation server sent too much data.");
  if (!res.body) return "";
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    chunks.push(value);
    if (size > DOCS_MAX_BYTES * 4) {
      await reader.cancel().catch(() => undefined);
      break;
    }
  }
  return Buffer.concat(chunks).toString("utf8");
}

/** A JSON-RPC response from a JSON body or an SSE stream ("data: {...}" lines). */
export function parseRpc(body: string, id: number): { result?: unknown; error?: { message?: string } } | null {
  const candidates = body.trim().startsWith("{") ? [body] : body.split(/\r?\n/).filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trim());
  for (const c of candidates) {
    try {
      const msg = JSON.parse(c) as { id?: number; result?: unknown; error?: { message?: string } };
      if (msg.id === id) return msg;
    } catch {
      /* not JSON */
    }
  }
  return null;
}

/** Text content of an MCP tools/call result. */
function resultText(result: unknown): string {
  const r = result as { content?: { type?: string; text?: string }[]; isError?: boolean } | undefined;
  const text = (r?.content ?? []).filter((c) => c.type === "text" && typeof c.text === "string").map((c) => c.text!).join("\n\n");
  if (r?.isError) throw new DocsError(`The documentation server returned an error: ${text.slice(0, 200)}`);
  return text;
}

export async function queryDocs(server: DocsServer, library: string, query: string, deps: DocsDeps = defaultDeps): Promise<string> {
  const args = Object.fromEntries(Object.entries(server.args).map(([k, v]) => [k, v === "$library" ? library : v === "$query" ? query : v]));
  return callDocsTool(server.url, server.tool, args, deps);
}

/**
 * One MCP tools/call on a public documentation server, with the guardrails above. Returns the
 * text content, capped at DOCS_MAX_BYTES. Also used by the AWS docs tool (agent/aws-docs.ts).
 */
export async function callDocsTool(endpoint: string, tool: string, args: Record<string, unknown>, deps: DocsDeps = defaultDeps): Promise<string> {
  const url = new URL(endpoint);
  if (url.protocol !== "https:") throw new DocsError("Documentation servers must use https.");
  const addresses = await deps.resolve(url.hostname).catch(() => [] as string[]);
  if (!addresses.length || addresses.some(isNonPublicAddress)) throw new DocsError("The documentation server's address isn't allowed.");

  let session: string | null = null;
  let nextId = 1;
  const call = async (method: string, params: unknown, notify = false) => {
    const id = nextId++;
    const res = await deps.fetch(url, {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(DOCS_TIMEOUT_MS),
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": PROTOCOL_VERSION,
        ...(session ? { "mcp-session-id": session } : {}),
      },
      body: JSON.stringify(notify ? { jsonrpc: "2.0", method, params } : { jsonrpc: "2.0", id, method, params }),
    });
    session = res.headers.get("mcp-session-id") ?? session;
    if (notify) return null;
    if (!res.ok) throw new DocsError(`The documentation server answered ${res.status}.`);
    const msg = parseRpc(await readCapped(res), id);
    if (!msg) throw new DocsError("The documentation server sent an unreadable answer.");
    if (msg.error) throw new DocsError(`The documentation server returned an error: ${String(msg.error.message ?? "").slice(0, 200)}`);
    return msg.result;
  };

  try {
    await call("initialize", { protocolVersion: PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: "codaq-agent", version: "1.0.0" } });
    await call("notifications/initialized", {}, true).catch(() => null);
    const text = resultText(await call("tools/call", { name: tool, arguments: args }));
    return text.length > DOCS_MAX_BYTES ? `${text.slice(0, DOCS_MAX_BYTES)}\n…(truncated)` : text;
  } catch (e) {
    if (e instanceof DocsError) throw e;
    throw new DocsError(`The documentation server couldn't be reached (${(e as Error).name === "TimeoutError" ? "timed out" : "network error"}).`);
  }
}

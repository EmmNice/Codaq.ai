import { PGlite } from "@electric-sql/pglite";
import { fileURLToPath } from "node:url";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";

export const ASSEMBLED = fileURLToPath(new URL("../.assembled/", import.meta.url));
export const MODULES = fileURLToPath(new URL("../modules/", import.meta.url));

/** A fresh in-memory PostgreSQL backend in the shape server/lib/sql.js expects. */
export async function memoryBackend() {
  const db = new PGlite();
  let chain: Promise<unknown> = Promise.resolve();
  const serial = <T>(fn: () => Promise<T>): Promise<T> => {
    const run = chain.then(fn, fn);
    chain = run.catch(() => {});
    return run;
  };
  return {
    kind: "embedded",
    query: (text: string, params: unknown[] = []) => serial(async () => (await db.query(text, params)).rows),
    tx: <T>(fn: (q: (t: string, p?: unknown[]) => Promise<unknown[]>) => Promise<T>) =>
      serial(() => db.transaction(async (t) => fn(async (text, params = []) => (await t.query(text, params)).rows))),
    close: () => db.close(),
  };
}

export const baseUrl = (server: Server) => `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

/** JSON fetch against a local test server. */
export async function call(base: string, path: string, init: { method?: string; body?: unknown; token?: string; headers?: Record<string, string>; raw?: string } = {}) {
  const res = await fetch(base + path, {
    method: init.method ?? (init.body !== undefined || init.raw !== undefined ? "POST" : "GET"),
    headers: { "content-type": "application/json", ...(init.token ? { authorization: `Bearer ${init.token}` } : {}), ...init.headers },
    body: init.raw ?? (init.body === undefined ? undefined : JSON.stringify(init.body)),
    redirect: "manual",
  });
  const text = await res.text();
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = text;
  }
  return { status: res.status, body: json, headers: res.headers };
}

/** A fake provider API: records requests and answers with the handler. */
export function fakeFetch(handler: (url: URL, init: RequestInit & { json?: any }) => { status?: number; body: unknown } | undefined) {
  const real = globalThis.fetch;
  const calls: { url: URL; method: string; json?: any; headers: Record<string, string>; body?: string }[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    const body = typeof init.body === "string" ? init.body : init.body instanceof URLSearchParams ? init.body.toString() : undefined;
    let json: any;
    try {
      json = body ? JSON.parse(body) : undefined;
    } catch {
      json = undefined;
    }
    const answer = handler(url, { ...init, json });
    if (!answer) return real(input, init);
    calls.push({ url, method: init.method ?? "GET", json, body, headers: Object.fromEntries(Object.entries((init.headers ?? {}) as Record<string, string>).map(([k, v]) => [k.toLowerCase(), v])) });
    return new Response(JSON.stringify(answer.body), { status: answer.status ?? 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  return { calls, restore: () => (globalThis.fetch = real) };
}

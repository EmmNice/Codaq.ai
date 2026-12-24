/**
 * After `next build`: give every page a Content-Security-Policy <meta> that allows only the
 * page's own inline scripts (by SHA-256 hash) plus scripts from this site.
 *
 * The host's CSP header still says 'unsafe-inline' (a header can't carry per-page hashes), but
 * browsers enforce every policy they get, so the stricter meta policy wins: an injected inline
 * script has no matching hash and is blocked.
 */
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const OUT = new URL("../out/", import.meta.url).pathname;
const INLINE = /<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g;

function* pages(dir) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) yield* pages(p);
    else if (name.endsWith(".html")) yield p;
  }
}

let count = 0;
for (const file of pages(OUT)) {
  let html = readFileSync(file, "utf8");
  if (html.includes('http-equiv="Content-Security-Policy"')) continue;
  const hashes = new Set();
  for (const [, body] of html.matchAll(INLINE)) hashes.add(`'sha256-${createHash("sha256").update(body, "utf8").digest("base64")}'`);
  const policy = ["script-src 'self'", ...hashes].join(" ");
  const meta = `<meta http-equiv="Content-Security-Policy" content="${policy}"/>`;
  if (!/<head[^>]*>/.test(html)) throw new Error(`no <head> in ${file}`);
  html = html.replace(/<head[^>]*>/, (m) => m + meta);
  writeFileSync(file, html);
  count++;
}
if (!count) throw new Error("csp-hashes: no pages found in out/");
console.log(`csp-hashes: ${count} pages`);

/**
 * Network guards against server-side request forgery, shared by the browser check, the video
 * renderer and the agent's web tools. No dependencies, so any Lambda can import it cheaply.
 */
/**
 * Blocks server-side request forgery from untrusted app code: cloud metadata, the Lambda runtime
 * API and anything on a loopback, link-local or private address. data:/blob:/about: are allowed
 * (the preview loads its modules from data: URLs); any other scheme is blocked.
 */
export function isBlockedDestination(url: string): boolean {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return true;
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return !["data:", "blob:", "about:"].includes(u.protocol);
  const h = u.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (h === "localhost" || h.endsWith(".localhost") || h === "metadata.google.internal" || h.endsWith(".internal")) return true;
  return isPrivateAddress(h);
}

/**
 * True for loopback, private, link-local, unspecified and multicast addresses, in any notation:
 * dotted IPv4, IPv6 (incl. IPv4-mapped "::ffff:7f00:1" and "::ffff:127.0.0.1"). Hostnames → false.
 */
export function isPrivateAddress(host: string): boolean {
  const h = host.replace(/^\[|\]$/g, "").toLowerCase();
  const v4 = (a: number, b: number) => a === 127 || a === 10 || a === 0 || (a === 169 && b === 254) || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
  const m = h.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (m) return v4(Number(m[1]), Number(m[2]));
  if (!h.includes(":")) return false; // a hostname: checked after DNS resolution
  if (h === "::" || h === "::1") return true;
  // IPv4-mapped / -translated: ::ffff:a.b.c.d, ::ffff:7f00:1, ::ffff:0:7f00:1
  const mapped = h.match(/^::(?:ffff(?::0)?:)?(\d{1,3})\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/) ?? h.match(/^::(?:ffff(?::0)?:)([0-9a-f]{1,4}):[0-9a-f]{1,4}$/);
  if (mapped) {
    if (mapped[0].includes(".")) return v4(Number(mapped[1]), Number(mapped[2]));
    const hi = parseInt(mapped[1]!, 16);
    return v4(hi >> 8, hi & 255);
  }
  if (/^::ffff:/.test(h) || /^64:ff9b:/.test(h)) return true; // other mapped/NAT64 forms: refuse
  return h.startsWith("fe80:") || /^f[cd][0-9a-f]{2}:/.test(h) || h.startsWith("ff");
}

const dnsCache = new Map<string, Promise<boolean>>();
/** Whether a hostname resolves to any private address (DNS names can point anywhere). */
export function resolvesPrivate(hostname: string): Promise<boolean> {
  const h = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (!h || h.includes(":") || /^\d{1,3}(\.\d{1,3}){3}$/.test(h)) return Promise.resolve(false); // literals checked already
  let p = dnsCache.get(h);
  if (!p) {
    p = import("node:dns")
      .then((dns) => dns.promises.lookup(h, { all: true, verbatim: true }))
      .then((addrs) => addrs.some((a) => isPrivateAddress(a.address)))
      .catch(() => false); // unresolvable: the browser can't reach it either
    dnsCache.set(h, p);
  }
  return p;
}

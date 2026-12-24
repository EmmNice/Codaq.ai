/**
 * Figma import: URL parsing and the design → React/Tailwind converter (pure; the API fetches
 * the file with the user's token and calls these).
 */
export * from "./types.js";
export * from "./convert.js";

export interface FigmaUrl {
  fileKey: string;
  /** "12:34" (API form), or null for the whole file (first frame of the first page). */
  nodeId: string | null;
}

/**
 * Accepts https://(www.)figma.com/(file|design|proto)/<key>/<name>?node-id=12-34 and nothing
 * else, so a pasted URL can never point the server at another host.
 */
export function parseFigmaUrl(input: string): FigmaUrl | null {
  let url: URL;
  try {
    url = new URL(input.trim());
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || !/^(www\.)?figma\.com$/.test(url.hostname) || url.port || url.username || url.password) return null;
  const m = /^\/(file|design|proto)\/([A-Za-z0-9]{10,64})(\/|$)/.exec(url.pathname);
  if (!m) return null;
  const raw = url.searchParams.get("node-id");
  let nodeId: string | null = null;
  if (raw) {
    const n = raw.replace("-", ":");
    if (!/^\d{1,10}:\d{1,10}$/.test(n)) return null;
    nodeId = n;
  }
  return { fileKey: m[2]!, nodeId };
}

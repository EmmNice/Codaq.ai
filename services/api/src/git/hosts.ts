/**
 * GitHub and GitLab: verify a user's access token, list their repositories and download a
 * repository snapshot as a zip archive. Only github.com / gitlab.com are ever contacted
 * (hosts are fixed here, never taken from user input), so this can't be used as an SSRF.
 *
 * API references:
 *   GitHub  https://docs.github.com/rest/repos/contents#download-a-repository-archive-zip
 *   GitLab  https://docs.gitlab.com/api/repositories/#get-file-archive
 */
import { MAX_IMPORT_ARCHIVE_BYTES, type GitHost } from "@codaq/core";

export type { GitHost };

export class GitHostError extends Error {
  constructor(
    public readonly host: GitHost,
    message: string,
    public readonly status?: number,
  ) {
    super(message);
  }
}

export interface RepoInfo {
  fullName: string;
  defaultBranch: string;
  private: boolean;
  description?: string;
  webUrl: string;
}

export interface RepoSummary extends RepoInfo {
  updatedAt: string;
}

const GITHUB = "https://api.github.com";
const GITLAB = "https://gitlab.com/api/v4";
const TIMEOUT_MS = 20_000;
const UA = "Codaq-Import";

export const GIT_HOST_LABEL: Record<GitHost, string> = { github: "GitHub", gitlab: "GitLab" };

export function isGitHost(v: string | undefined): v is GitHost {
  return v === "github" || v === "gitlab";
}

function headers(host: GitHost, token?: string): Record<string, string> {
  if (host === "github") {
    return { "user-agent": UA, accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28", ...(token ? { authorization: `Bearer ${token}` } : {}) };
  }
  return { "user-agent": UA, ...(token ? { authorization: `Bearer ${token}` } : {}) };
}

async function getJson(host: GitHost, url: string, token?: string): Promise<any> {
  let res: Response;
  try {
    res = await fetch(url, { headers: headers(host, token), signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch {
    throw new GitHostError(host, `${GIT_HOST_LABEL[host]} didn't respond. Try again in a moment.`, 504);
  }
  if (res.ok) return res.json();
  throw await toError(host, res, Boolean(token));
}

async function toError(host: GitHost, res: Response, authed: boolean): Promise<GitHostError> {
  const label = GIT_HOST_LABEL[host];
  const body = await res.text().catch(() => "");
  console.warn("git host error", { host, status: res.status, url: res.url.replace(/[?#].*$/, ""), authed, body: body.slice(0, 300) });
  if (res.status === 401) return new GitHostError(host, `${label} rejected the token. Reconnect ${label} with a new token.`, 401);
  if (res.status === 404 || (res.status === 403 && !authed && host === "gitlab")) {
    return new GitHostError(
      host,
      authed ? `Repository not found, or your ${label} token can't read it.` : `Repository not found. If it's private, connect your ${label} account first.`,
      404,
    );
  }
  if (res.status === 403 || res.status === 429) {
    const limited = res.headers.get("x-ratelimit-remaining") === "0" || res.status === 429;
    return new GitHostError(host, limited ? `${label}'s rate limit was reached.${authed ? "" : ` Connect your ${label} account to raise it.`} Try again later.` : `${label} refused access to this repository.`, 403);
  }
  return new GitHostError(host, `${label} returned an error (${res.status}). Try again later.`, 502);
}

export async function verifyGitToken(host: GitHost, token: string): Promise<{ account: string }> {
  if (host === "github") {
    const u = await getJson(host, `${GITHUB}/user`, token);
    return { account: u.login ?? "GitHub account" };
  }
  const u = await getJson(host, `${GITLAB}/user`, token);
  return { account: u.username ?? u.name ?? "GitLab account" };
}

export async function repoInfo(host: GitHost, path: string, token?: string): Promise<RepoInfo> {
  if (host === "github") {
    const r = await getJson(host, `${GITHUB}/repos/${path}`, token);
    return { fullName: r.full_name, defaultBranch: r.default_branch, private: Boolean(r.private), description: r.description ?? undefined, webUrl: r.html_url };
  }
  const r = await getJson(host, `${GITLAB}/projects/${encodeURIComponent(path)}`, token);
  if (!r.default_branch) throw new GitHostError(host, "This GitLab repository is empty.", 400);
  return { fullName: r.path_with_namespace, defaultBranch: r.default_branch, private: r.visibility !== "public", description: r.description ?? undefined, webUrl: r.web_url };
}

/** The user's repositories, most recently updated first (needs a connected token). */
export async function listRepos(host: GitHost, token: string): Promise<RepoSummary[]> {
  if (host === "github") {
    const rs = (await getJson(host, `${GITHUB}/user/repos?per_page=100&sort=updated&affiliation=owner,collaborator,organization_member`, token)) as any[];
    return rs.map((r) => ({ fullName: r.full_name, defaultBranch: r.default_branch, private: Boolean(r.private), description: r.description ?? undefined, webUrl: r.html_url, updatedAt: r.pushed_at ?? r.updated_at }));
  }
  const rs = (await getJson(host, `${GITLAB}/projects?membership=true&per_page=100&order_by=last_activity_at&simple=true`, token)) as any[];
  return rs
    .filter((r) => r.default_branch)
    .map((r) => ({ fullName: r.path_with_namespace, defaultBranch: r.default_branch, private: r.visibility !== "public", description: r.description ?? undefined, webUrl: r.web_url, updatedAt: r.last_activity_at }));
}

/** Downloads the repository at `ref` as a zip (capped at MAX_IMPORT_ARCHIVE_BYTES). */
export async function downloadArchive(host: GitHost, path: string, ref: string, token?: string): Promise<Uint8Array> {
  const url =
    host === "github"
      ? `${GITHUB}/repos/${path}/zipball/${encodeURIComponent(ref)}`
      : `${GITLAB}/projects/${encodeURIComponent(path)}/repository/archive.zip?sha=${encodeURIComponent(ref)}`;
  const get = async (u: string) => {
    try {
      // GitHub answers with a redirect to codeload.github.com; fetch follows it and drops the
      // Authorization header on the cross-origin hop (the redirect URL carries its own token).
      return await fetch(u, { headers: { ...headers(host, token), accept: "application/zip, */*" }, redirect: "follow", signal: AbortSignal.timeout(TIMEOUT_MS) });
    } catch {
      throw new GitHostError(host, `Downloading from ${GIT_HOST_LABEL[host]} timed out. Large repositories may be too big to import.`, 504);
    }
  };
  let res = await get(url);
  // GitLab.com's archive API answers 406 to some cloud IPs (seen from AWS Lambda); its web
  // archive URL serves the same zip.
  if (host === "gitlab" && res.status === 406) {
    await res.body?.cancel();
    const name = path.split("/").pop()!;
    res = await get(`https://gitlab.com/${path.split("/").map(encodeURIComponent).join("/")}/-/archive/${encodeURIComponent(ref)}/${encodeURIComponent(`${name}-${ref.replace(/\//g, "-")}`)}.zip`);
  }
  if (!res.ok) throw await toError(host, res, Boolean(token));
  const declared = Number(res.headers.get("content-length") ?? 0);
  if (declared > MAX_IMPORT_ARCHIVE_BYTES) throw new GitHostError(host, "This repository is too large to import (over 30 MB zipped).", 413);
  const reader = res.body?.getReader();
  if (!reader) throw new GitHostError(host, "Empty download.", 502);
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > MAX_IMPORT_ARCHIVE_BYTES) {
      await reader.cancel();
      throw new GitHostError(host, "This repository is too large to import (over 30 MB zipped).", 413);
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.length;
  }
  return out;
}

const TREE_SKIP = /(^|\/)(node_modules|\.git|dist|build|out|\.next|vendor|__pycache__|\.venv|venv|target|coverage)(\/|$)/;
const TREE_BINARY = /\.(png|jpe?g|gif|webp|avif|ico|bmp|psd|mp[34]|mov|webm|wav|ogg|woff2?|ttf|otf|eot|zip|gz|tgz|tar|rar|7z|pdf|docx?|xlsx?|pptx?|exe|dll|so|dylib|bin|class|jar|wasm|pyc|db|sqlite3?)$/i;

/**
 * GitLab fallback when its archive endpoints refuse the request (they answer 406 to some cloud
 * IPs, AWS Lambda included): list the tree and fetch the likely-useful files one by one through
 * the JSON API, which isn't blocked. Bounded to `maxFiles` downloads, 8 at a time.
 */
export async function gitlabFilesViaApi(path: string, ref: string, token: string | undefined, maxFiles = 240): Promise<{ path: string; bytes: Uint8Array }[]> {
  const id = encodeURIComponent(path);
  const blobs: { path: string }[] = [];
  for (let page = 1; page <= 20; page++) {
    const items = (await getJson("gitlab", `${GITLAB}/projects/${id}/repository/tree?recursive=true&per_page=100&page=${page}&ref=${encodeURIComponent(ref)}`, token)) as { type: string; path: string }[];
    for (const i of items) if (i.type === "blob" && !TREE_SKIP.test(i.path) && !TREE_BINARY.test(i.path)) blobs.push({ path: i.path });
    if (items.length < 100) break;
  }
  // Shallow paths first (root config, then src/…), like the import ranking.
  blobs.sort((a, b) => a.path.split("/").length - b.path.split("/").length || a.path.localeCompare(b.path));
  const wanted = blobs.slice(0, maxFiles);
  const out: { path: string; bytes: Uint8Array }[] = [];
  let next = 0;
  const worker = async () => {
    while (next < wanted.length) {
      const f = wanted[next++]!;
      try {
        const res = await fetch(`${GITLAB}/projects/${id}/repository/files/${encodeURIComponent(f.path)}/raw?ref=${encodeURIComponent(ref)}`, {
          headers: headers("gitlab", token),
          signal: AbortSignal.timeout(TIMEOUT_MS),
        });
        if (!res.ok) {
          await res.body?.cancel();
          continue;
        }
        out.push({ path: f.path, bytes: new Uint8Array(await res.arrayBuffer()) });
      } catch {
        /* skip this file */
      }
    }
  };
  await Promise.all(Array.from({ length: 8 }, worker));
  if (out.length === 0) throw new GitHostError("gitlab", "GitLab refused the download. Try again in a few minutes, or upload the project as a zip.", 502);
  return out;
}

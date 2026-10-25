/**
 * Working on a customer's repository: list the repositories Codaq may use, then push the agent's
 * changes to a branch and open (or update) a pull/merge request. Everything goes through the
 * GitHub and GitLab REST APIs from Codaq's servers with the customer's own sign-in, so it can only
 * reach what the customer allowed. Never pushes to the base branch, never force-pushes.
 *
 *   GitHub  git data API (blobs → tree → commit → ref) + pulls API
 *   GitLab  commits API (one commit with all actions) + merge requests API
 */
import { createHash } from "node:crypto";
import type { GitHost } from "@codaq/core";
import { GitHostError, type RepoSummary } from "./hosts.js";

const GITHUB = "https://api.github.com";
const GITLAB = "https://gitlab.com/api/v4";
const TIMEOUT_MS = 20_000;

function gh(token: string) {
  return { authorization: `Bearer ${token}`, accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28", "user-agent": "Codaq", "content-type": "application/json" };
}
function gl(token: string) {
  return { authorization: `Bearer ${token}`, "user-agent": "Codaq", "content-type": "application/json" };
}

async function call(host: GitHost, url: string, token: string, init: { method?: string; body?: unknown; okMissing?: boolean } = {}): Promise<any> {
  let res: Response;
  try {
    res = await fetch(url, { method: init.method ?? "GET", headers: host === "github" ? gh(token) : gl(token), body: init.body === undefined ? undefined : JSON.stringify(init.body), signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch {
    throw new GitHostError(host, `${host === "github" ? "GitHub" : "GitLab"} didn't respond. Try again.`, 504);
  }
  if (init.okMissing && res.status === 404) return null;
  if (res.ok) return res.status === 204 ? {} : res.json();
  const text = await res.text().catch(() => "");
  console.warn("git push error", { host, status: res.status, url: url.replace(/[?#].*$/, ""), body: text.slice(0, 300) });
  const label = host === "github" ? "GitHub" : "GitLab";
  if (res.status === 401) throw new GitHostError(host, `${label} rejected the sign-in. Connect ${label} again.`, 401);
  if (res.status === 403 || res.status === 404)
    throw new GitHostError(host, `Codaq doesn't have write access to this repository. ${host === "github" ? "Add it to the Codaq app's repositories on GitHub" : "Check your GitLab role on the project (Developer or higher)"} and try again.`, 403);
  if (res.status === 422 || res.status === 409) throw new GitHostError(host, `${label} refused the change: ${text.slice(0, 200)}`, 409);
  throw new GitHostError(host, `${label} returned an error (${res.status}).`, 502);
}

// ───────────────────────── Repositories the customer allowed ─────────────────────────

/** GitHub App sign-in: only repositories in installations the user can see. */
export async function listAllowedRepos(host: GitHost, token: string): Promise<{ repos: RepoSummary[]; installations: number }> {
  if (host === "github") {
    const inst = (await call(host, `${GITHUB}/user/installations?per_page=100`, token)) as { installations: { id: number }[] };
    const repos: RepoSummary[] = [];
    for (const i of inst.installations.slice(0, 20)) {
      for (let page = 1; page <= 5; page++) {
        const r = (await call(host, `${GITHUB}/user/installations/${i.id}/repositories?per_page=100&page=${page}`, token)) as { repositories: any[] };
        for (const x of r.repositories)
          repos.push({ fullName: x.full_name, defaultBranch: x.default_branch, private: Boolean(x.private), description: x.description ?? undefined, webUrl: x.html_url, updatedAt: x.pushed_at ?? x.updated_at });
        if (r.repositories.length < 100) break;
      }
    }
    repos.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
    return { repos, installations: inst.installations.length };
  }
  const rs = (await call(host, `${GITLAB}/projects?membership=true&min_access_level=30&per_page=100&order_by=last_activity_at&simple=true`, token)) as any[];
  return {
    repos: rs.filter((r) => r.default_branch).map((r) => ({ fullName: r.path_with_namespace, defaultBranch: r.default_branch, private: r.visibility !== "public", description: r.description ?? undefined, webUrl: r.web_url, updatedAt: r.last_activity_at })),
    installations: 1,
  };
}

// ───────────────────────── Pushing changes ─────────────────────────

/** Git's blob id for a text file (so unchanged files aren't re-uploaded). */
export function gitBlobSha(content: string): string {
  const body = Buffer.from(content, "utf8");
  return createHash("sha1").update(Buffer.concat([Buffer.from(`blob ${body.length}\0`), body])).digest("hex");
}

export interface PushRequest {
  host: GitHost;
  token: string;
  repo: string;
  /** The branch the work is based on and the PR targets (e.g. main). */
  baseBranch: string;
  /** Codaq's working branch (created if missing, never the base branch). */
  branch: string;
  /** The project's files now. */
  files: Record<string, string>;
  /** Files deleted in Codaq since the last push or import. */
  deleted: string[];
  message: string;
  title: string;
  description: string;
}

export interface PushResult {
  branch: string;
  commitUrl: string | null;
  pullRequestUrl: string;
  pullRequestNumber: number;
  /** Files added or changed / deleted in this push. 0 + 0 = nothing to push. */
  changed: number;
  removed: number;
  createdPullRequest: boolean;
}

export const SAFE_BRANCH = /^codaq\/[a-z0-9][a-z0-9._/-]{0,80}$/;

export async function pushChanges(req: PushRequest): Promise<PushResult> {
  if (!SAFE_BRANCH.test(req.branch) || req.branch === req.baseBranch) throw new GitHostError(req.host, "Codaq only pushes to its own codaq/… branch.", 400);
  return req.host === "github" ? pushGitHub(req) : pushGitLab(req);
}

async function pushGitHub(r: PushRequest): Promise<PushResult> {
  const T = r.token;
  const base = `${GITHUB}/repos/${r.repo}`;
  // Continue on Codaq's branch if it exists, otherwise start it from the base branch.
  const existing = await call("github", `${base}/git/ref/heads/${r.branch}`, T, { okMissing: true });
  const parentSha: string = existing?.object?.sha ?? (await call("github", `${base}/git/ref/heads/${encodeURIComponent(r.baseBranch)}`, T)).object.sha;
  const parent = await call("github", `${base}/git/commits/${parentSha}`, T);
  const tree = (await call("github", `${base}/git/trees/${parent.tree.sha}?recursive=1`, T)) as { tree: { path: string; type: string; sha: string }[] };
  const inRepo = new Map(tree.tree.filter((t) => t.type === "blob").map((t) => [t.path, t.sha]));

  const entries: { path: string; mode: "100644"; type: "blob"; sha: string | null }[] = [];
  for (const [path, content] of Object.entries(r.files)) {
    if (inRepo.get(path) === gitBlobSha(content)) continue;
    const blob = await call("github", `${base}/git/blobs`, T, { method: "POST", body: { content: Buffer.from(content, "utf8").toString("base64"), encoding: "base64" } });
    entries.push({ path, mode: "100644", type: "blob", sha: blob.sha });
  }
  let removed = 0;
  for (const path of r.deleted) {
    if (inRepo.has(path) && !(path in r.files)) {
      entries.push({ path, mode: "100644", type: "blob", sha: null });
      removed++;
    }
  }
  const changed = entries.length - removed;
  let commitUrl: string | null = null;
  if (entries.length) {
    const newTree = await call("github", `${base}/git/trees`, T, { method: "POST", body: { base_tree: parent.tree.sha, tree: entries } });
    const commit = await call("github", `${base}/git/commits`, T, { method: "POST", body: { message: r.message, tree: newTree.sha, parents: [parentSha] } });
    if (existing) await call("github", `${base}/git/refs/heads/${r.branch}`, T, { method: "PATCH", body: { sha: commit.sha, force: false } });
    else await call("github", `${base}/git/refs`, T, { method: "POST", body: { ref: `refs/heads/${r.branch}`, sha: commit.sha } });
    commitUrl = commit.html_url ?? null;
  } else if (!existing) {
    throw new GitHostError("github", "Nothing to push: the repository already has these files.", 400);
  }
  // One pull request per Codaq branch: reuse the open one.
  const owner = r.repo.split("/")[0];
  const open = (await call("github", `${base}/pulls?state=open&head=${encodeURIComponent(`${owner}:${r.branch}`)}`, T)) as any[];
  if (open[0]) return { branch: r.branch, commitUrl, pullRequestUrl: open[0].html_url, pullRequestNumber: open[0].number, changed, removed, createdPullRequest: false };
  const pr = await call("github", `${base}/pulls`, T, { method: "POST", body: { title: r.title, body: r.description, head: r.branch, base: r.baseBranch } });
  return { branch: r.branch, commitUrl, pullRequestUrl: pr.html_url, pullRequestNumber: pr.number, changed, removed, createdPullRequest: true };
}

async function pushGitLab(r: PushRequest): Promise<PushResult> {
  const T = r.token;
  const id = encodeURIComponent(r.repo);
  const base = `${GITLAB}/projects/${id}`;
  const existing = await call("gitlab", `${base}/repository/branches/${encodeURIComponent(r.branch)}`, T, { okMissing: true });
  const ref = existing ? r.branch : r.baseBranch;
  const inRepo = new Map<string, string>();
  for (let page = 1; page <= 30; page++) {
    const items = (await call("gitlab", `${base}/repository/tree?recursive=true&per_page=100&page=${page}&ref=${encodeURIComponent(ref)}`, T)) as { type: string; path: string; id: string }[];
    for (const i of items) if (i.type === "blob") inRepo.set(i.path, i.id);
    if (items.length < 100) break;
  }
  const actions: Record<string, unknown>[] = [];
  for (const [path, content] of Object.entries(r.files)) {
    const sha = inRepo.get(path);
    if (sha === gitBlobSha(content)) continue;
    actions.push({ action: sha ? "update" : "create", file_path: path, content: Buffer.from(content, "utf8").toString("base64"), encoding: "base64" });
  }
  let removed = 0;
  for (const path of r.deleted) {
    if (inRepo.has(path) && !(path in r.files)) {
      actions.push({ action: "delete", file_path: path });
      removed++;
    }
  }
  const changed = actions.length - removed;
  let commitUrl: string | null = null;
  if (actions.length) {
    const commit = await call("gitlab", `${base}/repository/commits`, T, {
      method: "POST",
      body: { branch: r.branch, ...(existing ? {} : { start_branch: r.baseBranch }), commit_message: r.message, actions },
    });
    commitUrl = commit.web_url ?? null;
  } else if (!existing) {
    throw new GitHostError("gitlab", "Nothing to push: the repository already has these files.", 400);
  }
  const open = (await call("gitlab", `${base}/merge_requests?state=opened&source_branch=${encodeURIComponent(r.branch)}`, T)) as any[];
  if (open[0]) return { branch: r.branch, commitUrl, pullRequestUrl: open[0].web_url, pullRequestNumber: open[0].iid, changed, removed, createdPullRequest: false };
  const mr = await call("gitlab", `${base}/merge_requests`, T, { method: "POST", body: { source_branch: r.branch, target_branch: r.baseBranch, title: r.title, description: r.description, remove_source_branch: true } });
  return { branch: r.branch, commitUrl, pullRequestUrl: mr.web_url, pullRequestNumber: mr.iid, changed, removed, createdPullRequest: true };
}

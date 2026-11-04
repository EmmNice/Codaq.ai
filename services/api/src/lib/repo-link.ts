/**
 * A project linked to a GitHub/GitLab repository it was imported from. Codaq keeps working on its
 * own branch (codaq/<project>) and opens one pull/merge request for it; the customer merges.
 *
 * `paths` is what the repository had when Codaq last synced (import or push), so a file deleted in
 * Codaq is deleted in the repository too, but files Codaq never imported (images, big files) are
 * never touched.
 */
import { UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { keys, type GitHost } from "@codaq/core";
import { ddb, nowIso } from "./db.js";
import { env } from "./env.js";
import { gitCredential } from "./git-auth.js";
import { HttpError } from "./http.js";
import { getFiles, getProject } from "./projects.js";
import { pushChanges, type PushResult } from "../git/push.js";
import { GitHostError } from "../git/hosts.js";

export interface RepoLink {
  host: GitHost;
  repo: string;
  /** Base branch (what was imported; the pull request targets it). */
  ref: string;
  url?: string;
  private?: boolean;
  at?: string;
  /** Codaq's working branch, once something was pushed. */
  branch?: string;
  pullRequestUrl?: string;
  pullRequestNumber?: number;
  pushedAt?: string;
  /** Paths the repository had at the last sync. */
  paths?: string[];
}

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "changes";

export async function pushProjectToRepo(input: { ownerSub: string; projectId: string; title?: string; description?: string; files?: Record<string, string> }): Promise<PushResult & { repo: string; host: GitHost }> {
  const project = (await getProject(input.ownerSub, input.projectId)) as unknown as { name: string; importedFrom?: RepoLink };
  const link = project.importedFrom;
  if (!link?.repo) throw new HttpError(400, "NOT_LINKED", "This project isn't linked to a repository. Import it from GitHub or GitLab first.");
  const cred = await gitCredential(input.ownerSub, link.host);
  if (!cred) throw new HttpError(400, "NOT_CONNECTED", `Connect ${link.host === "github" ? "GitHub" : "GitLab"} to push changes.`);
  const files = input.files ?? (await getFiles(input.ownerSub, input.projectId));
  const deleted = (link.paths ?? []).filter((p) => !(p in files));
  const branch = link.branch ?? `codaq/${slug(project.name)}`;
  const title = (input.title ?? `Codaq: changes to ${project.name}`).slice(0, 200);
  const description = `${(input.description ?? "Changes made with Codaq.").slice(0, 6000)}\n\n---\nOpened by [Codaq](${env.publicSiteUrl}). Review and merge when you're happy.`;
  let r: PushResult;
  try {
    r = await pushChanges({ host: link.host, token: cred.token, repo: link.repo, baseBranch: link.ref, branch, files, deleted, message: title, title, description });
  } catch (e) {
    if (e instanceof GitHostError) throw new HttpError(e.status === 401 ? 400 : e.status === 400 ? 400 : e.status === 409 ? 409 : 403, e.status === 401 ? "TOKEN_REJECTED" : "PUSH_FAILED", e.message);
    throw e;
  }
  await ddb.send(
    new UpdateCommand({
      TableName: env.tableName,
      Key: keys.project(input.ownerSub, input.projectId),
      UpdateExpression: "SET importedFrom.branch = :b, importedFrom.pullRequestUrl = :u, importedFrom.pullRequestNumber = :n, importedFrom.pushedAt = :t, importedFrom.paths = :p",
      ExpressionAttributeValues: { ":b": r.branch, ":u": r.pullRequestUrl, ":n": r.pullRequestNumber, ":t": nowIso(), ":p": Object.keys(files) },
    }),
  );
  return { ...r, repo: link.repo, host: link.host };
}

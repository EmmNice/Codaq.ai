/**
 * Import a project from GitHub or GitLab.
 *
 *   GET  /import/git/{provider}/repos    repositories the connected account allowed Codaq to use
 *   POST /import/git                     { provider, repo, ref?, name?, projectId? } → new project, or
 *                                        into an empty project (picking a repo in the chat)
 *   POST /projects/{projectId}/repo/push { title?, description? } → push to Codaq's branch + PR
 *   POST /import/figma                   { url, projectId?, baseVersion?, name? } → a Figma frame as
 *                                        React + Tailwind: a new runnable project, an empty project,
 *                                        or src/figma/<Name>.tsx added to an existing one
 *
 * Public repositories import without connecting an account. Private ones use the token the
 * user connected on the Integrations page (stored encrypted; see http/deploy.ts). The repo is
 * downloaded as one zip on the server, filtered with the same rules as browser uploads
 * (@codaq/core selectImportFiles) and saved as version 1 of a new project.
 */
import { GetCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { describeSkipped, isPaidPlan, keys, parseRepoRef, PROJECT_LIMITS, selectImportFiles, type ImportEntry } from "@codaq/core";
import { unzipSync } from "fflate";
import { z } from "zod";
import { audit } from "../lib/audit.js";
import { recordActivity } from "../lib/activity.js";
import { decryptSecret } from "../lib/crypto.js";
import { ddb, nowIso } from "../lib/db.js";
import { env } from "../lib/env.js";
import { caller, liveCaller, handler, HttpError, json, parseBody, type AuthedEvent } from "../lib/http.js";
import { getProfile } from "../lib/ledger.js";
import { createProject, LIMITS, saveVersion, validateFiles, VersionConflictError } from "../lib/projects.js";
import { figmaAppFiles, figmaToReact, imageLeafNodes, imageRefs, parseFigmaUrl } from "@codaq/core/figma";
import { cachedFrame, cacheFrame, copyFigmaImages, fetchFigmaFrame, FigmaError, figmaToken, renderFigmaImages } from "../lib/figma.js";
import { storeAsset } from "../lib/image-gen.js";
import { capability } from "../lib/env.js";
import { hit, HOUR, MINUTE } from "../lib/rate.js";
import { gitCredential } from "../lib/git-auth.js";
import { pushProjectToRepo } from "../lib/repo-link.js";
import { listAllowedRepos } from "../git/push.js";
import { getFiles, getProject } from "../lib/projects.js";
import { projectWith } from "../lib/workspaces.js";
import { oauthApp } from "../lib/git-auth.js";
import { downloadArchive, gitlabFilesViaApi, GIT_HOST_LABEL, GitHostError, isGitHost, listRepos, repoInfo, type GitHost } from "../git/hosts.js";

const ImportBody = z.object({
  provider: z.enum(["github", "gitlab"]),
  repo: z.string().trim().min(3).max(300),
  ref: z.string().trim().min(1).max(200).regex(/^[\w./-]+$/, "Invalid branch or tag name").optional(),
  name: z.string().trim().min(1).max(80).optional(),
  /** Import into this (empty) project instead of creating one. */
  projectId: z.string().min(1).max(64).optional(),
});
const FigmaBody = z.object({
  url: z.string().trim().min(20).max(500),
  /** Import into this project (empty → a runnable app; otherwise one component file is added). */
  projectId: z.string().min(1).max(64).optional(),
  baseVersion: z.number().int().min(0).optional(),
  name: z.string().trim().min(1).max(80).optional(),
  /** Read the frame from Figma again even if Codaq fetched it in the last 24 hours. */
  fresh: z.boolean().optional(),
});
const PushBody = z.object({ title: z.string().trim().min(3).max(200).optional(), description: z.string().trim().max(6000).optional() });

const MAX_ZIP_ENTRIES = 20_000;
const SKIP_DIR = /(^|\/)(node_modules|\.git|dist|build|\.next|vendor|__pycache__|\.venv|venv|target|coverage)\//;

async function connectedToken(sub: string, host: GitHost): Promise<string | undefined> {
  return (await gitCredential(sub, host))?.token;
}

function toHttp(e: unknown): never {
  if (e instanceof GitHostError) {
    const status = e.status === 404 || e.status === 400 || e.status === 413 ? e.status : e.status === 401 || e.status === 403 ? 400 : 502;
    throw new HttpError(status, e.status === 401 ? "TOKEN_REJECTED" : e.status === 413 ? "REPO_TOO_LARGE" : e.status === 404 ? "REPO_NOT_FOUND" : "GIT_HOST_ERROR", e.message);
  }
  throw e;
}

/** Unzips only what could be imported: dependency folders and oversized files are never inflated. */
function readArchive(zip: Uint8Array): { entries: ImportEntry[]; preSkipped: { path: string; reason: "dependency-or-build" | "too-large" }[] } {
  const preSkipped: { path: string; reason: "dependency-or-build" | "too-large" }[] = [];
  let seen = 0;
  let unzipped: Record<string, Uint8Array>;
  try {
    unzipped = unzipSync(zip, {
      filter: (f) => {
        if (++seen > MAX_ZIP_ENTRIES) throw new HttpError(413, "REPO_TOO_LARGE", "This repository has too many files to import.");
        if (f.name.endsWith("/")) return false;
        if (SKIP_DIR.test(`/${f.name}`)) {
          preSkipped.push({ path: f.name, reason: "dependency-or-build" });
          return false;
        }
        if (f.originalSize > PROJECT_LIMITS.maxFileBytes) {
          preSkipped.push({ path: f.name, reason: "too-large" });
          return false;
        }
        return true;
      },
    });
  } catch (e) {
    if (e instanceof HttpError) throw e;
    throw new HttpError(502, "BAD_ARCHIVE", "The repository archive couldn't be read.");
  }
  return { entries: Object.entries(unzipped).map(([path, bytes]) => ({ path, bytes })), preSkipped };
}

export const main = handler(async (event: AuthedEvent) => {
  const me = await liveCaller(event);
  if ((await hit("IMPORTAPI", me.sub, MINUTE)) > 30) throw new HttpError(429, "RATE_LIMITED");

  switch (event.routeKey) {
    case "GET /import/git/{provider}/repos": {
      const host = event.pathParameters?.provider;
      if (!isGitHost(host)) throw new HttpError(404, "UNKNOWN_PROVIDER");
      const cred = await gitCredential(me.sub, host);
      if (!cred) throw new HttpError(400, "NOT_CONNECTED", `Connect your ${GIT_HOST_LABEL[host]} account to list your repositories.`);
      if (cred.kind === "token") return json(200, { repos: await listRepos(host, cred.token).catch(toHttp), connectedWith: "token" });
      // Signed in through Codaq's app: only the repositories the customer gave Codaq access to.
      const allowed = await listAllowedRepos(host, cred.token).catch(toHttp);
      const app = host === "github" ? await oauthApp("github") : null;
      return json(200, {
        repos: allowed.repos,
        connectedWith: "oauth",
        // GitHub: where to choose (or add) repositories for Codaq.
        manageUrl: app?.slug ? `https://github.com/apps/${app.slug}/installations/new` : undefined,
        needsInstall: host === "github" && allowed.installations === 0,
      });
    }

    case "POST /import/git": {
      const body = parseBody(event, ImportBody);
      if ((await hit("IMPORT", me.sub, HOUR)) > 20) throw new HttpError(429, "RATE_LIMITED", "Too many imports. Try again in an hour.");
      const profile = await getProfile(me.sub);
      if (!profile || profile.status !== "ACTIVE") throw new HttpError(403, "ACCOUNT_BLOCKED");

      const parsed = parseRepoRef(body.repo, body.provider);
      if (!parsed) throw new HttpError(400, "INVALID_REPO", "Enter a repository as owner/name or paste its github.com / gitlab.com URL.");
      const host = parsed.host;
      const token = await connectedToken(me.sub, host);
      const info = await repoInfo(host, parsed.path, token).catch(toHttp);
      const ref = body.ref ?? parsed.ref ?? info.defaultBranch;

      let entries: ImportEntry[];
      let preSkipped: ReturnType<typeof readArchive>["preSkipped"] = [];
      try {
        ({ entries, preSkipped } = readArchive(await downloadArchive(host, parsed.path, ref, token)));
      } catch (e) {
        // GitLab sometimes refuses archive downloads from cloud IPs; read the files via its API instead.
        if (!(host === "gitlab" && e instanceof GitHostError && e.status === 502)) toHttp(e);
        entries = await gitlabFilesViaApi(parsed.path, ref, token).catch(toHttp);
      }
      const result = selectImportFiles(entries);
      const skipped = [...preSkipped, ...result.skipped];
      if (Object.keys(result.files).length === 0) {
        throw new HttpError(400, "NOTHING_TO_IMPORT", `No text source files to import${skipped.length ? ` (skipped ${describeSkipped(skipped)})` : ""}.`);
      }

      const max = isPaidPlan(profile.plan) ? LIMITS.maxProjectsPaid : LIMITS.maxProjectsFree;
      const name = body.name ?? info.fullName.split("/").pop()!;
      let project: { projectId: string; name: string };
      let expectedVersion = 0;
      if (body.projectId) {
        // Picking a repository in the chat of a new project: only into an empty project the caller owns.
        const p = await getProject(me.sub, body.projectId);
        if (Object.keys(await getFiles(me.sub, body.projectId)).length) throw new HttpError(409, "PROJECT_NOT_EMPTY", "This project already has files. Import the repository as a new project instead.");
        project = { projectId: p.projectId, name: p.name };
        expectedVersion = Number((p as { version?: number }).version ?? 0);
      } else {
        project = await createProject(me.sub, name.slice(0, 80), info.description?.slice(0, 500), max);
      }
      const version = await saveVersion(me.sub, project.projectId, validateFiles(result.files), { expectedVersion });
      await ddb.send(
        new UpdateCommand({
          TableName: env.tableName,
          Key: keys.project(me.sub, project.projectId),
          UpdateExpression: "SET importedFrom = :src",
          ExpressionAttributeValues: { ":src": { host, repo: info.fullName, ref, url: info.webUrl, private: info.private, at: nowIso(), paths: Object.keys(result.files) } },
        }),
      );
      await audit({ actor: me.sub, action: "PROJECT_IMPORT", target: project.projectId, details: { host, repo: info.fullName, ref, files: Object.keys(result.files).length } });
      await recordActivity({ sub: me.sub, kind: "imported", projectId: project.projectId, projectName: project.name, detail: info.fullName, count: Object.keys(result.files).length });
      return json(201, {
        project: { ...project, version, fileCount: Object.keys(result.files).length },
        imported: Object.keys(result.files).length,
        skippedCount: skipped.length,
        skippedSummary: describeSkipped(skipped),
        source: { host, repo: info.fullName, ref },
      });
    }

    case "POST /import/figma": {
      if (!capability("figmaImport")) throw new HttpError(404, "NOT_FOUND");
      const body = parseBody(event, FigmaBody);
      if ((await hit("FIGMAIMPORT", me.sub, HOUR)) > 20) throw new HttpError(429, "RATE_LIMITED", "Too many Figma imports. Try again in an hour.");
      const profile = await getProfile(me.sub);
      if (!profile || profile.status !== "ACTIVE") throw new HttpError(403, "ACCOUNT_BLOCKED");
      const ref = parseFigmaUrl(body.url);
      if (!ref) throw new HttpError(400, "INVALID_FIGMA_URL", "Paste a Figma link (figma.com/design/… or figma.com/file/…). In Figma: right-click a frame → Copy link to selection.");
      const token = await figmaToken(me.sub);
      if (!token) throw new HttpError(400, "FIGMA_NOT_CONNECTED", "Connect Figma on the Integrations page first (a personal access token with read access to files).");
      const toHttpFigma = (e: unknown): never => {
        if (e instanceof FigmaError) throw new HttpError(e.status, e.code, e.message, e.code === "FIGMA_RATE_LIMITED" ? { retryAfterSec: e.retryAfterSec ?? null, fallback: "screenshot" } : undefined);
        throw e;
      };
      // Figma counts every read, and files on its free plan allow very few: the same frame fetched
      // in the last day comes from Codaq's cache unless the user asks for a fresh copy.
      const cached = body.fresh ? null : await cachedFrame(me.sub, ref);
      const frame = cached ?? (await fetchFigmaFrame(token, ref).catch(toHttpFigma));
      if (!cached) await cacheFrame(me.sub, ref, frame);
      if (figmaToReact(frame.node).stats.nodes === 0) throw new HttpError(400, "FIGMA_NO_FRAME", "That frame is empty or hidden in Figma.");

      let projectId: string;
      let projectName: string;
      let ownerSub = me.sub;
      let files: Record<string, string>;
      let expectedVersion: number | undefined;
      let mode: "new" | "empty" | "component";
      if (body.projectId) {
        const access = await projectWith(me.sub, body.projectId, "edit");
        ownerSub = access.ownerSub;
        const project = await getProject(ownerSub, body.projectId);
        const current = await getFiles(ownerSub, body.projectId);
        projectId = project.projectId;
        projectName = project.name;
        expectedVersion = body.baseVersion ?? Number((project as { version?: number }).version ?? 0);
        // Empty project → a runnable app; otherwise one new component file (never overwriting).
        mode = Object.keys(current).length === 0 ? "empty" : "component";
        files = current;
      } else {
        mode = "new";
        const max = isPaidPlan(profile.plan) ? LIMITS.maxProjectsPaid : LIMITS.maxProjectsFree;
        const created = await createProject(me.sub, (body.name ?? (frame.node.name || frame.fileName || "Figma design")).slice(0, 80), `Imported from Figma: ${frame.fileName}`.slice(0, 500), max);
        projectId = created.projectId;
        projectName = created.name;
        expectedVersion = 0;
        files = {};
      }
      // Photos: copied from Figma to Codaq's asset CDN (Figma's image links expire). Best effort.
      const refs = imageRefs(frame.node);
      const imgDeps = { fetch: (...a: Parameters<typeof fetch>) => fetch(...a), store: (bytes: Buffer, ext: "png" | "jpg" | "gif" | "webp", type: string) => storeAsset(projectId, bytes, ext, type) };
      const copied =
        refs.length && process.env.ASSETS_BUCKET
          ? await copyFigmaImages(token, ref.fileKey, refs, imgDeps)
          : { images: {}, skipped: refs.length, tooLarge: [] as string[], note: refs.length ? "Image storage isn't set up on this stage." : undefined };
      if (copied.tooLarge.length) {
        const rendered = await renderFigmaImages(token, ref.fileKey, imageLeafNodes(frame.node, copied.tooLarge), imgDeps);
        Object.assign(copied.images, rendered);
        copied.skipped += copied.tooLarge.length - Object.keys(rendered).length;
      }
      const conv = figmaToReact(frame.node, { images: copied.images });
      if (mode === "component") {
        let name = conv.component;
        for (let n = 2; `src/figma/${name}.tsx` in files && files[`src/figma/${name}.tsx`] !== conv.code; n++) name = `${conv.component}${n}`;
        files = { ...files, [`src/figma/${name}.tsx`]: name === conv.component ? conv.code : conv.code.replace(`export default function ${conv.component}(`, `export default function ${name}(`) };
        conv.component = name;
      } else files = figmaAppFiles(conv, body.name ?? frame.node.name);
      let version: number;
      try {
        version = await saveVersion(ownerSub, projectId, validateFiles(files), { expectedVersion, model: "figma-import" });
      } catch (e) {
        if (e instanceof VersionConflictError) throw new HttpError(409, "VERSION_CONFLICT", "This project changed while the design was importing. Reload and import again.");
        throw e;
      }
      const componentPath = `src/figma/${conv.component}.tsx`;
      await audit({ actor: me.sub, action: "FIGMA_IMPORT", target: projectId, details: { fileKey: ref.fileKey, nodeId: frame.node.id, mode, nodes: conv.stats.nodes, ...(ownerSub !== me.sub ? { owner: ownerSub } : {}) } });
      await recordActivity({ sub: me.sub, kind: "imported", projectId, projectName, detail: `Figma: ${frame.node.name}`.slice(0, 120), count: 1 });
      return json(mode === "new" ? 201 : 200, {
        project: { projectId, name: projectName, version },
        mode,
        component: conv.component,
        path: componentPath,
        warnings: [...conv.warnings, ...(copied.note && copied.skipped ? [`${copied.skipped} image${copied.skipped === 1 ? "" : "s"} not copied: ${copied.note}`] : [])],
        stats: conv.stats,
        images: { copied: Object.keys(copied.images).length, skipped: copied.skipped },
        fromCache: Boolean(cached),
      });
    }

    case "POST /projects/{projectId}/repo/push": {
      const body = parseBody(event, PushBody);
      if ((await hit("GITPUSH", me.sub, HOUR)) > 30) throw new HttpError(429, "RATE_LIMITED", "Too many pushes. Try again in an hour.");
      const projectId = event.pathParameters!.projectId!;
      // Owner, admin or developer; it pushes through the OWNER's connected repository.
      const { ownerSub } = await projectWith(me.sub, projectId, "edit");
      const r = await pushProjectToRepo({ ownerSub, projectId, title: body.title, description: body.description });
      await recordActivity({ sub: me.sub, kind: "pushed", projectId, detail: r.repo, count: r.changed + r.removed });
      await audit({ actor: me.sub, action: "REPO_PUSH", target: projectId, details: { host: r.host, repo: r.repo, branch: r.branch, changed: r.changed, removed: r.removed, pr: r.pullRequestNumber } });
      return json(200, r);
    }

    default:
      throw new HttpError(404, "NOT_FOUND");
  }
});

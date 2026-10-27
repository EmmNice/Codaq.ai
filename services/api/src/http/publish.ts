import { CloudFrontClient, CreateInvalidationCommand } from "@aws-sdk/client-cloudfront";
import { DeleteObjectsCommand, ListObjectsV2Command, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { InvokeCommand, LambdaClient } from "@aws-sdk/client-lambda";
import { DeleteCommand, PutCommand, QueryCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { isPaidPlan, keys } from "@codaq/core";
import { audit } from "../lib/audit.js";
import { recordActivity } from "../lib/activity.js";
import { ddb, nowIso } from "../lib/db.js";
import { env } from "../lib/env.js";
import { caller, liveCaller, handler, HttpError, json, type AuthedEvent } from "../lib/http.js";
import { getProfile } from "../lib/ledger.js";
import { getFiles, getProject } from "../lib/projects.js";
import { assertNoMaliciousCode } from "../lib/security.js";
import { hit, HOUR } from "../lib/rate.js";
import { slugify } from "../deploy/slug.js";
import { requireFeature } from "../lib/platform-config.js";
import { buildPublishArtifact, PublishValidationError, showsBadge, withBadge } from "./publish-build.js";
import type { BrowserReport } from "../agent/browser-check.js";
import { assertDeployable } from "../lib/deploy-gate.js";
import { diagnose } from "./diagnose.js";
import { projectWith } from "../lib/workspaces.js";

const s3 = new S3Client({});
const lambda = new LambdaClient({});
const FREE_PUBLISH_LIMIT = 3;

/** Maps a server-side build/validation failure to a 400 the editor can show. */
function validationError(e: unknown): never {
  if (e instanceof PublishValidationError) throw new HttpError(400, e.code, `${e.message}${e.details.length ? ` (${e.details.slice(0, 3).join("; ")})` : ""}`);
  throw e;
}

/**
 * Independently renders the built app in the browser-check Lambda. Fatal only on a clear
 * failure (nothing rendered, or a runtime error); a checker outage never blocks publishing.
 */
async function assertRenders(html: string, files: Record<string, string>): Promise<void> {
  if (!env.browserCheckFunctionOrNull) return;
  let report: BrowserReport;
  try {
    const res = await lambda.send(new InvokeCommand({ FunctionName: env.browserCheckFunctionOrNull, Payload: Buffer.from(JSON.stringify({ files })) }));
    if (res.FunctionError) return; // checker problem, not the app's fault
    report = JSON.parse(Buffer.from(res.Payload ?? []).toString()) as BrowserReport;
  } catch {
    return;
  }
  if (!report.rendered) throw new HttpError(400, "DOES_NOT_RENDER", "The app renders a blank page in the browser, so it wasn't published. Open it in the editor preview and fix the errors.");
  if (report.pageErrors.length) throw new HttpError(400, "RUNTIME_ERROR", `The app throws an error when it loads, so it wasn't published: ${report.pageErrors[0]!.split("\n")[0]}`);
}

/**
 * Visitor counts for Codaq Cloud → Monitoring: one view per page load and up to three JavaScript
 * errors, sent with sendBeacon (text/plain, so no CORS preflight; no cookies, nothing personal).
 */
export function withBeacon(html: string, projectId: string): string {
  const base = process.env.BEACON_URL;
  if (!base) return html;
  const url = JSON.stringify(`${base.replace(/\/$/, "")}/${projectId}`);
  const script = `<script>(function(){try{var u=${url},n=0;function s(t,m){try{navigator.sendBeacon&&navigator.sendBeacon(u,JSON.stringify({t:t,m:m||"",p:location.pathname+(location.hash||"").slice(0,40)}))}catch(e){}}s("v");addEventListener("error",function(e){if(n++<3)s("e",String(e.message||"Error"))});addEventListener("unhandledrejection",function(e){if(n++<3){var r=e.reason;s("e",String(r&&r.message||r||"Unhandled promise rejection"))}})}catch(e){}})();</script>`;
  return /<\/head>/i.test(html) ? html.replace(/<\/head>/i, `${script}</head>`) : `${script}${html}`;
}

/** POST /projects/{projectId}/publish — server-builds the project and uploads it to the apps CDN. */
export const main = handler(async (event: AuthedEvent) => {
  const me = await liveCaller(event);
  // The paid "Check project" scan runs here too: same browser check, scanners and Inspector access.
  if (event.routeKey === "POST /projects/{projectId}/diagnose") return json(200, { report: await diagnose(me, event) });
  const projectId = event.pathParameters?.projectId ?? "";
  // The owner or a workspace admin; the app is always the owner's (their plan, storage and address).
  const access = await projectWith(me.sub, projectId, "publish");
  const owner = access.ownerSub;
  if (event.routeKey === "DELETE /projects/{projectId}/publish") return json(200, await unpublishOwn(owner, projectId, me.sub));
  if ((await hit("PUBLISH", me.sub, HOUR)) > 20) throw new HttpError(429, "RATE_LIMITED", "Too many publishes. Try again later.");

  const [profile, project] = await Promise.all([getProfile(owner), getProject(owner, projectId)]);
  if (!profile || profile.status !== "ACTIVE") throw new HttpError(403, "ACCOUNT_BLOCKED");
  await requireFeature("publish");

  const p = project as typeof project & { publishedSlug?: string };
  if (!p.publishedSlug && !isPaidPlan(profile.plan)) {
    const published = await ddb.send(
      new QueryCommand({
        TableName: env.tableName,
        KeyConditionExpression: "PK = :pk AND begins_with(SK, :p)",
        FilterExpression: "attribute_exists(publishedSlug)",
        ExpressionAttributeValues: { ":pk": `USER#${owner}`, ":p": "PROJECT#" },
      }),
    );
    if ((published.Count ?? 0) >= FREE_PUBLISH_LIMIT) {
      throw new HttpError(403, "PUBLISH_LIMIT", `Free accounts can publish up to ${FREE_PUBLISH_LIMIT} apps. Upgrade to publish more.`);
    }
  }

  // Build the single-file app on the server from the saved project — never trust client HTML.
  const files = await getFiles(owner, projectId);
  await assertNoMaliciousCode(me.sub, projectId, files, "publish");
  const { html } = (() => {
    try {
      return buildPublishArtifact(files, { badge: showsBadge(profile.plan, project as { hideBadge?: boolean }) });
    } catch (e) {
      return validationError(e);
    }
  })();
  await assertRenders(html, files);
  // Security gate on the exact files being published: Critical/High findings block.
  await assertDeployable(owner, projectId, project.version, files);

  const slug = p.publishedSlug ?? `${slugify(project.name)}-${projectId.slice(0, 6)}`;
  await s3.send(
    new PutObjectCommand({
      Bucket: env.appsBucketName,
      Key: `${slug}/index.html`,
      Body: withBeacon(html, projectId),
      ContentType: "text/html; charset=utf-8",
      CacheControl: "public, max-age=60",
      Metadata: { owner, project: projectId, ...(owner !== me.sub ? { publishedby: me.sub } : {}) },
    }),
  );
  const url = `${env.appsBaseUrl}/${slug}/`;
  await ddb.send(
    new UpdateCommand({
      TableName: env.tableName,
      Key: keys.project(owner, projectId),
      UpdateExpression: "SET publishedSlug = :s, publishedUrl = :u, publishedAt = :now, publishedVersion = :v",
      ExpressionAttributeValues: { ":s": slug, ":u": url, ":now": nowIso(), ":v": project.version },
    }),
  );
  // Pointer item so staff can list every published app (and take one down if needed).
  await ddb.send(
    new PutCommand({
      TableName: env.tableName,
      Item: { PK: "PUBLISHED", SK: projectId, type: "PUBLISHED", sub: owner, projectId, projectName: project.name, slug, url, publishedAt: nowIso(), bytes: html.length, version: project.version },
    }),
  );
  await audit({ actor: me.sub, action: "PUBLISH", target: projectId, details: { slug, bytes: html.length, version: project.version, ...(owner !== me.sub ? { owner } : {}) } });
  await recordActivity({ sub: me.sub, kind: "published", projectId, projectName: project.name, workspaceId: (project as { workspaceId?: string }).workspaceId });
  return json(200, { url, slug });
});

/**
 * DELETE /projects/{projectId}/publish: the owner takes their live app down. Deletes the files
 * from the apps CDN, clears its cache so the link stops working within seconds, and forgets the
 * address (publishing again gives the same address back, since it comes from the project name and id).
 */
export async function unpublishOwn(sub: string, projectId: string, actor = sub) {
  const project = (await getProject(sub, projectId)) as Awaited<ReturnType<typeof getProject>> & { publishedSlug?: string };
  const slug = project.publishedSlug;
  if (!slug) throw new HttpError(404, "NOT_PUBLISHED", "This app isn't published.");
  let removed = 0;
  let token: string | undefined;
  do {
    const listed = await s3.send(new ListObjectsV2Command({ Bucket: env.appsBucketName, Prefix: `${slug}/`, ContinuationToken: token }));
    const objects = (listed.Contents ?? []).map((o) => ({ Key: o.Key! }));
    if (objects.length) await s3.send(new DeleteObjectsCommand({ Bucket: env.appsBucketName, Delete: { Objects: objects } }));
    removed += objects.length;
    token = listed.IsTruncated ? listed.NextContinuationToken : undefined;
  } while (token);
  if (env.appsDistributionIdOrNull) {
    await new CloudFrontClient({})
      .send(new CreateInvalidationCommand({ DistributionId: env.appsDistributionIdOrNull, InvalidationBatch: { CallerReference: `unpublish-${projectId}-${Date.now()}`, Paths: { Quantity: 1, Items: [`/${slug}/*`] } } }))
      .catch((e) => console.warn("CDN invalidation failed (files already deleted)", e));
  }
  await ddb.send(
    new UpdateCommand({
      TableName: env.tableName,
      Key: keys.project(sub, projectId),
      UpdateExpression: "REMOVE publishedSlug, publishedUrl, publishedAt, publishedVersion SET unpublishedAt = :now",
      ExpressionAttributeValues: { ":now": nowIso() },
    }),
  );
  await ddb.send(new DeleteCommand({ TableName: env.tableName, Key: { PK: "PUBLISHED", SK: projectId } }));
  await audit({ actor, action: "UNPUBLISH", target: projectId, details: { slug, objects: removed, ...(actor !== sub ? { owner: sub } : {}) } });
  return { ok: true, removedFiles: removed };
}
